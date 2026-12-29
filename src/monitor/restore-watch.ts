import { Restore, RestoreDetails, restoreDetailsOf, restoresOf } from '../estate/restores';
import { Clock, dayOfEn, durationEn } from '../telegram/time';
import { NotificationEvent } from '../telegram/types';
import { VeeamLogRecord, VeeamSession } from '../veeam/types';
import { Sending } from './server-sending';

const HOUR = 3_600_000;

/**
 * How far back the sessions are read: a day, or back to the oldest restore
 * still going, whichever is earlier. An Instant Recovery is "going" for as
 * long as the machine runs from the backup, which can be days, and its end is
 * the one worth hearing about.
 */
const WINDOW_MS = 24 * HOUR;

/** What the watch reads of one server: the sessions begun since, and one session's log. */
export interface RestoreReads {
  sessionsCreatedAfter(since: Date): Promise<VeeamSession[]>;
  sessionLog(sessionId: string): Promise<VeeamLogRecord[]>;
}

/**
 * Restore alerts: one when somebody starts a restore on a server, and one when
 * it ends, with what its log says — from which repository, onto which host and
 * datastore, under which name, how much and how fast, and why it failed.
 *
 * A restore was never in any alert: it belongs to no job, so neither the job
 * list nor a job's sessions show it, and the first anybody heard of a restore
 * that failed was the person who started it asking why.
 *
 * What was said is remembered here, by session, and not in the state file: on
 * the first reading after a start every restore there is is taken as said
 * already, so a restart does not announce a day of them again. One that ends
 * after that is still announced; one that began and ended while the bot was
 * down is not, and is in Veeam's history.
 *
 * A delivery that reached nobody is not remembered, and is tried next cycle.
 *
 * One per server, built by the monitor beside it.
 */
export class RestoreWatch {
  /** By session id: whether its start, or its end too, was said, and when it began. */
  private readonly said = new Map<string, { ended: boolean; startedAt: number }>();
  private seeded = false;

  constructor(
    private readonly reads: RestoreReads,
    private readonly sending: Sending,
    private readonly settings: { timezone: string; now: () => number },
  ) {}

  /** Says what began or ended since the last look. */
  async check(): Promise<void> {
    const now = this.settings.now();
    const going = [...this.said.values()].filter((entry) => !entry.ended).map((entry) => entry.startedAt);
    const since = Math.min(now - WINDOW_MS, ...going) - 60_000;
    const restores = restoresOf(await this.reads.sessionsCreatedAfter(new Date(since)));

    if (!this.seeded) {
      for (const restore of restores) this.remember(restore, restore.endedAt !== undefined, now);
      this.seeded = true;
      return;
    }
    // Oldest first, so a start is said before its end and the chat reads in order.
    for (const restore of [...restores].reverse()) {
      const before = this.said.get(restore.id);
      const ended = restore.endedAt !== undefined;
      if (before?.ended || (before && !ended)) continue;
      const log = await this.logOf(restore.id);
      const report = await this.sending.send(ended ? this.endOf(restore, log, now) : this.startOf(restore, log, now));
      if (report.outcome !== 'failed') this.remember(restore, ended, now);
    }
    // A restore Veeam has forgotten, or one older than anything still read, is not asked about again.
    const kept = new Set(restores.map((restore) => restore.id));
    for (const [id, entry] of this.said) {
      if (!kept.has(id) && entry.ended) this.said.delete(id);
    }
  }

  private remember(restore: Restore, ended: boolean, now: number): void {
    this.said.set(restore.id, { ended, startedAt: restore.startedAt ?? now });
  }

  /** Best effort: an alert without the details still says that a restore began or ended. */
  private async logOf(sessionId: string): Promise<RestoreDetails> {
    try {
      return restoreDetailsOf(await this.reads.sessionLog(sessionId));
    } catch {
      return { errors: [] };
    }
  }

  private startOf(restore: Restore, details: RestoreDetails, now: number): NotificationEvent {
    const clock = this.clockAt(now);
    return {
      kind: 'restore',
      severity: 'info',
      subject: restore.name,
      title: `Restore started: ${restore.name}`,
      fields: [
        ['Kind', restore.kind],
        ['Started', restore.startedAt !== undefined ? dayOfEn(new Date(restore.startedAt).toISOString(), clock) : undefined],
        ...placeOf(details),
      ],
      dedupeKey: `restore:${restore.id}:started`,
      cooldownMs: WINDOW_MS,
    };
  }

  private endOf(restore: Restore, details: RestoreDetails, now: number): NotificationEvent {
    const clock = this.clockAt(now);
    const { result, canceled, startedAt, endedAt } = restore;
    const failed = !canceled && result === 'failed';
    const outcome = canceled ? 'canceled' : failed ? 'failed' : result === 'warning' ? 'finished with warnings' : 'finished';
    const took = startedAt !== undefined && endedAt !== undefined ? durationEn(endedAt - startedAt) : undefined;
    return {
      kind: 'restore',
      // A failed restore is somebody waiting on a machine that is not back.
      severity: failed ? 'critical' : result === 'warning' ? 'warning' : 'info',
      subject: restore.name,
      title: `Restore ${outcome}: ${restore.name}`,
      fields: [
        ['Kind', restore.kind],
        ['Started', startedAt !== undefined ? dayOfEn(new Date(startedAt).toISOString(), clock) : undefined],
        ['Took', took],
        ...placeOf(details),
        ['Size', details.size],
        ['Speed', details.speed],
      ],
      body: details.errors.length ? details.errors.join('\n') : undefined,
      dedupeKey: `restore:${restore.id}:ended`,
      cooldownMs: WINDOW_MS,
    };
  }

  private clockAt(now: number): Clock {
    return { now: new Date(now), timezone: this.settings.timezone };
  }
}

/** Where it came from and where it went. */
const placeOf = (details: RestoreDetails): Array<[string, string | undefined]> => [
  ['From', details.from],
  ['Restored as', details.restoredAs],
  ['Host', details.host],
  ['Datastore', details.datastore],
];
