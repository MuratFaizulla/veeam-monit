import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '../config/configuration';
import { escapeHtml } from '../telegram/format';
import { Answer, Progress } from './answer';
import { printedAnswer, STATUS_ICON } from './report-envelope';
import { ReportPrinter } from './report-printer';
import { RESTORE_DAYS, RestoresReport, restoresReportOf, ServerRestores } from './restores-report';
import { restoresReportPage } from './restores-report-page';
import { restoreDetailsOf, restoresOf } from './restores';
import { ServerEstate, ServerEstates } from './server-estates';
import { Steps } from './steps';

/** Logs read of one server, the newest restores first: a request each. */
const LOGS = 300;
/** Of them at once. */
const AT_ONCE = 5;

/**
 * The Restore report, read and printed when somebody asks: `/restores` and
 * the ♻️ key of the report menu. Every server unless one is named — a restore
 * is looked for by its machine, and few remember which server keeps it.
 * Reads the sessions of the last month and the log of each restore in them.
 */
@Injectable()
export class RestoresReports {
  private readonly logger = new Logger(RestoresReports.name);
  private readonly timezone: string;

  constructor(
    config: ConfigService,
    private readonly estates: ServerEstates,
    private readonly printer: ReportPrinter,
  ) {
    this.timezone = config.getOrThrow<AppConfig['telegram']>('telegram').timezone;
  }

  /** The report on `estate`, or on every server: said at once to be coming, the PDF to follow. */
  asked(estate: ServerEstate | undefined): Answer {
    const what = `PDF по восстановлениям ${estate ? escapeHtml(estate.name) : 'всех серверов'}`;
    return {
      text: `⏳ <b>Готовлю ${what}</b>`,
      waiting: { what, steps: stepsOf().steps, note: 'Обычно до минуты.', sent: 'PDF ниже.' },
      later: (progress) => this.answer(estate, progress),
    };
  }

  async answer(estate: ServerEstate | undefined, progress?: Progress): Promise<Answer> {
    const at = Date.now();
    const scope = estate ? [estate] : this.estates.all;
    const steps = stepsOf(progress);
    let read = 0;
    steps.count('read', 0, scope.length);
    const servers = await Promise.all(
      scope.map(async (one) => {
        const server = await readRestores(one, at);
        if (server.error) this.logger.warn(`Restore report: ${one.name} not read: ${server.error}`);
        steps.count('read', ++read, scope.length);
        return server;
      }),
    );
    steps.begin('pdf');
    const title = estate ? estate.name : 'Все серверы';
    const report = restoresReportOf(servers, at, title);
    const content = await this.printer.print(restoresReportPage(report, this.timezone));
    this.logger.log(`Restore report: ${title}, ${report.rows.length} restores`);
    return printedAnswer(
      {
        icon: '♻️',
        title: `Восстановления · ${title}`,
        beside: String(report.rows.length),
        lines: captionOf(report),
        covers: `За ${RESTORE_DAYS} дней`,
        hint: estate ? 'Все серверы: /restores.' : 'Один сервер: /restores имя.',
        file: `Восстановления ${title}`,
      },
      content,
      at,
      this.timezone,
    );
  }
}

const stepsOf = (progress?: Progress) => new Steps({ read: 'Восстановления и их журналы', pdf: 'PDF' }, progress, { read: 3 });

const captionOf = (report: RestoresReport): string[] => {
  const count = (outcome: string) => report.rows.filter((row) => row.outcome === outcome).length;
  const counted = [
    ['успешно', count('success') + count('warning')], ['с ошибкой', count('failed')], ['отменено', count('canceled')], ['идёт', count('running')],
  ].filter(([, some]) => some).map(([word, some]) => `${word} ${some}`);
  return [
    `${STATUS_ICON[report.verdict.status]} ${escapeHtml(report.verdict.text)}`,
    ...(counted.length ? [counted.join(' · ')] : []),
    ...report.servers.filter((server) => server.error).map((server) => `⚠️ ${escapeHtml(server.name)} не прочитан`),
  ];
};

/** One server's restores of the last month and what each log says. Never throws: a server that does not answer says why. */
export const readRestores = async (estate: Pick<ServerEstate, 'name' | 'reader'>, at: number): Promise<ServerRestores> => {
  try {
    const found = restoresOf(await estate.reader.sessionsCreatedAfter(new Date(at - RESTORE_DAYS * 86_400_000)));
    const restores: ServerRestores['restores'] = found.map((restore) => ({ restore, details: { errors: [] } }));
    let unlogged = Math.max(0, restores.length - LOGS);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < Math.min(LOGS, restores.length)) {
        const one = restores[next++];
        try {
          one.details = restoreDetailsOf(await estate.reader.sessionLog(one.restore.id));
        } catch {
          unlogged++;
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    return { name: estate.name, restores, unlogged };
  } catch (error) {
    return { name: estate.name, restores: [], unlogged: 0, error: (error as Error).message };
  }
};
