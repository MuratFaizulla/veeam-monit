import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { lookup } from 'dns/promises';
import { isIP } from 'net';
import { AppConfig } from '../config/configuration';
import { escapeHtml } from '../telegram/format';
import { VeeamApiError } from '../veeam/api.error';
import { MachineResult, VeeamEstateReader } from '../veeam/estate-reader.service';
import { VeeamJob, VeeamSession } from '../veeam/types';
import { Answer, Progress, Step } from './answer';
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
 * The list of every job's settings may take this long. 162's takes eleven
 * seconds; 66's never answers, and was waited for the whole thirty.
 */
const LIST_TIMEOUT_MS = 20_000;
/** One job's settings: under a second where they answer at all. */
const JOB_TIMEOUT_MS = 10_000;
/** How long a list or a job that did not answer is not asked again. */
const SILENT_MS = 6 * 3_600_000;

/**
 * What a server showed of itself in earlier reports, so the next one does not
 * wait for it again: its list of job settings, or some job's settings, that
 * never answered. 66's list does not, nor do three of its switched-off
 * replicas — a minute of every report that read it, waited for nothing.
 */
export interface ServerHabits {
  /** Until when each job's settings are read one by one: the list did not answer. */
  listSilentUntil?: number;
  /** Jobs whose settings did not answer, by id: not asked again until then. */
  silentJobs: Map<string, number>;
}

/** Where reading a server's machines has got, for whoever shows it: a count of what it reads one by one. */
export type ReadStage = { stage: 'configurations' | 'runs'; done: number; of: number };

/** Did Veeam take the request and not answer it? */
const silent = (result: PromiseSettledResult<unknown>): boolean =>
  result.status === 'rejected' && result.reason instanceof VeeamApiError && result.reason.timedOut;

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
  { habits, told }: { habits?: ServerHabits; told?: (stage: ReadStage) => void } = {},
): Promise<MachinesServer> => {
  const reading: MachinesServer = { server, jobs: [], repositories: [], backups: [] };
  const failed: string[] = [];
  // A list that did not answer last time is not waited for again: each job's settings are read instead.
  const byList = depth === 'machines' && !((habits?.listSilentUntil ?? 0) > at);
  const [states, repositories, backups, points, configurations, sessions, inventory] = await Promise.allSettled([
    reader.jobStates(),
    reader.repositoryStates(),
    reader.backups(),
    reader.restorePoints(),
    byList ? reader.jobConfigurations(LIST_TIMEOUT_MS) : Promise.resolve([] as VeeamJob[]),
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
  if (habits && silent(configurations)) habits.listSilentUntil = at + SILENT_MS;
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
    // The collection leaves a job's machines out on some servers: those are read one by one,
    // but for a job whose settings did not answer last time.
    const missing = jobs.filter((job) => !configured.get(job.id)?.virtualMachines);
    const skipped = missing.filter((job) => (habits?.silentJobs.get(job.id) ?? 0) > at);
    const asked = missing.filter((job) => !skipped.includes(job));
    let done = 0;
    const read = await settled(asked, async (job) => {
      try {
        return await reader.jobConfiguration(job.id, JOB_TIMEOUT_MS);
      } finally {
        told?.({ stage: 'configurations', done: ++done, of: asked.length });
      }
    });
    asked.forEach((job, index) => {
      const config = valueOf(read[index]);
      if (config) configured.set(job.id, config);
      if (habits && silent(read[index])) habits.silentJobs.set(job.id, at + SILENT_MS);
    });
    const unread = read.filter((one) => one.status === 'rejected').length + skipped.length;
    if (unread) failed.push(`настройки ${unread} заданий не прочитаны`);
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
  const ran = depth === 'machines' ? jobs.filter((job) => !isDisabled(job) && runs.has(job.id)) : [];
  let checked = 0;
  const tasks = await settled(ran, async (job) => {
    try {
      const machines = new Map<string, MachineResult>();
      for (const attempt of [...runs.get(job.id)!.attempts].reverse()) {
        for (const result of await reader.machineResults(attempt.id)) machines.set(result.name.toLowerCase(), result);
      }
      return [job.id, [...machines.values()]] as const;
    } finally {
      told?.({ stage: 'runs', done: ++checked, of: ran.length });
    }
  });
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
export const readChainSizes = async (
  reading: MachinesReading,
  readers: Map<string, Pick<VeeamEstateReader, 'backupFiles'>>,
  { known, told }: { known?: ChainSizes; told?: (done: number, of: number, kept: number) => void } = {},
): Promise<void> => {
  const backups = new Map(reading.servers.flatMap((server) => server.backups.map((backup): [string, MachinesBackup] => [`${server.server}|${backup.id}`, backup])));
  const keyOf = (view: { server: string; backupId: string }) => `${view.server}|${view.backupId}`;
  const sized = (views: Array<{ server: string; backupId: string }>, size: number) => {
    for (const view of views) {
      const backup = backups.get(keyOf(view));
      if (backup) backup.size = size;
    }
  };
  // An old chain does not grow: a size read in the last day is its size still.
  const chains = oldChainViews(reading);
  const unread = chains.filter((views) => {
    const kept = views.map((view) => known?.get(keyOf(view))).find((one) => one && reading.at - one.at < SIZES_MS);
    if (kept) sized(views, kept.size);
    return !kept;
  });
  const kept = chains.length - unread.length;
  let done = kept;
  told?.(done, chains.length, kept);
  // A server that cannot list files says so for every backup: asked last after the first refusal.
  const refused = new Set<string>();
  await settled(unread, async (views) => {
    try {
      const ordered = [...views].sort((a, b) => Number(refused.has(a.server)) - Number(refused.has(b.server)));
      for (const { server, backupId } of ordered) {
        const reader = readers.get(server);
        if (!reader) continue;
        if (refused.has(server) && ordered.some((view) => !refused.has(view.server))) continue;
        try {
          const files = await reader.backupFiles(backupId);
          const size = files.reduce((sum, file) => sum + (file.backupSize ?? 0), 0);
          sized(views, size);
          for (const view of views) known?.set(keyOf(view), { size, at: reading.at });
          return;
        } catch (error) {
          if (error instanceof VeeamApiError && error.upstreamStatus === 404) refused.add(server);
          // The next server that lists it.
        }
      }
    } finally {
      told?.(++done, chains.length, kept);
    }
  });
};

/** How long an old chain's size is taken as read: it does not grow, and a day is long enough to notice one deleted in part. */
const SIZES_MS = 24 * 3_600_000;

/** Old chains' sizes as read, by `server|backup id`, with when. */
export type ChainSizes = Map<string, { size: number; at: number }>;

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

/** Another server's reading, taken for a report on this one if no older: whose a chain is does not change in minutes. */
const KEEP_MS = 10 * 60_000;

/**
 * The VM report's steps, as the message saying it is coming shows them:
 * the servers it is about, read — the one server's reads counted as they go,
 * every server's by which are still awaited — the other servers, read for
 * whose each old chain is, the old chains' sizes, and the files.
 */
export class MachinesSteps {
  private begun = false;
  private readonly awaited: Set<string>;
  private stage?: ReadStage;
  private othersRead = 0;
  private othersKept = 0;
  private sizes?: { done: number; of: number; kept: number };
  private printing = false;

  constructor(
    private readonly scope: readonly string[],
    private readonly others: readonly string[],
    private readonly told: Progress = () => undefined,
  ) {
    this.awaited = new Set(scope);
  }

  /** The reads have begun. */
  begin(): void {
    this.begun = true;
    this.tell();
  }

  /** Where reading the one server of the report has got. */
  reading(stage: ReadStage): void {
    this.stage = stage;
    this.tell();
  }

  /** A server of the report is read. */
  read(server: string): void {
    this.awaited.delete(server);
    this.tell();
  }

  /** Another server is read, or taken as read a few minutes ago. */
  other(kept: boolean): void {
    this.othersRead += 1;
    if (kept) this.othersKept += 1;
    this.tell();
  }

  /** The old chains' sizes, `done` of `of`, `kept` of them as read before. */
  sized(done: number, of: number, kept: number): void {
    this.sizes = { done, of, kept };
    this.tell();
  }

  /** The files are being made. */
  print(): void {
    this.printing = true;
    this.tell();
  }

  steps(): Step[] {
    const state = (done: boolean): Step['state'] => (!this.begun ? 'next' : done ? 'done' : 'now');
    const all = this.scope.length;
    const read = all - this.awaited.size;
    const mine: Step =
      all === 1
        ? {
            text: `${escapeHtml(this.scope[0])}: ${this.awaited.size && this.stage ? stageWords(this.stage) : 'задания, запуски и точки'}`,
            state: state(!this.awaited.size),
            ...(this.awaited.size && this.stage ? { part: this.stage.done / Math.max(1, this.stage.of) } : {}),
          }
        : {
            text: `Серверы: задания, запуски и точки — ${read} из ${all}${this.begun && this.awaited.size ? ` · жду ${[...this.awaited].map(escapeHtml).join(', ')}` : ''}`,
            state: state(!this.awaited.size),
            part: read / all,
          };
    // The server the report is about is most of the wait, the old chains' sizes the next; printing is a moment.
    const steps: Step[] = [{ ...mine, weight: 3 }];
    if (this.others.length) {
      const of = this.others.length;
      const kept = !this.othersKept ? '' : this.othersKept === of ? ' (из памяти)' : ` (${this.othersKept} из памяти)`;
      steps.push({ text: `Остальные серверы, для старых цепочек — ${this.othersRead} из ${of}${kept}`, state: state(this.othersRead === of), part: this.othersRead / of });
    }
    const sizes = this.sizes;
    const sized: Step = !sizes
      ? { text: 'Размеры старых цепочек', state: 'next' }
      : !sizes.of
        ? { text: 'Размеры старых цепочек — читать нечего', state: 'done' }
        : {
            text: `Размеры старых цепочек — ${sizes.done} из ${sizes.of}${sizes.kept ? ` (${sizes.kept} из памяти)` : ''}`,
            state: sizes.done >= sizes.of ? 'done' : 'now',
            part: sizes.done / sizes.of,
          };
    steps.push({ ...sized, weight: 2 }, { text: 'PDF и Excel', state: this.printing ? 'now' : 'next' });
    return steps;
  }

  private tell(): void {
    this.told(this.steps());
  }
}

const stageWords = ({ stage, done, of }: ReadStage): string =>
  stage === 'configurations' ? `настройки заданий по одному — ${done} из ${of}` : `как прошли последние запуски — ${done} из ${of}`;

/**
 * The VM report, read and printed when somebody asks for it: one server's
 * machines — `/vms`, or the key of the report menu — or every server's in one
 * file. Every server is read either way, for whose each old chain is; the
 * servers it is about, for their machines too. A PDF to read, and an Excel
 * of the same rows to filter.
 *
 * What it learns is kept, so the next report waits for less: a list or a
 * job's settings a server never answered (`ServerHabits`), the old chains'
 * sizes for a day, and each server's reading for ten minutes — taken only for
 * whose a chain is: the server a report is about is read afresh every time,
 * so a job just changed shows changed.
 */
@Injectable()
export class MachinesReports {
  private readonly logger = new Logger(MachinesReports.name);
  private readonly timezone: string;
  private readonly habits = new Map<string, ServerHabits>();
  private readonly sizes: ChainSizes = new Map();
  private readonly kept = new Map<string, { at: number; reading: Promise<MachinesServer> }>();
  /** How long each report took last time, from asked to sent: by server, '' for every one. */
  private readonly took = new Map<string, number>();

  constructor(
    config: ConfigService,
    private readonly estates: ServerEstates,
    private readonly printer: ReportPrinter,
  ) {
    this.timezone = config.getOrThrow<AppConfig['telegram']>('telegram').timezone;
  }

  /** The report on `estate`, or on every server: said at once to be coming, step by step, the files to follow. */
  asked(estate: ServerEstate | undefined): Answer {
    const what = `список ВМ под бэкапом ${estate ? escapeHtml(estate.name) : 'всех серверов'}`;
    const key = estate?.name ?? '';
    const before = this.took.get(key);
    const { scope, others } = this.scopeOf(estate);
    return {
      text: `⏳ <b>Готовлю ${what}</b>`,
      waiting: {
        what,
        steps: new MachinesSteps(scope, others).steps(),
        ...(before !== undefined ? { before } : {}),
        note: 'Придут PDF и Excel, а бот пока отвечает на другие команды.',
        sent: 'PDF и Excel ниже.',
        took: (ms) => this.took.set(key, ms),
      },
      later: (progress) => this.answer(estate, progress),
    };
  }

  async answer(estate: ServerEstate | undefined, progress: Progress = () => undefined): Promise<Answer> {
    const at = Date.now();
    this.forget(at);
    const { scope, others } = this.scopeOf(estate);
    const steps = new MachinesSteps(scope, others, progress);
    steps.begin();
    const servers = await Promise.all(
      this.estates.all.map(async (one) => {
        const mine = scope.includes(one.name);
        const told = mine && scope.length === 1 ? (stage: ReadStage) => steps.reading(stage) : undefined;
        const { reading, kept } = this.readingOf(one, mine ? 'machines' : 'chains', at, told);
        const [server, address] = await Promise.all([reading, addressOf(one.baseUrl)]);
        if (mine) steps.read(one.name);
        else steps.other(kept);
        if (server.error && !kept) this.logger.warn(`VM report: ${one.name} read in part: ${server.error}`);
        return { ...server, ...(address ? { address } : {}) };
      }),
    );
    const reading: MachinesReading = { at, servers, scope };
    await readChainSizes(reading, new Map(this.estates.all.map((one) => [one.name, one.reader])), {
      known: this.sizes,
      told: (done, of, kept) => steps.sized(done, of, kept),
    });
    steps.print();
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

  /** The servers a report is about, and the others, read for whose a chain is. */
  private scopeOf(estate: ServerEstate | undefined): { scope: string[]; others: string[] } {
    const names = this.estates.all.map(({ name }) => name);
    const scope = estate ? [estate.name] : names;
    return { scope, others: names.filter((name) => !scope.includes(name)) };
  }

  /**
   * One server's reading for a report: read now — always, for a server the
   * report is about — or, for whose a chain is, one read in the last ten
   * minutes, a read still under way included.
   */
  private readingOf(one: ServerEstate, depth: 'machines' | 'chains', at: number, told?: (stage: ReadStage) => void): { reading: Promise<MachinesServer>; kept: boolean } {
    const kept = this.kept.get(one.name);
    if (depth === 'chains' && kept && at - kept.at < KEEP_MS) return { reading: kept.reading, kept: true };
    let habits = this.habits.get(one.name);
    if (!habits) this.habits.set(one.name, (habits = { silentJobs: new Map() }));
    const reading = readMachinesServer(one.name, one.reader, depth, at, this.timezone, { habits, ...(told ? { told } : {}) });
    const entry = { at, reading };
    this.kept.set(one.name, entry);
    // One that missed what whose a chain is needs is read again next time.
    void reading.then((read) => {
      if (read.chainsIncomplete && this.kept.get(one.name) === entry) this.kept.delete(one.name);
    });
    return { reading, kept: false };
  }

  /** Lets go of readings and sizes too old to be taken. */
  private forget(at: number): void {
    for (const [name, kept] of this.kept) if (at - kept.at >= KEEP_MS) this.kept.delete(name);
    for (const [key, size] of this.sizes) if (at - size.at >= SIZES_MS) this.sizes.delete(key);
  }
}

