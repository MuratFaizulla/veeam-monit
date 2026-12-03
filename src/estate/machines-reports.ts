import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lookup } from 'dns/promises';
import { isIP } from 'net';
import { AppConfig } from '../config/configuration';
import { escapeHtml } from '../telegram/format';
import { VeeamApiError } from '../veeam/api.error';
import { MachineResult, VeeamEstateReader } from '../veeam/estate-reader.service';
import { VeeamJob, VeeamSession } from '../veeam/types';
import { Answer } from './answer';
import { retentionFrom } from './evidence';
import { isDisabled } from './job-state';
import { machinesReportPage } from './machines-report-page';
import { bytesOf, MachinesBackup, MachinesJob, MachinesReading, machinesReportOf, MachinesServer, oldChainViews } from './machines-report';
import { machinesWorkbook } from './machines-workbook';
import { retentionWords } from './point-facts';
import { runsOf, retryWindowOf, Run } from './runs';
import { printedAnswer, STATUS_ICON } from './report-envelope';
import { ReportPrinter } from './report-printer';
import { folderKeyOf } from './repository-capacity';
import { describeSchedule, scheduledStarts, timetableOf } from './schedule-planner';
import { ServerEstate, ServerEstates } from './server-estates';
import { settled, valueOf } from './settled';

const DAY = 86_400_000;
/** One session of a job's run. */
type Attempt = { id: string; startedAt: string; endedAt: string; result: string };

/** How far back a job's newest run is looked for: a monthly job's too. */
const RUNS_DAYS = 40;
/** A run due less than this ago may still be going: its points are not owed yet. */
const DUE_AFTER = 12 * 3_600_000;

/** How deep a server is read: its machines too, or only what says whose a chain is. */
type Depth = 'machines' | 'chains';

/**
 * One server, read for the VM report.
 *
 * Every server is read for its jobs, repositories, backups and restore
 * points: that is what tells a chain somebody still writes from one nobody
 * does, and a chain is often listed by four servers. The servers the report
 * is about are read for their machines too: each job's configuration, its
 * newest run and how every machine went in it.
 *
 * A request that fails is left out and said, and the rest is kept: a server
 * that will not list its jobs' configurations still has runs and points.
 */
export const readMachinesServer = async (
  server: string,
  reader: Pick<VeeamEstateReader, 'jobStates' | 'jobConfigurations' | 'jobConfiguration' | 'repositoryStates' | 'backups' | 'restorePoints' | 'sessionsCreatedAfter' | 'machineResults'> &
    Partial<Pick<VeeamEstateReader, 'inventoryNames'>>,
  depth: Depth,
  at: number,
  timezone: string,
): Promise<MachinesServer> => {
  const reading: MachinesServer = { server, jobs: [], repositories: [], backups: [] };
  const failed: string[] = [];
  const [states, repositories, backups, points, configurations, sessions, inventory] = await Promise.allSettled([
    reader.jobStates(),
    reader.repositoryStates(),
    reader.backups(),
    reader.restorePoints(),
    depth === 'machines' ? reader.jobConfigurations() : Promise.resolve([] as VeeamJob[]),
    depth === 'machines' ? reader.sessionsCreatedAfter(new Date(at - RUNS_DAYS * DAY)) : Promise.resolve([] as VeeamSession[]),
    // Every repository by name, the ones the states leave out too: a job card names them from here.
    depth === 'machines' && reader.inventoryNames ? reader.inventoryNames() : Promise.resolve(undefined),
  ]);
  const said = (what: string, result: PromiseSettledResult<unknown>) => {
    if (result.status === 'rejected') failed.push(`${what}: ${(result.reason as Error).message}`);
  };
  said('задания', states);
  said('репозитории', repositories);
  said('бэкапы', backups);
  said('точки', points);
  said('настройки заданий', configurations);
  said('запуски', sessions);

  reading.repositories = (valueOf(repositories) ?? []).flatMap((repository) =>
    repository.id ? [{ id: repository.id, name: repository.name ?? repository.id, key: folderKeyOf(repository) ?? `${server}:${repository.id}` }] : [],
  );
  for (const [id, name] of valueOf(inventory)?.repositories ?? []) {
    if (!reading.repositories.some((repository) => repository.id === id)) reading.repositories.push({ id, name, key: `${server}:${id}` });
  }

  const byBackup = new Map<string, MachinesBackup['points']>();
  for (const point of valueOf(points) ?? []) {
    const time = Date.parse(point.creationTime ?? '');
    if (!point.backupId || !point.name || Number.isNaN(time)) continue;
    byBackup.set(point.backupId, [...(byBackup.get(point.backupId) ?? []), { name: point.name, at: time }]);
  }
  reading.backups = (valueOf(backups) ?? []).flatMap((backup) =>
    backup.id
      ? [{ id: backup.id, name: backup.name ?? backup.id, ...(backup.jobId ? { jobId: backup.jobId } : {}), ...(backup.repositoryId ? { repositoryId: backup.repositoryId } : {}), points: byBackup.get(backup.id) ?? [] }]
      : [],
  );

  // Each job's finished sessions, as attempts of its runs.
  const finished = new Map<string, Attempt[]>();
  for (const session of valueOf(sessions) ?? []) {
    if (!session.id || !session.jobId || !session.creationTime || !session.endTime || !/Job$/.test(session.sessionType ?? '')) continue;
    const attempt = { id: session.id, startedAt: session.creationTime, endedAt: session.endTime, result: (session.result?.result ?? '').toLowerCase() };
    finished.set(session.jobId, [...(finished.get(session.jobId) ?? []), attempt]);
  }

  const configured = new Map((valueOf(configurations) ?? []).filter((job) => job.id).map((job) => [job.id as string, job]));
  const jobs = valueOf(states) ?? [];
  if (depth === 'machines') {
    // The collection leaves a job's machines out on some servers: those are read one by one.
    const missing = jobs.filter((job) => !configured.get(job.id)?.virtualMachines);
    const read = await settled(missing, (job) => reader.jobConfiguration(job.id));
    missing.forEach((job, index) => {
      const config = valueOf(read[index]);
      if (config) configured.set(job.id, config);
    });
    if (read.some((one) => one.status === 'rejected')) failed.push(`настройки ${read.filter((one) => one.status === 'rejected').length} заданий не прочитаны`);
  }

  // Each job's newest run: its session and Veeam's retries of it. A retry takes on only the
  // machines that failed, so the run starts when its first session did, and a machine stands
  // by the last session of the run that took it on.
  const runs = new Map<string, Run<Attempt>>();
  for (const [jobId, attempts] of finished) {
    const newestFirst = [...attempts].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    const [run] = runsOf(newestFirst, retryWindowOf(configured.get(jobId)?.schedule));
    if (run) runs.set(jobId, run);
  }
  const tasks =
    depth === 'machines'
      ? await settled(
          jobs.filter((job) => !isDisabled(job) && runs.has(job.id)),
          async (job) => {
            const machines = new Map<string, MachineResult>();
            for (const attempt of [...runs.get(job.id)!.attempts].reverse()) {
              for (const result of await reader.machineResults(attempt.id)) machines.set(result.name.toLowerCase(), result);
            }
            return [job.id, [...machines.values()]] as const;
          },
        )
      : [];
  const tasksOf = new Map(tasks.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : [])));

  reading.jobs = jobs.map((state): MachinesJob => {
    const config = configured.get(state.id);
    const run = runs.get(state.id);
    const first = run?.attempts[run.attempts.length - 1];
    const timetable = timetableOf(config?.schedule);
    const retention = retentionFrom(config?.storage);
    const due = depth === 'machines' && timetable && !['manual', 'after', 'continuous'].includes(timetable.kind)
      ? scheduledStarts(config?.schedule, at - RUNS_DAYS * DAY, at - DUE_AFTER + 1, timezone).pop()
      : undefined;
    const results = tasksOf.get(state.id);
    return {
      id: state.id,
      name: state.name,
      type: config?.type ?? state.type ?? '',
      disabled: isDisabled(state) || config?.isDisabled === true,
      manual: timetable?.kind === 'manual',
      ...(config?.description ? { description: config.description.trim() } : {}),
      ...(config ? { schedule: describeSchedule(config.schedule) ?? '—' } : {}),
      ...(retention ? { retention: retentionWords(retention) } : {}),
      ...(config?.storage?.backupRepositoryId ? { repositoryId: config.storage.backupRepositoryId } : {}),
      includes: (config?.virtualMachines?.includes ?? []).flatMap((include) =>
        include.name
          ? [{ name: include.name, host: include.hostName ?? '', type: include.type ?? '', ...(bytesOf(include.size) !== undefined ? { size: bytesOf(include.size) } : {}), ...(include.objectId ? { id: include.objectId } : {}) }]
          : [],
      ),
      ...(run && first
        ? { lastRun: { at: Date.parse(first.startedAt), result: run.result } }
        : // Older than the sessions read: the job's own state still says when it last ran.
          state.lastRun && !Number.isNaN(Date.parse(state.lastRun))
          ? { lastRun: { at: Date.parse(state.lastRun), result: state.result === 'none' ? '' : state.result } }
          : {}),
      ...(results ? { tasks: results.map(({ name, result, reason }) => ({ name, result: result.toLowerCase(), ...(reason ? { reason } : {}) })) } : {}),
      ...(due !== undefined ? { dueSince: due } : {}),
    };
  });
  if (failed.length) reading.error = failed.join('; ');
  if ([states, repositories, backups, points].some((one) => one.status === 'rejected')) reading.chainsIncomplete = true;
  return reading;
};

/**
 * The sizes of the old chains: the files of each, from the first server that
 * lists them. A server on REST API 1.1 does not; another that sees the same
 * share usually does.
 */
export const readChainSizes = async (reading: MachinesReading, readers: Map<string, Pick<VeeamEstateReader, 'backupFiles'>>): Promise<void> => {
  const backups = new Map(reading.servers.flatMap((server) => server.backups.map((backup) => [`${server.server}|${backup.id}`, backup] as const)));
  // A server that cannot list files says so for every backup: asked last after the first refusal.
  const refused = new Set<string>();
  await settled(oldChainViews(reading), async (views) => {
    const ordered = [...views].sort((a, b) => Number(refused.has(a.server)) - Number(refused.has(b.server)));
    for (const { server, backupId } of ordered) {
      const reader = readers.get(server);
      if (!reader) continue;
      if (refused.has(server) && ordered.some((view) => !refused.has(view.server))) continue;
      try {
        const files = await reader.backupFiles(backupId);
        const size = files.reduce((sum, file) => sum + (file.backupSize ?? 0), 0);
        for (const view of views) {
          const backup = backups.get(`${view.server}|${view.backupId}`);
          if (backup) backup.size = size;
        }
        return;
      } catch (error) {
        if (error instanceof VeeamApiError && error.upstreamStatus === 404) refused.add(server);
        // The next server that lists it.
      }
    }
  });
};

/** The address the bot reaches a server at: its name looked up as the container looks it up. */
export const addressOf = async (baseUrl: string): Promise<string | undefined> => {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '');
    if (isIP(host)) return host;
    const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 3_000).unref());
    return (await Promise.race([lookup(host).then(({ address }) => address), timeout])) ?? undefined;
  } catch {
    return undefined;
  }
};

/**
 * The VM report, read and printed when somebody asks for it: one server's
 * machines — `/vms`, or the key of the report menu — or every server's in one
 * file. Every server is read either way, for whose each old chain is; the
 * servers it is about, for their machines too. A PDF to read, and an Excel
 * of the same rows to filter.
 */
@Injectable()
export class MachinesReports {
  private readonly logger = new Logger(MachinesReports.name);
  private readonly timezone: string;

  constructor(
    config: ConfigService,
    private readonly estates: ServerEstates,
    private readonly printer: ReportPrinter,
  ) {
    this.timezone = config.getOrThrow<AppConfig['telegram']>('telegram').timezone;
  }

  /** The report on `estate`, or on every server: said at once to be coming, the files to follow. */
  asked(estate: ServerEstate | undefined): Answer {
    const about = estate ? escapeHtml(estate.name) : 'всех серверов';
    return {
      text: [
        `⏳ <b>Готовлю список ВМ под бэкапом ${about}</b>`,
        '',
        'Читаю задания, запуски и точки со всех серверов — это 1–2 минуты.',
        'Придут PDF и Excel, а бот пока отвечает на другие команды.',
      ].join('\n'),
      later: () => this.answer(estate),
    };
  }

  async answer(estate: ServerEstate | undefined): Promise<Answer> {
    const at = Date.now();
    const scope = estate ? [estate.name] : this.estates.all.map(({ name }) => name);
    const servers = await Promise.all(
      this.estates.all.map(async (one) => {
        const [server, address] = await Promise.all([
          readMachinesServer(one.name, one.reader, scope.includes(one.name) ? 'machines' : 'chains', at, this.timezone),
          addressOf(one.baseUrl),
        ]);
        if (server.error) this.logger.warn(`VM report: ${one.name} read in part: ${server.error}`);
        return { ...server, ...(address ? { address } : {}) };
      }),
    );
    const reading: MachinesReading = { at, servers, scope };
    await readChainSizes(reading, new Map(this.estates.all.map((one) => [one.name, one.reader])));
    const report = machinesReportOf(reading);
    const content = await this.printer.print(machinesReportPage(report, this.timezone));
    const title = estate ? estate.name : 'все серверы';
    const answer = printedAnswer(
      {
        icon: '💻',
        title: `ВМ под бэкапом · ${title}`,
        beside: `${report.rows.length} ВМ в ${report.jobs} заданиях`,
        lines: [
          `${STATUS_ICON[report.verdict.status]} ${escapeHtml(report.verdict.text.replace(/^./, (first) => first.toUpperCase()))}`,
          ...report.findings.slice(0, 3).map((finding) => `• ${escapeHtml(finding.title)}`),
          ...report.servers.filter((server) => server.error).map((server) => `⚠️ ${escapeHtml(server.name)} прочитан не полностью`),
        ],
        covers: estate ? `${estate.name}${report.servers[0]?.address ? ` · ${report.servers[0].address}` : ''}` : `${report.servers.length} серверов`,
        hint: 'Другой сервер: /vms имя, все сразу: /vms все.',
        file: `ВМ под бэкапом ${title}`,
      },
      content,
      at,
      this.timezone,
    );
    const workbook = machinesWorkbook(report, this.timezone);
    return {
      ...answer,
      ...(estate ? { server: estate.key } : {}),
      also: [
        {
          filename: answer.document!.filename.replace(/\.pdf$/, '.xlsx'),
          content: workbook,
          caption: `📊 <b>То же в Excel</b> — ВМ с фильтрами по каждой колонке${report.chains.length ? ', старые цепочки и как их удалить' : ''}.`,
        },
      ],
    };
  }
}

