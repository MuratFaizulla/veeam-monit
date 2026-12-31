import { Restore, RestoreDetails } from './restores';
import { Status } from './report-envelope';
import { plural } from '../telegram/time';

/**
 * The Restore report: what somebody brought back out of the backups over the
 * last month, on one server or on every one, and how each ended.
 *
 * A failed restore is judged by what came after it: one tried again and
 * brought back is history, one never brought back is somebody still without
 * their machine.
 */

/** How many days the report covers. */
export const RESTORE_DAYS = 30;

/** One server's restores as they were read, newest first. */
export interface ServerRestores {
  name: string;
  restores: Array<{ restore: Restore; details: RestoreDetails }>;
  /** Why they could not be read, when they could not; then there are none. */
  error?: string;
  /** Restores whose log was not read: Veeam did not give it, or there were too many. */
  unlogged: number;
}

/** How a restore stands. */
export type Outcome = 'running' | 'success' | 'warning' | 'failed' | 'canceled' | 'unknown';

export interface RestoreRow {
  server: string;
  name: string;
  /** The kind in words, Russian where there is a word. */
  kind: string;
  outcome: Outcome;
  percent?: number;
  startedAt?: number;
  /** How long it took, or has been going, ms. */
  took?: number;
  details: RestoreDetails;
  /** A failed one: the same machine was restored on the same server later. */
  broughtBack?: boolean;
}

export interface RestoresReport {
  at: number;
  /** The server's name, or «Все серверы». */
  title: string;
  rows: RestoreRow[];
  servers: Array<{ name: string; count: number; failed: number; error?: string }>;
  kinds: Array<{ kind: string; count: number; failed: number }>;
  unlogged: number;
  verdict: { status: Status; text: string };
}

const outcomeOf = (restore: Restore): Outcome => {
  if (restore.endedAt === undefined) return 'running';
  if (restore.canceled) return 'canceled';
  return restore.result === 'success' || restore.result === 'warning' || restore.result === 'failed' ? restore.result : 'unknown';
};

export const restoresReportOf = (servers: ServerRestores[], at: number, title: string): RestoresReport => {
  const rows = servers
    .flatMap(({ name: server, restores }) =>
      restores.map(({ restore, details }): RestoreRow => ({
        server,
        name: restore.name,
        kind: restore.kindWord,
        outcome: outcomeOf(restore),
        percent: restore.percent,
        startedAt: restore.startedAt,
        took: restore.startedAt === undefined ? undefined : Math.max(0, (restore.endedAt ?? at) - restore.startedAt),
        details,
      })),
    )
    .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  for (const row of rows) {
    if (row.outcome !== 'failed') continue;
    row.broughtBack = rows.some(
      (later) =>
        later.server === row.server && later.name === row.name &&
        (later.outcome === 'success' || later.outcome === 'warning') &&
        (later.startedAt ?? 0) > (row.startedAt ?? 0),
    );
  }
  const failedOf = (some: RestoreRow[]) => some.filter((row) => row.outcome === 'failed').length;
  const kinds = [...new Set(rows.map((row) => row.kind))]
    .map((kind) => rows.filter((row) => row.kind === kind))
    .map((some) => ({ kind: some[0].kind, count: some.length, failed: failedOf(some) }))
    .sort((a, b) => b.count - a.count);
  return {
    at,
    title,
    rows,
    servers: servers.map(({ name, error }) => {
      const some = rows.filter((row) => row.server === name);
      return { name, count: some.length, failed: failedOf(some), ...(error ? { error } : {}) };
    }),
    kinds,
    unlogged: servers.reduce((sum, server) => sum + server.unlogged, 0),
    verdict: verdictOf(rows, servers.filter((server) => server.error).length, servers.length),
  };
};

const verdictOf = (rows: RestoreRow[], unread: number, servers: number): RestoresReport['verdict'] => {
  if (unread && unread === servers) return { status: 'unknown', text: 'Veeam не ответил, восстановления не прочитаны.' };
  const left = rows.filter((row) => row.outcome === 'failed' && !row.broughtBack).length;
  if (left) {
    return {
      status: 'warn',
      text: `${left} ${plural(left, 'восстановление закончилось', 'восстановления закончились', 'восстановлений закончились')} ошибкой, и удачной попытки после ${plural(left, 'него', 'них', 'них')} нет.`,
    };
  }
  if (unread) return { status: 'unknown', text: 'На прочитанных серверах ошибок без удачной повторной попытки нет, но прочитаны не все.' };
  if (!rows.length) return { status: 'ok', text: `За ${RESTORE_DAYS} дней никто ничего не восстанавливал.` };
  return {
    status: 'ok',
    text: rows.some((row) => row.outcome === 'failed')
      ? 'Все, что закончились ошибкой, потом восстановили удачно.'
      : 'Ни одно восстановление не закончилось ошибкой.',
  };
};
