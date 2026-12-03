/**
 * The VM report: every machine a server backs up, the job that does it, its
 * newest restore point and how its last run went; and, at the end, the
 * chains on the repositories that nothing adds to any more.
 *
 * Pure: what was read goes in, what the report says comes out. Reading is
 * `MachinesReports`; drawing it, `machines-report-page.ts`; the Excel beside
 * it, `machines-workbook.ts`.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A chain that grew this recently is somebody's, whoever's job it is under. */
export const GROWING_DAYS = 14;
/** What a point may be older than the run that should have made it: Veeam stamps a point when it takes the machine, after the run starts. */
const SLACK = HOUR;

/* ------------------------------------------------------------------ *
 * What is read
 * ------------------------------------------------------------------ */

/** One object a job names: a machine, or a container of them (vApp, folder, Org VDC). */
export interface MachinesInclude {
  name: string;
  /** The vCenter or vCloud Director it is on. */
  host: string;
  type: string;
  /** Bytes, read from Veeam's own wording of it; absent when that could not be read. */
  size?: number;
  /** Its id in the vCenter: the same however the vCenter is added to Veeam, by name or by address. */
  id?: string;
}

/** One machine of a session: how it went, and in Veeam's words why. */
export interface MachinesTask {
  name: string;
  result: string;
  reason?: string;
}

export interface MachinesJob {
  id: string;
  name: string;
  /** Veeam's type: `Backup`, `CloudDirectorBackup`, `VSphereReplica`, `BackupCopy`… */
  type: string;
  disabled: boolean;
  /** Veeam never starts it on its own. */
  manual: boolean;
  description?: string;
  /** Its schedule in words; absent when not known. */
  schedule?: string;
  /** Its retention in words. */
  retention?: string;
  repositoryId?: string;
  includes: MachinesInclude[];
  /** Its newest finished run: when it started and how it went, lower-cased. */
  lastRun?: { at: number; result: string };
  /** How each machine went in that run; absent when it could not be read. */
  tasks?: MachinesTask[];
  /**
   * The newest start its schedule asked for at least half a day before the
   * reading: a point older than that means a run that did not come. Absent
   * for a job run by hand, after another, or by a schedule not known.
   */
  dueSince?: number;
}

export interface MachinesPoint {
  /** The machine. */
  name: string;
  at: number;
}

/** One backup chain as one server lists it. */
export interface MachinesBackup {
  id: string;
  name: string;
  jobId?: string;
  repositoryId?: string;
  /** Bytes its files take up, when they were read. */
  size?: number;
  points: MachinesPoint[];
}

export interface MachinesRepository {
  id: string;
  name: string;
  /**
   * What tells one physical repository from another across servers: a share
   * attached to four servers is one folder. The server and the id where the
   * folder is not known.
   */
  key: string;
}

/** What one server said. */
export interface MachinesServer {
  server: string;
  /** Its address, as the bot reaches it. */
  address?: string;
  /** Why it could not be read in full; what was read before it is kept. */
  error?: string;
  /**
   * Set when what tells a live chain from an old one was not read in full — the jobs, the
   * repositories, the backups or the points — rather than, say, one job's configuration.
   */
  chainsIncomplete?: boolean;
  jobs: MachinesJob[];
  repositories: MachinesRepository[];
  backups: MachinesBackup[];
}

export interface MachinesReading {
  at: number;
  /** Every server, the ones the report is about and the rest, which only say whose a chain is. */
  servers: MachinesServer[];
  /** The servers the report is about: one, or all of them. */
  scope: string[];
}

/* ------------------------------------------------------------------ *
 * What the report says
 * ------------------------------------------------------------------ */

export type MachineState = 'ok' | 'warn' | 'crit' | 'neutral';

export interface MachineRow {
  server: string;
  /** The vCenter or vCloud Director it is on; '' when no include says. */
  vcenter: string;
  vm: string;
  /** Its id in the vCenter, when the job names it by itself. */
  objectId?: string;
  /** How the job names it, when not by itself: «из ttc_main_vdc». */
  via?: string;
  job: string;
  /** Backup, vCD, Replica, Copy… */
  kind: string;
  repository: string;
  schedule: string;
  retention: string;
  lastPoint?: number;
  points: number;
  size?: number;
  state: MachineState;
  /** The state in a word or two: «свежая», «нет точки», «ошибка»… */
  stateText: string;
  /** What Veeam said of the machine, or why the state is what it is. */
  reason?: string;
  lastRun?: { at: number; result: string };
  manual: boolean;
}

/**
 * Why an old chain is there:
 * - `deleted`: no job on any server has its name;
 * - `stale`: a job of that name writes a newer chain, and this one is left;
 * - `disabled`: its job is switched off;
 * - `outside`: on no repository — a VeeamZIP, an exported backup, one imported from a folder;
 * - `removed`: a machine taken out of a live job, whose points are still in that job's chain.
 */
export type ChainKind = 'deleted' | 'stale' | 'disabled' | 'outside' | 'removed';

export interface OldChain {
  kind: ChainKind;
  name: string;
  repository: string;
  /** The servers that list it: it is deleted from the one where it is Orphaned. */
  servers: string[];
  /** For `disabled` and `removed`: the job. */
  job?: string;
  machines: number;
  points: number;
  first?: number;
  last?: number;
  size?: number;
  /** The job's description, where a ticket and a keep-until date are written. */
  note?: string;
}

export interface MachinesFinding {
  status: 'crit' | 'warn' | 'ok';
  title: string;
  text: string;
}

export interface MachinesReport {
  at: number;
  /** One server's name, or «Все серверы». */
  title: string;
  /** Whether it is about every server. */
  every: boolean;
  servers: Array<{ name: string; address?: string; error?: string; jobs: number; machines: number }>;
  rows: MachineRow[];
  /** Enabled jobs in the report. */
  jobs: number;
  disabled: Array<{ server: string; job: string; machines: string[]; note?: string }>;
  vcenters: Array<{ name: string; machines: number; size: number; jobs: number }>;
  repositories: Array<{ name: string; machines: number; jobs: number }>;
  /**
   * Machines two enabled backup jobs keep. `manual` when one of them runs only
   * by hand: a second backup then only when somebody starts it — shown, and not
   * called a problem.
   */
  twice: Array<{ vm: string; vcenter: string; jobs: string[]; manual: boolean }>;
  chains: OldChain[];
  /** What the old chains leave out, and why. */
  hidden: {
    growing: number;
    carriedOn: string[];
    /** Listed as imported here, and the same points as a chain a live job writes on another server. */
    imported: number;
    /** Servers not read in full: a live chain of theirs may be among the old ones. */
    unread: string[];
  };
  findings: MachinesFinding[];
  verdict: { status: 'ok' | 'warn' | 'crit'; text: string };
}

/* ------------------------------------------------------------------ *
 * Words
 * ------------------------------------------------------------------ */

export const plural = (n: number, one: string, few: string, many: string): string => {
  const tens = n % 100;
  const ones = n % 10;
  if (tens >= 11 && tens <= 14) return many;
  return ones === 1 ? one : ones >= 2 && ones <= 4 ? few : many;
};

/** A job's kind as the report names it. */
export const kindOf = (type: string): string => {
  const t = type.toLowerCase();
  if (t === 'clouddirectorbackup') return 'vCD';
  if (t.includes('replica')) return 'Replica';
  if (t.includes('copy')) return 'Copy';
  if (t === 'backup') return 'Backup';
  return type || '—';
};

/** Whether the job keeps restore points of its own machines, so a duplicate of it is a duplicate. */
const primary = (kind: string): boolean => kind === 'Backup' || kind === 'vCD';

const UNITS: Record<string, number> = { b: 1, kb: 2 ** 10, mb: 2 ** 20, gb: 2 ** 30, tb: 2 ** 40, pb: 2 ** 50 };

/**
 * Bytes from Veeam's wording of a size, «3,9 TB» or «62 GB»: a machine's used
 * space as the job's include gives it. Undefined for anything else, which is
 * then shown as unknown rather than guessed.
 */
export const bytesOf = (text: string | undefined): number | undefined => {
  const m = /^\s*([\d\s.,]+?)\s*([kmgtp]?b)\s*$/i.exec(text ?? '');
  if (!m) return undefined;
  const number = Number(m[1].replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(number) ? Math.round(number * UNITS[m[2].toLowerCase()]) : undefined;
};

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** How old a point is: hours under two days, days after. */
export const ageWords = (ms: number): string => {
  const hours = Math.max(0, Math.floor(ms / HOUR));
  return hours < 48 ? `${hours} ч` : `${Math.floor(hours / 24)} дн.`;
};

/* ------------------------------------------------------------------ *
 * The machines
 * ------------------------------------------------------------------ */

/** Each job's chains' points by machine, lower-cased: how many, and the newest. */
const pointsByMachine = (server: MachinesServer): Map<string, Map<string, { count: number; newest: number }>> => {
  const byJob = new Map<string, Map<string, { count: number; newest: number }>>();
  for (const backup of server.backups) {
    if (!backup.jobId) continue;
    const machines = byJob.get(backup.jobId) ?? new Map<string, { count: number; newest: number }>();
    for (const point of backup.points) {
      const key = point.name.toLowerCase();
      const known = machines.get(key) ?? { count: 0, newest: 0 };
      known.count += 1;
      known.newest = Math.max(known.newest, point.at);
      machines.set(key, known);
    }
    byJob.set(backup.jobId, machines);
  }
  return byJob;
};

/**
 * The machines a job backs up now: what its newest run took, and every
 * machine it names by itself. A job that names a container and has no run
 * to say what is in it goes by its newest points.
 */
const machinesOf = (
  job: MachinesJob,
  points: Map<string, { count: number; newest: number }> | undefined,
  vapps: ReadonlySet<string> = new Set(),
): Array<{ name: string; via?: string; host: string; size?: number; id?: string }> => {
  const containers = job.includes.filter((include) => include.type.toLowerCase() !== 'virtualmachine');
  const viaOf = (host: string) => {
    const on = containers.filter((container) => !host || container.host === host);
    return on.length === 1 ? `из ${on[0].name}` : containers.length ? `из ${containers.map((container) => container.name).join(', ')}` : undefined;
  };
  const hostOf = (name: string): { host: string; size?: number; id?: string } => {
    const own = job.includes.find((include) => same(include.name, name));
    if (own) return { host: own.host, size: own.size, ...(own.id ? { id: own.id } : {}) };
    const hosts = [...new Set(job.includes.map((include) => include.host).filter(Boolean))];
    return { host: hosts.length === 1 ? hosts[0] : '' };
  };
  const out = new Map<string, { name: string; via?: string; host: string; size?: number; id?: string }>();
  const add = (name: string) => {
    if (!name || out.has(name.toLowerCase())) return;
    const { host, size, id } = hostOf(name);
    const named = job.includes.some((include) => same(include.name, name) && include.type.toLowerCase() === 'virtualmachine');
    out.set(name.toLowerCase(), { name, host, ...(size !== undefined ? { size } : {}), ...(named && id ? { id } : {}), ...(named ? {} : { via: viaOf(host) }) });
  };
  // A job that names its machines one by one backs up those. A vCloud run also has a task for
  // the vApp that holds them, and two jobs taking different machines of one vApp each have it.
  const oneByOne = job.includes.length > 0 && !containers.length;
  // A vApp's task that failed says so of its machines, which have tasks of their own.
  const vappTask = (task: MachinesTask) => vapps.has(task.name.toLowerCase()) || /^Failed to process the following VMs/i.test(task.reason ?? '');
  if (!oneByOne) for (const task of job.tasks ?? []) if (!vappTask(task)) add(task.name);
  for (const include of job.includes) if (include.type.toLowerCase() === 'virtualmachine') add(include.name);
  if (!job.tasks?.length && containers.length && points) {
    // The newest day of its points: what it took the last time it ran.
    const newest = Math.max(0, ...[...points.values()].map((point) => point.newest));
    for (const [name, point] of points) if (newest - point.newest < DAY) add(name);
  }
  return [...out.values()];
};

/** The vApps a server's jobs name: a task of that name is the vApp's, not a machine's. */
const vappsOf = (server: MachinesServer): Set<string> =>
  new Set(server.jobs.flatMap((job) => job.includes.filter((include) => include.type.toLowerCase() === 'vapp').map((include) => include.name.toLowerCase())));

/** One machine's row: its points, and how it stands. */
const rowOf = (
  at: number,
  server: MachinesServer,
  job: MachinesJob,
  machine: { name: string; via?: string; host: string; size?: number; id?: string },
  points: { count: number; newest: number } | undefined,
  repository: string,
): MachineRow => {
  const kind = kindOf(job.type);
  const task = job.tasks?.find((candidate) => same(candidate.name, machine.name));
  const base = {
    server: server.server,
    vcenter: machine.host,
    vm: machine.name,
    ...(machine.id ? { objectId: machine.id } : {}),
    ...(machine.via ? { via: machine.via } : {}),
    job: job.name,
    kind,
    repository,
    schedule: job.schedule ?? '—',
    retention: job.retention ?? '—',
    ...(points?.newest ? { lastPoint: points.newest } : {}),
    points: points?.count ?? 0,
    ...(machine.size !== undefined ? { size: machine.size } : {}),
    ...(job.lastRun ? { lastRun: job.lastRun } : {}),
    manual: job.manual,
  };
  const reason = task?.reason || undefined;
  const state = (state: MachineState, stateText: string, why?: string): MachineRow => ({ ...base, state, stateText, ...(why ? { reason: why } : {}) });

  // What its last run said of it, whether Veeam or a person started that run: a replica of a
  // migration, started by hand, warns as much as a nightly backup does.
  if (task?.result === 'failed') return state('crit', 'ошибка', reason);
  if (task?.result === 'warning' && (job.manual || kind === 'Replica' || kind === 'Copy')) return state('warn', 'предупреждение', reason);
  if (job.manual) return state('neutral', 'вручную');
  if (kind === 'Replica') return state(task ? 'ok' : 'neutral', task ? 'реплика: успешно' : 'реплика');
  if (kind === 'Copy') return state('neutral', 'копия');
  if (!points?.count) {
    return state('crit', 'нет точки', task ? 'запуск прошёл, а точки нет' : job.lastRun ? 'в последнем запуске её не было: добавлена позже или не найдена' : undefined);
  }
  if (task?.result === 'warning') return state('warn', 'предупреждение', reason);
  // Owed by the schedule's newest start that is half a day old; by the job's newest run only
  // for a job with no start of its own, run after another. Not by the newest session: a retry
  // takes on only the machines that failed, and the ones saved before it are not late.
  const due = job.dueSince ?? job.lastRun?.at;
  if (due && points.newest < due - SLACK) {
    return state(
      'warn',
      `точка старая · ${ageWords(at - points.newest)}`,
      job.lastRun?.result === 'failed'
        ? 'последний запуск задания упал'
        : job.dueSince === undefined || (job.lastRun && job.lastRun.at >= job.dueSince - SLACK)
          ? 'запуск задания её не взял'
          : 'запуск по расписанию не состоялся',
    );
  }
  return state('ok', 'свежая');
};

/* ------------------------------------------------------------------ *
 * Old chains
 * ------------------------------------------------------------------ */

/** One server's view of one chain, with the job it is linked to there, if any. */
interface View {
  server: MachinesServer;
  backup: MachinesBackup;
  repository?: MachinesRepository;
  job?: MachinesJob;
  newest?: number;
}

/**
 * The chains on the repositories, each once however many servers list it,
 * and whether anything still writes to it.
 *
 * Two servers' views are one chain when they are in one folder under one
 * name. Not by their newest points: a server that imported a chain lists it
 * as it was when it last rescanned the repository, and keeps listing those
 * points while the server that writes it goes on. Nor by the job's name: a
 * renamed job writes on under its backup's old name — CLT_KHC_1 Nurly zhol
 * writes CLT_KHC_ICCT_VM. A chain is live when any server's view of it is a
 * live job's, or when any of its points is a point of such a view.
 */
/** The id Veeam gives a backup that is on no repository: a VeeamZIP, an export, an import from a folder. */
const NO_REPOSITORY = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;

type Found = { kind: Exclude<ChainKind, 'removed'>; group: View[]; off?: MachinesJob };

const classify = (reading: MachinesReading): { found: Found[]; hidden: MachinesReport['hidden'] } => {
  const views: View[] = reading.servers.flatMap((server) => {
    const repositories = new Map(server.repositories.map((repository) => [repository.id, repository]));
    const jobs = new Map(server.jobs.map((job) => [job.id, job]));
    return server.backups.map((backup) => ({
      server,
      backup,
      repository: backup.repositoryId ? repositories.get(backup.repositoryId) : undefined,
      job: backup.jobId ? jobs.get(backup.jobId) : undefined,
      newest: backup.points.length ? Math.max(...backup.points.map((point) => point.at)) : undefined,
    }));
  });
  const whereOf = (view: View) => view.repository?.key ?? `${view.server.server}:${view.backup.repositoryId ?? ''}`;
  const groups = new Map<string, View[]>();
  for (const view of views) {
    const key = `${whereOf(view)}|${view.backup.name.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), view]);
  }
  // Every point of a chain a live job writes, by folder, machine and second: the server that
  // writes a chain gives its points' times in milliseconds, one that imported it cuts them to seconds.
  const pointKey = (where: string, point: MachinesPoint) => `${where}|${point.name.toLowerCase()}|${Math.floor(point.at / 1000)}`;
  const livePoints = new Set(views.filter((view) => view.job && !view.job.disabled).flatMap((view) => view.backup.points.map((point) => pointKey(whereOf(view), point))));
  // The names a live job writes under: its own, and its backup's, which a renamed job keeps.
  const enabledNames = new Set([
    ...reading.servers.flatMap((server) => server.jobs.filter((job) => !job.disabled).map((job) => job.name.toLowerCase())),
    ...views.filter((view) => view.job && !view.job.disabled).map((view) => view.backup.name.toLowerCase()),
  ]);
  const scoped = new Set(reading.scope);

  const found: Found[] = [];
  let growing = 0;
  let imported = 0;
  const carriedOn = new Set<string>();
  for (const group of groups.values()) {
    // On a repository a server of the report uses.
    if (!group.some((view) => scoped.has(view.server.server))) continue;
    const linked = group.filter((view) => view.job);
    if (linked.some((view) => !view.job?.disabled)) continue;
    if (group.some((view) => view.backup.points.some((point) => livePoints.has(pointKey(whereOf(view), point))))) {
      imported += 1;
      continue;
    }
    const newest = Math.max(-Infinity, ...group.flatMap((view) => (view.newest === undefined ? [] : [view.newest])));
    const off = linked.find((view) => view.job?.disabled)?.job;
    if (off) {
      // A switched-off job whose chain grew after its last run: another server carries it on.
      if (Number.isFinite(newest) && newest > (off.lastRun?.at ?? 0) + DAY && reading.at - newest < GROWING_DAYS * DAY) {
        carriedOn.add(off.name);
        continue;
      }
      found.push({ kind: 'disabled', group, off });
      continue;
    }
    if (Number.isFinite(newest) && reading.at - newest < GROWING_DAYS * DAY) {
      growing += 1;
      continue;
    }
    const outside = group.every((view) => !view.backup.repositoryId || NO_REPOSITORY.test(view.backup.repositoryId));
    found.push({ kind: outside ? 'outside' : enabledNames.has(group[0].backup.name.toLowerCase()) ? 'stale' : 'deleted', group });
  }
  const unread = reading.servers.filter((server) => server.chainsIncomplete).map((server) => server.server);
  return { found, hidden: { growing, carriedOn: [...carriedOn].sort(), imported, unread } };
};

/**
 * The backups whose files are worth reading for the old chains' sizes: every
 * server's view of each, since a server on an older Veeam cannot list a
 * backup's files and another that sees the same chain can.
 */
export const oldChainViews = (reading: MachinesReading): Array<Array<{ server: string; backupId: string }>> =>
  classify(reading).found.map(({ group }) => group.map((view) => ({ server: view.server.server, backupId: view.backup.id })));

/**
 * What the folder a chain is in is called: the repository named after the folder, where one
 * is — a server may attach a share under another repository's name, as 123's BKP06 points at
 * BKP05's folder — else the one a server of the report calls it, else any.
 */
const repositoryNameOf = (group: View[], scoped: ReadonlySet<string>): string | undefined => {
  const repositories = group.flatMap((view) => (view.repository ? [{ repository: view.repository, scoped: scoped.has(view.server.server) }] : []));
  const folder = repositories[0]?.repository.key.split(':')[1];
  return (
    repositories.find(({ repository }) => folder && repository.name.toLowerCase() === folder)?.repository.name ??
    repositories.find((one) => one.scoped)?.repository.name ??
    repositories[0]?.repository.name
  );
};

/** The old chains of the report, each once, biggest first within its kind; then the machines taken out of live jobs. */
export const chainsOf = (reading: MachinesReading): { chains: OldChain[]; hidden: MachinesReport['hidden'] } => {
  const scoped = new Set(reading.scope);
  const { found, hidden } = classify(reading);
  const chains: OldChain[] = found.map(({ kind, group, off }) => {
    const richest = [...group.map((view) => view.backup.points)].sort((a, b) => b.length - a.length)[0] ?? [];
    const sizes = group.map((view) => view.backup.size).filter((size): size is number => size !== undefined && size > 0);
    return {
      kind,
      name: group[0].backup.name,
      repository: repositoryNameOf(group, scoped) ?? (kind === 'outside' ? 'вне репозитория' : 'репозиторий не найден'),
      servers: [...new Set(group.map((view) => view.server.server))],
      machines: new Set(richest.map((point) => point.name.toLowerCase())).size,
      points: richest.length,
      ...(richest.length ? { first: Math.min(...richest.map((point) => point.at)), last: Math.max(...richest.map((point) => point.at)) } : {}),
      ...(sizes.length ? { size: Math.max(...sizes) } : {}),
      ...(off ? { job: off.name, ...(off.description && !/^created by /i.test(off.description) ? { note: off.description } : {}) } : {}),
    };
  });

  // Machines taken out of a live job, still in its chain.
  for (const server of reading.servers.filter((candidate) => scoped.has(candidate.server))) {
    const byJob = pointsByMachine(server);
    for (const job of server.jobs) {
      if (job.disabled || kindOf(job.type) !== 'Backup') continue;
      // A job that names a folder or a tag says what is in it only through its newest run; one whose
      // configuration and runs were not read says nothing, and every machine of its chain would look taken out.
      if (!job.tasks?.length && (!job.includes.length || job.includes.some((include) => include.type.toLowerCase() !== 'virtualmachine'))) continue;
      const now = new Set(machinesOf(job, byJob.get(job.id), vappsOf(server)).map((machine) => machine.name.toLowerCase()));
      for (const [name, point] of byJob.get(job.id) ?? []) {
        if (now.has(name)) continue;
        const shown = server.backups.flatMap((backup) => (backup.jobId === job.id ? backup.points : [])).find((candidate) => candidate.name.toLowerCase() === name)?.name ?? name;
        const repository = server.repositories.find((candidate) => candidate.id === job.repositoryId)?.name ?? '—';
        chains.push({ kind: 'removed', name: shown, repository, servers: [server.server], job: job.name, machines: 1, points: point.count, last: point.newest });
      }
    }
  }

  const ORDER: Record<ChainKind, number> = { deleted: 0, stale: 1, disabled: 2, outside: 3, removed: 4 };
  // The biggest first, then the longest left; an empty record, which holds nothing, last.
  chains.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (b.size ?? 0) - (a.size ?? 0) || (a.last ?? Infinity) - (b.last ?? Infinity) || a.name.localeCompare(b.name));
  return { chains, hidden };
};

/* ------------------------------------------------------------------ *
 * The report
 * ------------------------------------------------------------------ */

const STATE_ORDER: Record<MachineState, number> = { crit: 0, warn: 1, neutral: 2, ok: 3 };

/** What a replica writes to: the host it replicates to, not a repository. */
export const REPLICA_TARGET = 'реплика: на хост';
/** A repository the job names and no list of the server has: a scale-out or a cloud one. */
export const UNLISTED = 'не в списке репозиториев';

export const machinesReportOf = (reading: MachinesReading): MachinesReport => {
  const scoped = reading.servers.filter((server) => reading.scope.includes(server.server));
  const every = reading.scope.length > 1;
  const rows: MachineRow[] = [];
  const disabled: MachinesReport['disabled'] = [];
  let jobs = 0;
  for (const server of scoped) {
    const repositories = new Map(server.repositories.map((repository) => [repository.id, repository.name]));
    const byJob = pointsByMachine(server);
    const vapps = vappsOf(server);
    for (const job of server.jobs) {
      const machines = machinesOf(job, byJob.get(job.id), vapps);
      if (job.disabled) {
        disabled.push({ server: server.server, job: job.name, machines: machines.map((machine) => machine.name), ...(job.description && !/^created by /i.test(job.description) ? { note: job.description } : {}) });
        continue;
      }
      if (!machines.length) continue;
      jobs += 1;
      const repository = kindOf(job.type) === 'Replica' ? REPLICA_TARGET : job.repositoryId ? repositories.get(job.repositoryId) ?? UNLISTED : '—';
      for (const machine of machines) rows.push(rowOf(reading.at, server, job, machine, byJob.get(job.id)?.get(machine.name.toLowerCase()), repository));
    }
  }
  rows.sort(
    (a, b) =>
      reading.scope.indexOf(a.server) - reading.scope.indexOf(b.server) ||
      Number(!a.vcenter) - Number(!b.vcenter) ||
      a.vcenter.localeCompare(b.vcenter) ||
      a.vm.localeCompare(b.vm, 'ru', { sensitivity: 'base' }) ||
      a.job.localeCompare(b.job),
  );

  const tally = <K extends string>(keyOf: (row: MachineRow) => K) => {
    const by = new Map<K, MachineRow[]>();
    for (const row of rows) by.set(keyOf(row), [...(by.get(keyOf(row)) ?? []), row]);
    return by;
  };
  const vcenters = [...tally((row) => row.vcenter)].map(([name, of]) => ({
    name,
    machines: of.length,
    size: of.reduce((sum, row) => sum + (row.size ?? 0), 0),
    jobs: new Set(of.map((row) => `${row.server}|${row.job}`)).size,
  }));
  const repositories = [...tally((row) => row.repository)]
    .map(([name, of]) => ({ name, machines: of.length, jobs: new Set(of.map((row) => `${row.server}|${row.job}`)).size }))
    .sort((a, b) => b.machines - a.machines);

  // The same machine kept by two backup jobs — on one server, or across them. A replica or a
  // copy beside a backup is by design; a job run by hand is shown, marked, and not a problem.
  // One machine is one name on one vCenter — or one name with one id there, since a server may
  // have the vCenter added by its address and another by its name: 10.20.0.3 and vc01alm01mgmt.
  const byName = new Map<string, MachineRow[]>();
  for (const row of rows) if (primary(row.kind)) byName.set(row.vm.toLowerCase(), [...(byName.get(row.vm.toLowerCase()) ?? []), row]);
  const sameMachine = (a: MachineRow, b: MachineRow) =>
    a.objectId && b.objectId ? a.objectId === b.objectId : a.vcenter.toLowerCase() === b.vcenter.toLowerCase();
  const kept: MachineRow[][] = [];
  for (const named of byName.values()) {
    const clusters: MachineRow[][] = [];
    for (const row of named) {
      const into = clusters.find((cluster) => cluster.some((other) => sameMachine(row, other)));
      if (into) into.push(row);
      else clusters.push([row]);
    }
    kept.push(...clusters);
  }
  const twice = kept
    .filter((of) => new Set(of.map((row) => `${row.server}|${row.job}`)).size > 1 && of.some((row) => !row.manual))
    .map((of) => ({
      vm: of[0].vm,
      vcenter: [...new Set(of.map((row) => row.vcenter).filter(Boolean))].join(' / '),
      // The scheduled jobs first: they are the ones that back it up every night.
      jobs: [...of].sort((a, b) => Number(a.manual) - Number(b.manual)).map((row) => `${every ? `${row.server}: ` : ''}${row.job}${row.manual ? ' (вручную)' : ''}`),
      manual: of.filter((row) => !row.manual).length < 2,
    }))
    .sort((a, b) => Number(a.manual) - Number(b.manual) || a.vm.localeCompare(b.vm));

  const { chains, hidden } = chainsOf(reading);
  const report: MachinesReport = {
    at: reading.at,
    title: every ? 'Все серверы' : reading.scope[0],
    every,
    servers: scoped.map((server) => ({
      name: server.server,
      ...(server.address ? { address: server.address } : {}),
      ...(server.error ? { error: server.error } : {}),
      jobs: new Set(rows.filter((row) => row.server === server.server).map((row) => row.job)).size,
      machines: rows.filter((row) => row.server === server.server).length,
    })),
    rows,
    jobs,
    disabled,
    vcenters,
    repositories,
    twice,
    chains,
    hidden,
    findings: [],
    verdict: { status: 'ok', text: '' },
  };
  report.findings = findingsOf(report);
  report.verdict = verdictOf(report);
  return report;
};

/** What Veeam said, cut for the cover: the remarks pages have it whole. */
const shortly = (text: string | undefined, most = 110): string => {
  const plain = (text ?? '').replace(/\s+/g, ' ').trim();
  return plain.length > most ? `${plain.slice(0, most - 1).trimEnd()}…` : plain;
};

const names = (rows: MachineRow[], most = 4): string =>
  `${rows.slice(0, most).map((row) => row.vm).join(', ')}${rows.length > most ? ` и ещё ${rows.length - most}` : ''}`;

const TB = 2 ** 40;
export const sizeWords = (bytes: number | undefined): string => {
  if (!bytes) return '—';
  if (bytes >= TB) return `${(bytes / TB).toFixed(1).replace('.', ',')} ТБ`;
  return `${Math.max(1, Math.round(bytes / 2 ** 30))} ГБ`;
};

/** What to look at first: the jobs whose machines failed or have no point, the late ones, the doubles, the old chains. */
const findingsOf = (report: MachinesReport): MachinesFinding[] => {
  const found: MachinesFinding[] = [];
  const byJob = new Map<string, MachineRow[]>();
  for (const row of report.rows) {
    if (row.state !== 'crit' && row.state !== 'warn') continue;
    const key = `${row.server}|${row.job}`;
    byJob.set(key, [...(byJob.get(key) ?? []), row]);
  }
  const prefix = (row: MachineRow) => (report.every ? `${row.server} · ` : '');
  for (const of of [...byJob.values()].sort((a, b) => STATE_ORDER[a[0].state] - STATE_ORDER[b[0].state] || b.length - a.length)) {
    const [first] = of;
    const failed = of.filter((row) => row.stateText === 'ошибка');
    const none = of.filter((row) => row.stateText === 'нет точки');
    const late = of.filter((row) => row.state === 'warn');
    const n = of.length;
    if (failed.length || none.length) {
      const what = failed.length ? `${failed.length} ${plural(failed.length, 'ВМ', 'ВМ', 'ВМ')} с ошибкой` : `у ${none.length} ВМ нет точки`;
      const why = (failed[0] ?? none[0]).reason;
      found.push({ status: 'crit', title: `${prefix(first)}${first.job}: ${what}`, text: `${names(failed.length ? failed : none)}.${why ? ` ${shortly(why)}` : ''}${first.lastRun ? '' : ' Запусков задания за 40 дней не видно.'}` });
    } else {
      const what = late.every((row) => row.stateText.startsWith('точка старая')) ? 'точка старая' : late[0].stateText;
      found.push({ status: 'warn', title: `${prefix(first)}${first.job}: ${n} ВМ — ${what}`, text: `${names(late)}.${late[0].reason ? ` ${shortly(late[0].reason)}` : ''}` });
    }
  }
  const scheduledTwice = report.twice.filter((one) => !one.manual);
  if (scheduledTwice.length) {
    const [one] = scheduledTwice;
    found.push({
      status: 'warn',
      title: `${scheduledTwice.length} ${plural(scheduledTwice.length, 'ВМ стоит', 'ВМ стоят', 'ВМ стоят')} в двух заданиях по расписанию`,
      text: `${one.vm}: ${one.jobs.join(' и ')}${scheduledTwice.length > 1 ? ` и ещё ${scheduledTwice.length - 1}` : ''}. Убрать из одного, если это не задумано.`,
    });
  }
  const old = report.chains.filter((chain) => chain.kind !== 'removed');
  if (old.length) {
    const bytes = old.reduce((sum, chain) => sum + (chain.size ?? 0), 0);
    found.push({
      status: 'ok',
      title: `${old.length} ${plural(old.length, 'старая цепочка', 'старые цепочки', 'старых цепочек')} на диске${bytes ? `: ${sizeWords(bytes)}` : ''}`,
      text: 'Их не пополняет ни одно включённое задание ни на одном сервере. Список и как удалить — в конце отчёта.',
    });
  }
  if (report.disabled.length) {
    const machines = report.disabled.reduce((sum, job) => sum + job.machines.length, 0);
    found.push({
      status: 'ok',
      // No machine at all is a configuration not read — 66 lets its job list time out — not an empty job.
      title: `${report.disabled.length} ${plural(report.disabled.length, 'задание отключено', 'задания отключены', 'заданий отключены')}${machines ? `: ${machines} ВМ в них не бэкапятся` : ''}`,
      text: report.every ? 'Если ВМ есть в списке выше — её бэкапит другое задание.' : 'Если ВМ переехали на другой сервер, это видно в отчёте «Все серверы».',
    });
  }
  // Five at most: three jobs in trouble, then a machine backed up twice every night — which
  // three failing jobs must not push off — then three jobs that warned, then the old chains, then the rest.
  const crit = found.filter((finding) => finding.status === 'crit');
  const doubles = found.filter((finding) => finding.status === 'warn' && finding.title.includes('в двух заданиях'));
  const warn = found.filter((finding) => finding.status === 'warn' && !doubles.includes(finding));
  const chains = found.filter((finding) => finding.status === 'ok' && /цепоч/.test(finding.title));
  const info = found.filter((finding) => finding.status === 'ok' && !chains.includes(finding));
  return [...crit.slice(0, 3), ...doubles, ...warn.slice(0, 3), ...chains, ...warn.slice(3), ...crit.slice(3), ...info].slice(0, 5);
};

const verdictOf = (report: MachinesReport): MachinesReport['verdict'] => {
  const crit = report.rows.filter((row) => row.state === 'crit').length;
  const warn = report.rows.filter((row) => row.state === 'warn').length;
  const scheduled = report.rows.filter((row) => !row.manual && row.state !== 'neutral').length;
  const ok = report.rows.filter((row) => row.state === 'ok').length;
  const rest = `${ok} из ${scheduled} ВМ по расписанию — с точкой вовремя.`;
  if (!report.rows.length) return { status: 'warn', text: 'ни одной ВМ не прочитано: сервер не ответил или заданий нет.' };
  if (crit) return { status: 'crit', text: `у ${crit} ВМ ошибка или нет точки${warn ? `, у ${warn} — точка старая или предупреждение` : ''}. ${rest}` };
  if (warn) return { status: 'warn', text: `у ${warn} ВМ точка старая или предупреждение. ${rest}` };
  return { status: 'ok', text: `все ${scheduled} ВМ по расписанию — с точкой вовремя.` };
};
