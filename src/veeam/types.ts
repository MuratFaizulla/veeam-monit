/**
 * The part of the Veeam Backup & Replication REST API (spec 1.2-rev1) this
 * service consumes. Every field is optional on purpose: the exact shape differs
 * between VBR builds, and a missing property must never abort a monitor cycle.
 *
 * What is read, and nothing else:
 *   GET /api/v1/serverTime                                  — reachability
 *   GET /api/v1/jobs/states                                 — VeeamJobState
 *   GET /api/v1/jobs, /api/v1/jobs/{id}                     — VeeamJob
 *   GET /api/v1/sessions                                    — VeeamSession, restores included
 *   GET /api/v1/sessions/{id}/taskSessions                  — VeeamTaskSession
 *   GET /api/v1/sessions/{id}/logs, /api/v1/taskSessions/{id}/logs — VeeamLogRecord
 *   GET /api/v1/backups, /api/v1/restorePoints              — VeeamBackup, VeeamRestorePoint
 *   GET /api/v1/backups/{id}/backupFiles                    — VeeamBackupFile
 *   GET /api/v1/backupInfrastructure/repositories/states    — VeeamRepositoryState
 *   GET /api/v1/backupInfrastructure/repositories, /proxies — VeeamNamedResource
 * plus POST /api/oauth2/token for VeeamTokenResponse. Every one of them is a
 * GET: this service has no business changing anything on the backup server.
 *
 * The file used to carry 21 models covering jobs configuration, backups,
 * restore points, replicas, licensing, proxies and malware events. Those served
 * the dashboard; it is gone, and so are they.
 */

export interface VeeamTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  username?: string;
  mfa_token?: string;
}

export interface VeeamPagination {
  total?: number;
  count?: number;
  skip?: number;
  limit?: number;
}

/** Envelope every collection endpoint answers with. */
export interface VeeamCollection<T> {
  data?: T[];
  pagination?: VeeamPagination;
}

/** Item of GET /api/v1/jobs/states — the runtime state of a job. */
export interface VeeamJobState {
  id?: string;
  name?: string;
  type?: string;
  status?: string;
  lastRun?: string;
  lastResult?: string;
  nextRun?: string;
  objectsCount?: number;
}

/**
 * Item of GET /api/v1/sessions. Two things are read: `result.message`, which
 * supplies the reason a job failed, and `progressPercent`/`creationTime` for
 * the sessions that are still running.
 */
export interface VeeamSession {
  id?: string;
  name?: string;
  jobId?: string;
  sessionType?: string;
  creationTime?: string;
  endTime?: string;
  state?: string;
  /** 0-100 while the session is working; absent before it reports any. */
  progressPercent?: number;
  result?: {
    result?: string;
    message?: string;
    /** Somebody stopped it; `null` on some kinds, as on an Instant Recovery. */
    isCanceled?: boolean | null;
  };
}

/**
 * One record of GET /api/v1/sessions/{id}/logs or /api/v1/taskSessions/{id}/logs.
 *
 * On a server whose REST API predates task sessions (1.1), "Processing
 * <machine>" records are the only place a machine's outcome is written down.
 * A session's log also ends with Veeam's verdict on its speed — "Load: Source
 * 3% > Proxy 0% > Network 7% > Target 97%", "Primary bottleneck: Target" —
 * and a task's names the proxy and transport mode of every disk.
 */
export interface VeeamLogRecord {
  /** `Succeeded`, `Warning`, `Failed` or `None`. */
  status?: string;
  title?: string;
}

export interface VeeamTaskProgress {
  duration?: string | null;
  processingRate?: string | null;
  bottleneck?: string | null;
  processedSize?: number | null;
  readSize?: number | null;
  transferredSize?: number | null;
}

export interface VeeamTaskSession {
  id?: string;
  /** The object this task processed — a VM name, which is what is asked for. */
  name?: string;
  type?: string;
  state?: string;
  status?: string;
  /** `Full`, `Increment`, or `None` when the machine was never read. */
  algorithm?: string;
  /** Local time without an offset, unlike a session's. */
  creationTime?: string;
  endTime?: string;
  /** Per-object outcome: this is where "which machine failed, and why" lives. */
  result?: {
    result?: string;
    message?: string;
  };
  progress?: VeeamTaskProgress | null;
}

/**
 * Item of GET /api/v1/backups — the link from a restore point back to the job
 * that produced it. Restore points carry only `backupId`, so without this the
 * points cannot be attributed to anything.
 */
export interface VeeamBackup {
  id?: string;
  name?: string;
  jobId?: string;
  creationTime?: string;
  /** The repository its files are on. */
  repositoryId?: string;
  /** `VMware`, `CloudDirector`, … — what kind of machines it holds. */
  platformName?: string;
}

/**
 * Item of GET /api/v1/restorePoints — the actual recoverable copy.
 *
 * This is the only endpoint that answers "is this data protected". A job can
 * report Success and still have produced nothing new for months.
 */
export interface VeeamRestorePoint {
  id?: string;
  /** The protected machine, not the job: one point is created per VM per run. */
  name?: string;
  backupId?: string;
  /** Identifies the run. Every VM of one run shares it. */
  sessionId?: string;
  creationTime?: string;
  /**
   * `Full` or `Increment` (also `Rollback`, `Snapshot`, …): whether this point
   * began a backup chain or continues one. Absent on servers that predate it.
   */
  type?: string;
}

/**
 * Item of GET /api/v1/backups/{id}/backupFiles — one file on a repository and
 * the restore points it holds: a .vbk for a Full, a .vib for an increment.
 */
export interface VeeamBackupFile {
  id?: string;
  name?: string;
  restorePointIds?: string[];
  /** Bytes of the machines' data the file covers, before compression. */
  dataSize?: number;
  /** Bytes the file takes up on the repository. */
  backupSize?: number;
  /** What deduplication and compression left of the data, in percent: 71 is Veeam's "1.4x". */
  dedupRatio?: number;
  compressRatio?: number;
  creationTime?: string;
}

/**
 * Item of GET /api/v1/jobs — the job *configuration*, as opposed to its runtime
 * state. Only the schedule is read: a job set to run manually has no business
 * being reported for not having produced a restore point lately.
 */
export interface VeeamSchedule {
  runAutomatically?: boolean;
  daily?: {
    isEnabled?: boolean;
    dailyKind?: string;
    localTime?: string;
    days?: string[];
  };
  monthly?: {
    isEnabled?: boolean;
    localTime?: string;
    dayOfMonth?: number | null;
    dayOfWeek?: string;
    dayNumberInMonth?: string;
    months?: string[];
  };
  periodically?: {
    isEnabled?: boolean;
    /** `Hours`, `Minutes`; the model also names `Seconds` and `Days`. */
    periodicallyKind?: string;
    frequency?: number;
    /** The hours of each day a start is permitted in. */
    backupWindow?: VeeamBackupWindow;
    /** Minutes past the hour an hourly start is made at. */
    startTimeWithinAnHour?: number;
  };
  continuously?: { isEnabled?: boolean };
  afterThisJob?: { isEnabled?: boolean; jobName?: string | null };
  retry?: {
    isEnabled?: boolean;
    retryCount?: number;
    awaitMinutes?: number;
  };
}

/**
 * The days and hours a job may be started in: each day's 24 hours as
 * "0,0,…,1,1", 1 where a start is permitted.
 */
export interface VeeamBackupWindow {
  days?: Array<{ day?: string; hours?: string }>;
}

/** One protected object, as the job configuration names it. */
export interface VeeamJobObject {
  name?: string;
  /** Its id where it lives: a vSphere moref, `vm-1486`, or a vCloud urn. The same whatever name the vCenter is added under. */
  objectId?: string;
  /** The host it lives on, which is what an operator recognises it by. */
  hostName?: string;
  type?: string;
  platform?: string;
  /** Veeam's own formatting, locale and all: "3,9 TB". Never parsed. */
  size?: string;
}

/** Where a job writes, and what it may use to get there. */
export interface VeeamJobStorage {
  backupRepositoryId?: string;
  backupProxies?: {
    /** True when Veeam picks the proxy per run; then `proxyIds` is empty. */
    autoSelectEnabled?: boolean;
    proxyIds?: string[];
  };
  retentionPolicy?: {
    /** `Days` or `RestorePoints`. */
    type?: string;
    quantity?: number;
  };
  advancedSettings?: {
    backupModeType?: string;
    activeFulls?: VeeamFullBackups;
    /** Veeam's own spelling of "synthetic", kept so the field is found. */
    synthenticFulls?: VeeamFullBackups;
  };
}

export interface VeeamFullBackups {
  isEnabled?: boolean;
  weekly?: { isEnabled?: boolean; days?: string[] };
  /**
   * "Third wednesday" of the month, which is how OPS_Billing_Prod takes its
   * fulls; or, with `dayNumberInMonth: OnDay`, the date in `dayOfMonths`.
   */
  monthly?: {
    isEnabled?: boolean;
    dayOfWeek?: string;
    /** `First` … `Fourth`, `Last` or `OnDay`. */
    dayNumberInMonth?: string;
    dayOfMonths?: number;
    /** `January` …; every month when absent. */
    months?: string[];
  };
}

export interface VeeamJob {
  id?: string;
  name?: string;
  type?: string;
  description?: string;
  isDisabled?: boolean;
  /** `runAutomatically: false` when the job only ever runs by hand. */
  schedule?: VeeamSchedule;
  /**
   * In the collection too, not only on a job read by id: veeam01main gave it
   * for 108 of its 111 jobs. Absent on the job types that have no storage.
   */
  storage?: VeeamJobStorage;
  /**
   * A replica's settings, on a job read by id: the repository its metadata is
   * written to is the only one a replica job names.
   */
  jobSettings?: { metadataRepositoryId?: string };
  virtualMachines?: {
    includes?: VeeamJobObject[];
    excludes?: { vms?: VeeamJobObject[] };
  };
}

/**
 * Item of the backup infrastructure collections — repositories and proxies.
 *
 * Jobs point at these by id and nothing else, so without this a card can only
 * say that the job writes to `60df9772-a2d9-…`.
 */
export interface VeeamNamedResource {
  id?: string;
  name?: string;
  type?: string;
}

/** Item of GET /api/v1/backupInfrastructure/proxies: a proxy and how it is set to work. */
export interface VeeamProxy extends VeeamNamedResource {
  description?: string;
  server?: {
    hostId?: string;
    /** `auto`, `directAccess`, `virtualAppliance` (Hot-Add) or `network` (NBD). */
    transportMode?: string;
    failoverToNetwork?: boolean;
    /** How many disks it processes at once. */
    maxTaskCount?: number;
  };
}

/** Item of .../repositories/states — capacity figures live here, not in the config. */
export interface VeeamRepositoryState {
  id?: string;
  name?: string;
  /** `Smb`, `Nfs`, `WinLocal`, … */
  type?: string;
  hostName?: string;
  path?: string;
  capacityGB?: number;
  freeGB?: number;
  usedSpaceGB?: number;
  isOnline?: boolean;
}
