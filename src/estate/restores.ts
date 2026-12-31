import { instantOf } from '../veeam/estate';
import { VeeamLogRecord, VeeamSession } from '../veeam/types';

/**
 * Restores: what somebody brought back out of a backup or a replica, by hand.
 *
 * Nothing a job does is one, so none of them was ever in a job's alert: a
 * whole machine restored, an Instant Recovery mounted for a day, a file pulled
 * out of last night's point, a replica failed over. Each is a session of its
 * own, which no job owns, and the type says which kind it is.
 */

/** Veeam's session types that are a restore, and what each is called in an alert. */
export const RESTORE_KINDS: ReadonlyMap<string, string> = new Map([
  ['RestoreVm', 'Entire VM restore'],
  ['InstantRecovery', 'Instant Recovery'],
  ['FirstClassDiskInstantRestore', 'Instant disk recovery'],
  ['QuickMigration', 'Quick Migration'],
  ['FirstClassDiskQuickMigration', 'Quick Migration of a disk'],
  ['FileLevelRestore', 'File-level restore'],
  ['LinuxFileLevelRestore', 'File-level restore (Linux)'],
  ['PublishBackupContentViaMount', 'Backup published via mount'],
  ['NasRestore', 'File share restore'],
  ['CloudDirectorVmRestore', 'Cloud Director VM restore'],
  ['CloudDirectorVAppRestore', 'Cloud Director vApp restore'],
  ['EntraIdRestore', 'Entra ID restore'],
  ['Failover', 'Replica failover'],
  ['PlannedFailover', 'Planned failover'],
  ['PermanentFailover', 'Permanent failover'],
  ['UndoFailover', 'Undo failover'],
  ['Failback', 'Failback'],
  ['CommitFailback', 'Commit failback'],
  ['UndoFailback', 'Undo failback'],
  ['SwitchReplicaToProduction', 'Replica switched to production'],
]);

/** The same kinds in the words of the live topics, which are in Russian. */
const KIND_WORDS: Readonly<Record<string, string>> = {
  RestoreVm: 'восстановление ВМ',
  InstantRecovery: 'Instant Recovery',
  FirstClassDiskInstantRestore: 'Instant Recovery диска',
  QuickMigration: 'Quick Migration',
  FirstClassDiskQuickMigration: 'Quick Migration диска',
  FileLevelRestore: 'восстановление файлов',
  LinuxFileLevelRestore: 'восстановление файлов (Linux)',
  PublishBackupContentViaMount: 'бэкап подключён как диск',
  NasRestore: 'восстановление файловой шары',
  CloudDirectorVmRestore: 'восстановление ВМ в Cloud Director',
  CloudDirectorVAppRestore: 'восстановление vApp в Cloud Director',
  EntraIdRestore: 'восстановление Entra ID',
};

/** One restore as the bot tells of it. */
export interface Restore {
  id: string;
  /** What Veeam calls it: the machine, or `FLR_[machine]` for a file-level restore. */
  name: string;
  /** The kind, in words: "Entire VM restore". */
  kind: string;
  /** The kind as the live topics say it, in Russian where there is a word. */
  kindWord: string;
  /** 0-100 while it runs, when Veeam says. */
  percent?: number;
  /** Epoch ms. */
  startedAt?: number;
  /** Epoch ms, once it has ended. */
  endedAt?: number;
  /** Lower-cased: `success`, `warning`, `failed`; absent while it runs. */
  result?: string;
  /** Somebody stopped it, rather than Veeam failing it. */
  canceled: boolean;
}

/**
 * The restores among `sessions`. A session of a kind the bot does not know is
 * not one: a new Veeam may add types, and a backup job is not to be announced
 * as a restore because its type was spelled in a way nobody expected.
 */
export const restoresOf = (sessions: VeeamSession[]): Restore[] =>
  sessions.flatMap((session) => {
    const kind = RESTORE_KINDS.get(session.sessionType ?? '');
    if (!kind || !session.id) return [];
    const ended = session.endTime ? instantOf(session.endTime, 'UTC') : undefined;
    const result = ended === undefined ? undefined : (session.result?.result ?? '').toLowerCase() || undefined;
    return [
      {
        id: session.id,
        name: unwrapped(session.name ?? '') || session.id,
        kind,
        kindWord: KIND_WORDS[session.sessionType ?? ''] ?? kind,
        percent: session.progressPercent ?? undefined,
        startedAt: instantOf(session.creationTime, 'UTC'),
        endedAt: ended,
        result,
        canceled: session.result?.isCanceled === true,
      },
    ];
  });

/** `FLR_[machine]` is the machine. */
const unwrapped = (name: string): string => /^FLR_\[(.+)\]$/.exec(name)?.[1] ?? name;

/** What a restore's log says of where it came from and where it went. */
export interface RestoreDetails {
  /** The repository it was read from. */
  from?: string;
  /** The host it was put on, and where. */
  host?: string;
  datastore?: string;
  /** The name the machine was given, when it is not its own. */
  restoredAs?: string;
  /** "320 GB", as Veeam wrote it. */
  size?: string;
  /** The last disk's rate and transport, "241 MB/s [hotadd]". */
  speed?: string;
  /** Why it went wrong, in Veeam's words: its failed records. */
  errors: string[];
}

/**
 * Reads what a restore wrote down. Every line is best effort: the words are
 * Veeam's and differ by kind and by build, and a log that says none of them
 * still leaves the alert saying what kind of restore ended, and how.
 */
export const restoreDetailsOf = (log: VeeamLogRecord[]): RestoreDetails => {
  const details: RestoreDetails = { errors: [] };
  for (const { title = '', status = '' } of log) {
    let match: RegExpExecArray | null;
    if ((match = /^Restoring from (.+)$/.exec(title))) details.from ??= match[1].trim();
    else if ((match = /^Registering restored VM on host: ([^,]+),.*storage: (.+)$/.exec(title))) {
      details.host = match[1].trim();
      details.datastore = match[2].trim();
    } else if ((match = /^Connecting to host (\S+)$/.exec(title))) details.host ??= match[1];
    else if ((match = /^Restoring \[([^\]]+)\] ([^/]+)\/[^/]+\.vmx$/.exec(title))) {
      details.datastore ??= match[1];
      details.restoredAs = match[2];
    } else if ((match = /^Starting (.+) recovery$/.exec(title))) details.restoredAs ??= match[1];
    else if ((match = /^\d+ files? to restore \((.+)\)$/.exec(title))) details.size = match[1];
    else if ((match = /restored at (\S+ \S+\/s)\s*(\[[^\]]+\])?/.exec(title))) {
      details.speed = [match[1], match[2]].filter(Boolean).join(' ');
    }
    if (status.toLowerCase() === 'failed') details.errors.push(title.split('\n')[0].trim());
  }
  return details;
};
