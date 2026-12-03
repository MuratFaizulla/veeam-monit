import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '../config/configuration';
import { VeeamEstateReader } from '../veeam/estate-reader.service';
import { VeeamRepositoryState, VeeamRestorePoint, VeeamSession } from '../veeam/types';
import { Answer, Progress } from './answer';
import { printedAnswer, stampOf, STATUS_ICON, STATUS_WORD } from './report-envelope';
import { ReportPrinter } from './report-printer';
import { reportPage } from './repository-report-page';
import { RepositoryReading, RepositoryReport, reportOf, repositoriesNamed, ServerReading, tb } from './repository-report';
import { jobsWriting, writesTo } from './repository-writers';
import { loadOf } from './run-speed';
import { ServerEstates } from './server-estates';
import { settled, valueOf } from './settled';
import { Steps } from './steps';
import { escapeHtml } from '../telegram/format';
import { plural } from '../telegram/time';

/**
 * A reading is kept this long: a second `/repos`, for one repository say,
 * draws the same reading again rather than asking every server once more.
 */
const FRESH_MS = 30 * 60_000;
/** A job's newest finished attempts whose logs say how busy each stage was. */
const LOAD_ATTEMPTS = 2;

/** A repository as the report's menu offers it. */
export interface ReportChoice {
  /** "BKP03": what its key says and `/repos` is asked with. */
  short: string;
  site: string;
  /** Undefined when Veeam gives no capacity. */
  freePercent?: number;
}

/** What the report's menu offers, and what it says under them of how long the report takes. */
export interface ReportChoices {
  /** Every repository there is, in the report's order; none before a cycle or a reading has seen them. */
  repositories: ReportChoice[];
  /** A line, HTML. */
  takes: string;
}

/**
 * The Repository report, read and printed when somebody asks for it.
 *
 * It reads every server, whichever is selected: a share is attached to
 * several of them, and its page is about all the jobs that fill it. That is
 * a few hundred requests — every job's configuration, a fortnight of
 * sessions, a log per job, the files of every backup — so it is read on
 * demand only, never by a cycle, at most one reading at a time, and kept for
 * half an hour.
 */
@Injectable()
export class RepositoryReports {
  private readonly logger = new Logger(RepositoryReports.name);
  private readonly config: AppConfig['report'];
  private readonly timezone: string;
  private kept?: RepositoryReading;
  /** Where the reading under way has got on each server, and who is shown it. */
  private under?: { stages: Map<string, ServerStage>; shown: Set<() => void> };
  /** How long the report took last time it read every server, from asked to sent. */
  private tookRead?: number;
  private reading?: Promise<RepositoryReading>;
  /** Each server's repositories as its cycle last read them. */
  private readonly seen = new Map<string, VeeamRepositoryState[]>();

  constructor(
    config: ConfigService,
    private readonly estates: ServerEstates,
    private readonly printer: ReportPrinter,
  ) {
    this.config = config.getOrThrow<AppConfig['report']>('report');
    this.timezone = config.getOrThrow<AppConfig['telegram']>('telegram').timezone;
  }

  /**
   * The report as a PDF: every repository, or those `query` names, which then
   * get their own pages and no cover. A name that matches none is answered
   * with the names there are.
   */
  async answer(query: string, progress?: Progress): Promise<Answer> {
    const steps = repositorySteps(progress);
    const fresh = this.fresh();
    let reading: RepositoryReading;
    if (fresh) {
      steps.done('servers', `Данные с серверов — из памяти, прочитаны ${stampOf(fresh.at, this.timezone).slice(-5)}`);
      reading = fresh;
    } else {
      const show = () => {
        if (!this.under) return;
        const now = serversStep(this.under.stages);
        if (now.done) steps.done('servers', now.text);
        else steps.begin('servers', now.text, now.part);
      };
      const read = this.read();
      this.under?.shown.add(show);
      show();
      try {
        reading = await read;
      } finally {
        this.under?.shown.delete(show);
      }
      steps.done('servers', `Серверы — ${reading.servers.length} из ${reading.servers.length}`);
    }
    steps.begin('pdf');
    const report = reportOf(reading, this.config.sites, this.timezone);
    const asked = query.trim();
    const chosen = repositoriesNamed(report, asked);
    if (asked && !chosen.length) return noSuch(asked, report);
    const content = await this.printer.print(reportPage(report, asked ? chosen : undefined, this.timezone));
    const covers = `Данные за ${report.days} дней`;
    if (asked) {
      return printedAnswer(
        {
          title: 'Репозитории Veeam',
          lines: chosen.map((repository) => `${STATUS_ICON[repository.status]} <b>${escapeHtml(repository.short)}</b> — ${escapeHtml(repository.verdict)}`),
          covers,
          file: `Репозиторий ${chosen.map((repository) => repository.short.replace(/ · /g, ' ')).join(', ')}`,
        },
        content,
        report.at,
        this.timezone,
      );
    }
    const counts = (['crit', 'warn', 'ok', 'unknown'] as const)
      .map((status) => [status, report.repositories.filter((repository) => repository.status === status).length] as const)
      .filter(([, count]) => count)
      .map(([status, count]) => `${STATUS_ICON[status]} ${count} ${STATUS_WORD[status].toLowerCase()}`);
    const silent = report.servers.filter((server) => !server.answered).map((server) => escapeHtml(server.name));
    const orphaned = report.repositories.reduce((sum, repository) => sum + repository.orphanBytes, 0);
    return printedAnswer(
      {
        title: 'Репозитории Veeam',
        beside: `${report.repositories.length} ${plural(report.repositories.length, 'хранилище', 'хранилища', 'хранилищ')}`,
        lines: [counts.join(' · '), ...(orphaned ? [`Без задачи: ${tb(orphaned)} ТБ`] : []), ...(silent.length ? [`Не ответил: ${silent.join(', ')}`] : [])],
        covers,
        hint: 'Один репозиторий: /repos имя.',
        file: 'Репозитории Veeam',
      },
      content,
      report.at,
      this.timezone,
    );
  }

  /**
   * The repositories a cycle has just read on `server`. The cycle reads them
   * every minute for their free space anyway, so the menu lists them, and a
   * name is checked, without asking Veeam again.
   */
  saw(server: string, repositories: VeeamRepositoryState[]): void {
    this.seen.set(server, repositories);
  }

  /**
   * Every repository there is, in the report's order, and how long the report
   * takes: a minute or two to read every server, seconds while a reading is
   * kept, as `asked` says it.
   */
  choices(): ReportChoices {
    return {
      repositories: this.known().repositories.map(({ short, site, capacityGB, freePercent }) => ({
        short,
        site,
        ...(capacityGB ? { freePercent } : {}),
      })),
      takes: 'PDF собирается 1–2 минуты, повторный в течение получаса — за секунды.',
    };
  }

  /**
   * The report asked for with `query`, answered at once, before it is read:
   * that it is coming, about which repositories, and whether it takes a
   * minute or two or, from a kept reading, seconds — with the PDF to follow.
   * A name that matches nothing is said now, not in two minutes, and nothing
   * follows.
   */
  asked(query: string): Answer {
    const asked = query.trim();
    const known = this.known();
    const chosen = repositoriesNamed(known, asked);
    // Nothing seen yet, the minute after a start, is no reason to refuse a name: it is said as typed.
    if (asked && !chosen.length && known.repositories.length) return noSuch(asked, known);
    const names = !asked ? [] : chosen.length ? chosen.map((repository) => repository.short) : [asked];
    const what = names.length ? `отчёт: ${names.map((name) => escapeHtml(name)).join(', ')}` : 'отчёт по всем репозиториям';
    const fresh = this.fresh();
    return {
      waiting: {
        what,
        steps: repositorySteps().steps,
        ...(!fresh && this.tookRead !== undefined ? { before: this.tookRead } : {}),
        note: fresh ? 'Данные собраны недавно — PDF будет через несколько секунд.' : 'PDF придёт сюда, а бот пока отвечает на другие команды.',
        sent: 'PDF ниже.',
        ...(!fresh ? { took: (ms: number) => (this.tookRead = ms) } : {}),
      },
      text: [
        names.length ? `⏳ <b>Готовлю отчёт: ${names.map((name) => escapeHtml(name)).join(', ')}</b>` : '⏳ <b>Готовлю отчёт по всем репозиториям</b>',
        '',
        ...(this.fresh()
          ? ['Данные собраны недавно — PDF будет через несколько секунд.']
          : ['Собираю данные со всех серверов Veeam — это 1–2 минуты.', 'PDF придёт сюда, а бот пока отвечает на другие команды.']),
      ].join('\n'),
      later: (progress) => this.answer(query, progress),
    };
  }

  /**
   * The repositories alone, without a job: enough to name and order them.
   * As each server's cycle last read them, or else as the last reading did.
   */
  private known(): RepositoryReport {
    const servers = this.estates.all.flatMap((estate): ServerReading[] => {
      const repositories = this.seen.get(estate.name) ?? this.kept?.servers.find((server) => server.server === estate.name)?.repositories;
      return repositories ? [{ server: estate.name, repositories, jobs: [], attempts: [], loads: [], working: [], backups: [] }] : [];
    });
    return reportOf({ at: Date.now(), days: this.config.days, servers }, this.config.sites, this.timezone);
  }

  private fresh(): RepositoryReading | undefined {
    return this.kept && Date.now() - this.kept.at < FRESH_MS ? this.kept : undefined;
  }

  /** The kept reading while it is fresh; else a new one, shared by everybody who asks meanwhile. */
  private async read(): Promise<RepositoryReading> {
    const fresh = this.fresh();
    if (fresh) return fresh;
    if (!this.reading) {
      const under = { stages: new Map(this.estates.all.map((estate): [string, ServerStage] => [estate.name, { stage: 'lists' }])), shown: new Set<() => void>() };
      this.under = under;
      this.reading = (async () => {
        const since = new Date(Date.now() - this.config.days * 86_400_000);
        const servers = await Promise.all(
          this.estates.all.map((estate) =>
            readServer(estate.name, estate.reader, since, (stage) => {
              under.stages.set(estate.name, stage);
              for (const show of under.shown) show();
            }),
          ),
        );
        for (const server of servers) if (server.error) this.logger.warn(`Repository report: ${server.server} read in part: ${server.error}`);
        return { at: Date.now(), days: this.config.days, servers };
      })().finally(() => {
        this.reading = undefined;
        if (this.under === under) this.under = undefined;
      });
      this.kept = await this.reading;
      return this.kept;
    }
    return this.reading;
  }
}

/**
 * Which sessions wrote a Full, of the ones that left a restore point still
 * kept: a Full where most of its points are full ones, since a machine added
 * to a job writes its first, full, point on an incremental night. Empty when
 * the points cannot be read or none says its session and its type, as on an
 * older Veeam: the report then goes by the days each job takes its Full on.
 */
export const fullSessions = async (reader: Pick<VeeamEstateReader, 'restorePoints'>): Promise<Map<string, boolean>> => {
  try {
    return fullSessionsOf(await reader.restorePoints());
  } catch {
    return new Map();
  }
};

/** The same, of restore points already read. */
export const fullSessionsOf = (points: VeeamRestorePoint[]): Map<string, boolean> => {
  const tally = new Map<string, { points: number; fulls: number }>();
  for (const point of points) {
    if (!point.sessionId || !point.type) continue;
    const run = tally.get(point.sessionId) ?? { points: 0, fulls: 0 };
    run.points += 1;
    if (point.type.toLowerCase() === 'full') run.fulls += 1;
    tally.set(point.sessionId, run);
  }
  return new Map([...tally].map(([session, run]) => [session, run.fulls * 2 > run.points]));
};

/**
 * Everything the report needs from one server. A request that fails stops
 * the reading of that server, and what was read before it is kept: a server
 * that answered its repositories and then timed out on its jobs is still
 * worth a line about its free space.
 */
export const readServer = async (
  server: string,
  reader: VeeamEstateReader,
  since: Date,
  /** Told where the reading has got: the lists, the runs' logs and the backups' files counted, the end. */
  told: (stage: ServerStage) => void = () => undefined,
): Promise<ServerReading> => {
  const reading: ServerReading = { server, repositories: [], jobs: [], attempts: [], loads: [], working: [], backups: [] };
  told({ stage: 'lists' });
  try {
    reading.repositories = await reader.repositoryStates();
    reading.jobs = await jobsWriting(reader);
    const writing = new Set(
      reading.jobs.filter((job) => reading.repositories.some((repository) => writesTo(job, repository.id))).map((job) => job.id),
    );

    // Asked beside the sessions, and the report is not held up for it: a
    // server that does not answer it has runs of no known kind.
    const kinds = fullSessions(reader);
    const sessions = (await reader.sessionsCreatedAfter(since)).filter(
      (session): session is VeeamSession & { id: string; jobId: string; creationTime: string } =>
        Boolean(session.id && session.jobId && session.creationTime && writing.has(session.jobId)),
    );
    const full = await kinds;
    reading.attempts = sessions.map((session) => ({
      jobId: session.jobId,
      startedAt: session.creationTime,
      endedAt: session.endTime,
      result: session.result?.result ?? '',
      ...(full.has(session.id) ? { full: full.get(session.id) } : {}),
    }));

    // Newest first, as read: the first finished ones of each job.
    const measured = new Map<string, typeof sessions>();
    for (const session of sessions) {
      const list = measured.get(session.jobId) ?? [];
      if (session.endTime && list.length < LOAD_ATTEMPTS) measured.set(session.jobId, [...list, session]);
    }
    const asked = [...measured.values()].flat();
    let logs = 0;
    told({ stage: 'logs', done: 0, of: asked.length });
    const loads = await settled(asked, async (session) => {
      try {
        return loadOf((await reader.sessionLog(session.id)).map((record) => record.title ?? ''));
      } finally {
        told({ stage: 'logs', done: ++logs, of: asked.length });
      }
    });
    reading.loads = asked.flatMap((session, index) => {
      const load = valueOf(loads[index]);
      return load ? [{ jobId: session.jobId, load }] : [];
    });

    reading.working = (await reader.workingSessions()).sessions.flatMap((session) =>
      session.jobId && session.creationTime ? [{ jobId: session.jobId, since: session.creationTime, percent: session.progressPercent }] : [],
    );

    const backups = (await reader.backups()).filter((backup) => backup.id);
    // A backup whose files cannot be read is still listed, with no size.
    let listed = 0;
    told({ stage: 'files', done: 0, of: backups.length });
    const files = await settled(backups, async (backup) => {
      try {
        return await reader.backupFiles(backup.id as string);
      } finally {
        told({ stage: 'files', done: ++listed, of: backups.length });
      }
    });
    reading.backups = backups.map((backup, index) => {
      const its = valueOf(files[index]) ?? [];
      const newest = its.map((file) => file.creationTime ?? '').sort().pop();
      return {
        name: backup.name ?? (backup.id as string),
        platform: backup.platformName,
        repositoryId: backup.repositoryId,
        jobId: backup.jobId,
        size: its.reduce((sum, file) => sum + (file.backupSize ?? 0), 0),
        ...(newest ? { newest } : {}),
      };
    });
  } catch (error) {
    reading.error = (error as Error).message;
  }
  told({ stage: 'done' });
  return reading;
};

/** Where reading one server for the report has got. */
export type ServerStage = { stage: 'lists' } | { stage: 'done' } | { stage: 'logs' | 'files'; done: number; of: number };

/** How much of a server's reading a stage stands for, for the bar: the lists, then the logs, then the files. */
const shareOf = (stage: ServerStage): number =>
  stage.stage === 'done' ? 1 : stage.stage === 'lists' ? 0.1 : stage.stage === 'logs' ? 0.1 + (0.4 * stage.done) / Math.max(1, stage.of) : 0.5 + (0.5 * stage.done) / Math.max(1, stage.of);

/** «журналы запусков — 3 из 12». */
const stageWords = (stage: ServerStage): string =>
  stage.stage === 'logs'
    ? `журналы запусков — ${stage.done} из ${stage.of}`
    : stage.stage === 'files'
      ? `файлы бэкапов — ${stage.done} из ${stage.of}`
      : 'репозитории, задания и запуски';

/**
 * The servers' step as it stands: how many are read, and where each one still
 * being read has got, a line each.
 */
export const serversStep = (stages: ReadonlyMap<string, ServerStage>): { text: string; part: number; done: boolean } => {
  const all = [...stages];
  const read = all.filter(([, stage]) => stage.stage === 'done').length;
  const awaited = all.filter(([, stage]) => stage.stage !== 'done');
  return {
    text: [`Серверы — ${read} из ${all.length}`, ...awaited.map(([server, stage]) => `   · ${escapeHtml(server)}: ${stageWords(stage)}`)].join('\n'),
    part: all.length ? all.reduce((sum, [, stage]) => sum + shareOf(stage), 0) / all.length : 1,
    done: !awaited.length,
  };
};

/** The report's steps: every server read, or the reading kept, and the PDF. */
const repositorySteps = (progress?: Progress) => new Steps({ servers: 'Серверы: репозитории, задания, запуски и файлы бэкапов', pdf: 'PDF' }, progress, { servers: 9 });

/** A name that matches no repository, answered with the names there are. */
const noSuch = (asked: string, report: RepositoryReport): Answer => ({
  text: [
    `🔍 <b>Репозитория «${escapeHtml(asked)}» нет</b>`,
    '',
    `Есть: ${report.repositories.map((repository) => escapeHtml(repository.short)).join(', ')}.`,
  ].join('\n'),
});
