import { escapeHtml } from '../telegram/format';
import { facts, fold, grid, paragraph, richDocument, RichMessage, richMessage, section, Tone } from '../telegram/rich';
import { dayOf, duration, Clock, everyLabel, momentOf, plural, stampOf } from '../telegram/time';
import { chainWords, jobTypeWord, rateWords, resultWord, sizeWords } from '../telegram/words';
import { Job } from '../veeam/estate';
import { VeeamJob, VeeamJobStorage } from '../veeam/types';
import { RetainedHistory, retentionFrom } from './evidence';
import { describeFulls, fullSchedulesOf } from './full-schedule';
import { FailedObject, JobSession } from './job-reads';
import { iconOf, isBadResult } from './job-state';
import { retentionWords } from './point-facts';
import { runsOf } from './runs';
import { RunSpeed, Stage } from './run-speed';
import { describeRetry, describeSchedule } from './schedule-planner';

/**
 * One job, answered for.
 *
 * Every live slot is an aggregate: how many are running, how fast, where space
 * is short, which jobs are behind. None of them can be asked about a single
 * job, and that is the question an operator actually arrives with — usually
 * carrying a name somebody read out over the phone, half-remembered and in the
 * wrong case.
 *
 * So the module does two things the chat cannot do for itself: turn an
 * approximate name into a job, and turn a job into everything already known
 * about it. The two are separate because only the first can be wrong in a way
 * the asker must be told about.
 */

/**
 * How the job is set up, each line already written out.
 *
 * Strings rather than the raw configuration: deciding that `dailyKind:
 * SelectedDays` with three days means "пн, ср, пт в 03:12" is a reading of
 * Veeam's schedule model, and that belongs with the module that models
 * schedules, not with the one that lays out a message.
 */
export interface JobSettings {
  schedule?: string;
  retry?: string;
  repository?: string;
  proxies?: string;
  retention?: string;
  mode?: string;
}

/** A machine the job protects. */
export interface ProtectedObject {
  name: string;
  hostName?: string;
  /** Veeam's own formatting, shown as given. */
  size?: string;
}

/** Everything worth saying about one job, gathered from every source. */
export interface JobCard {
  name: string;
  type?: string;
  status?: string;
  disabled: boolean;
  /** Lower-cased last result, `none` where Veeam reports none. */
  lastResult: string;
  lastRun?: string;
  nextRun?: string;
  objects?: number;
  /** Newest sessions first. Empty when the sessions could not be read. */
  sessions: JobSession[];
  /**
   * The read of `sessions` stopped at its limit, so Veeam holds older ones and
   * the oldest Run among these may be missing attempts.
   */
  sessionsCut: boolean;
  /**
   * How far apart two sessions may be and still be one run, from the job's own
   * retry policy (see runs.ts). The run list folds its sessions by it.
   */
  retryWindowMs: number;
  /** Absent when the job configuration could not be read. */
  settings?: JobSettings;
  /** The machines this job protects, as its configuration lists them. */
  machines: ProtectedObject[];
  /** Machines deliberately left out of the job; counted, not listed. */
  excluded: number;
  /**
   * Which objects of the newest bad run failed, and why. Empty when the last
   * run was fine, or when the run never got as far as starting an object —
   * both of which are answers in themselves.
   */
  failedObjects: FailedObject[];
  /** Consecutive failed runs; absent when the estate scan has not run. */
  failures?: number;
  /** How far back this job can be restored. Absent with no scan, or no points. */
  depth?: RetainedHistory;
  /** Its own rhythm in days, learned from its points; null when unknowable. */
  cadenceDays?: number | null;
  /** Why there is nothing to say about restore points, when there is not. */
  pointsUnavailable?: string;
  /** A replica or the like, whose points Veeam keeps outside the list the scan reads. */
  pointsElsewhere?: boolean;
  /** How fast the newest finished run went and what held it back; absent when Veeam did not say. */
  speed?: RunSpeed;
}

/* ------------------------------------------------------------------ *
 * Finding the job
 * ------------------------------------------------------------------ */

export type JobMatch =
  | { found: 'one'; job: Job }
  // The jobs themselves, not their names: whatever offers the choice needs to
  // be able to address what was chosen, and a name is not an address.
  | { found: 'many'; jobs: Job[] }
  | { found: 'none' };

/**
 * The job somebody meant, from what they typed.
 *
 * Three passes, narrowest first: the whole name, then the name containing what
 * was typed, then every word of it appearing somewhere in the name. The last
 * one is what makes `kingston db` find `OPS_Veeam_DB_Kingston`, where the words are
 * in the other order and separated by underscores nobody types. A job Veeam
 * gave no name is found by its id, which is what it is called everywhere else.
 *
 * Several hits are never resolved by guessing. An operator who asked about the
 * wrong job and was answered confidently is worse off than one who was shown
 * the list.
 */
export const matchJob = (jobs: Job[], query: string): JobMatch => {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return { found: 'none' };

  const exact = jobs.filter((job) => job.name.toLowerCase() === wanted);
  if (exact.length === 1) return { found: 'one', job: exact[0] };

  const words = wanted.split(/\s+/);
  const contained = jobs.filter((job) => job.name.toLowerCase().includes(wanted));
  const scattered = jobs.filter((job) => {
    const name = job.name.toLowerCase();
    return words.every((word) => name.includes(word));
  });

  const hits = contained.length > 0 ? contained : scattered;
  if (hits.length === 0) return { found: 'none' };
  if (hits.length === 1) return { found: 'one', job: hits[0] };
  return { found: 'many', jobs: [...hits].sort((a, b) => a.name.localeCompare(b.name)) };
};

/** What to say when the name fits several jobs. */
export const renderChoices = (jobs: Job[], query: string): string => {
  const shown = jobs.slice(0, 20);
  const lines = [
    `🔎 <b>Под «${escapeHtml(query)}» подходит ${jobs.length} ${plural(jobs.length, 'задание', 'задания', 'заданий')}:</b>`,
    '',
    ...shown.map((job) => `${iconOf(job.result)} <code>${escapeHtml(job.name)}</code>`),
  ];
  if (shown.length < jobs.length) lines.push(`<i>…и ещё ${jobs.length - shown.length}</i>`);
  lines.push('', 'Выберите кнопкой ниже или уточните запрос.');
  return lines.join('\n');
};

/* ------------------------------------------------------------------ *
 * Reading the configuration
 * ------------------------------------------------------------------ */

/**
 * Names for the ids a job points at. Structural on purpose: the card needs two
 * lookups, not a dependency on whatever caches them.
 */
export interface ResourceNames {
  repositories: ReadonlyMap<string, string>;
  proxies: ReadonlyMap<string, string>;
}

/** An id nobody could name is still shown — it is what Veeam's UI shows too. */
const named = (names: ReadonlyMap<string, string>, id: string | undefined): string | undefined =>
  id === undefined ? undefined : names.get(id) ?? id;

const retentionOf = (storage: VeeamJobStorage | undefined): string | undefined => {
  const retention = retentionFrom(storage);
  return retention && retentionWords(retention);
};

const modeOf = (storage: VeeamJobStorage | undefined): string | undefined => {
  const advanced = storage?.advancedSettings;
  if (!advanced) return undefined;
  const parts = [advanced.backupModeType].filter((part): part is string => Boolean(part));
  // Said the way 🗂 says it. Monthly fulls were not read here at all, and
  // OPS_Billing_Prod's card said nothing about fulls while it took one every
  // third Wednesday.
  const fulls = fullSchedulesOf(storage);
  if (fulls && fulls.length > 0) parts.push(describeFulls(fulls));
  return parts.length > 0 ? parts.join(', ') : undefined;
};

const proxiesOf = (
  storage: VeeamJobStorage | undefined,
  names: ReadonlyMap<string, string>,
): string | undefined => {
  const proxies = storage?.backupProxies;
  if (!proxies) return undefined;
  // Auto-selection is the answer to "which proxy" for most jobs here, and it
  // is a different answer from "none configured" — which is what an empty
  // proxyIds looks like if the flag is not read.
  if (proxies.autoSelectEnabled) return 'автоматически';
  const chosen = (proxies.proxyIds ?? []).map((id) => named(names, id)).filter(Boolean);
  return chosen.length > 0 ? chosen.join(', ') : undefined;
};

export const settingsOf = (
  configured: VeeamJob | undefined,
  names: ResourceNames,
): JobSettings | undefined => {
  if (!configured) return undefined;
  const storage = configured.storage;
  return {
    schedule: describeSchedule(configured.schedule),
    retry: describeRetry(configured.schedule),
    repository: named(names.repositories, storage?.backupRepositoryId),
    proxies: proxiesOf(storage, names.proxies),
    retention: retentionOf(storage),
    mode: modeOf(storage),
  };
};

/** The machines a job protects, and how many it deliberately leaves out. */
export const machinesOf = (
  configured: VeeamJob | undefined,
): { machines: ProtectedObject[]; excluded: number } => {
  const vms = configured?.virtualMachines;
  return {
    machines: (vms?.includes ?? []).map((object) => ({
      name: object.name ?? object.hostName ?? 'без имени',
      hostName: object.hostName,
      size: object.size,
    })),
    excluded: (vms?.excludes?.vms ?? []).length,
  };
};

/* ------------------------------------------------------------------ *
 * Saying what is known
 * ------------------------------------------------------------------ */

/** "32 мин", or nothing when it has not ended. */
const spanOf = ({ startedAt, endedAt }: { startedAt?: string; endedAt?: string }): string | undefined => {
  if (!startedAt || !endedAt) return undefined;
  const from = Date.parse(startedAt);
  const to = Date.parse(endedAt);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return undefined;
  return duration(to - from);
};

/** "2 д 11 ч назад", or nothing when the instant is unreadable. */
const agoOf = (iso: string | undefined, now: Date): string | undefined => {
  if (!iso) return undefined;
  const at = Date.parse(iso);
  if (!Number.isFinite(at) || at > now.getTime()) return undefined;
  return `${duration(now.getTime() - at)} назад`;
};

const stampOfIso = (iso: string | undefined, clock: Clock): string | undefined => {
  if (!iso) return undefined;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return undefined;
  return stampOf(at, clock);
};

/** "16.09, 00:15:24 (15 ч 24 мин назад)" — the date and how long ago, together. */
const whenOf = (iso: string | undefined, clock: Clock): string | undefined => {
  const moment = stampOfIso(iso, clock);
  if (!moment) return undefined;
  const ago = agoOf(iso, clock.now);
  return ago ? `${moment} (${ago})` : moment;
};

/** "примерно раз в сутки", "примерно раз в 5 дней". Null cadence says nothing. */
const cadenceLabel = (days: number | null | undefined): string | undefined =>
  days && Number.isFinite(days) ? `примерно ${everyLabel(days)}` : undefined;

const label = (name: string, value: string | undefined): string | undefined =>
  value === undefined ? undefined : `<b>${name}:</b> ${value}`;

/**
 * Caps, so the card is bounded before Telegram's limit is.
 *
 * Truncating the whole message would cut whatever happens to be last, which is
 * not the same as leaving out the least useful part. A sixteen-machine job
 * listing eight of them and saying so is more useful than one that lists
 * fifteen and loses its run history.
 */
const MACHINES_SHOWN = 8;
const FAILURES_SHOWN = 5;
const RUNS_SHOWN = 5;
/** Veeam error text runs to paragraphs; the first sentence carries it. */
const MESSAGE_SHOWN = 180;
/** The headline reason gets more room, being the one line most people read. */
const REASON_SHOWN = 300;

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** Veeam writes multi-line errors; a chat line wants one line. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

const more = (total: number, shown: number): string[] =>
  total > shown ? [`<i>…и ещё ${total - shown}</i>`] : [];

export const renderJobCard = (card: JobCard, clock: Clock): string => {
  const lines: string[] = [];
  const subtitle = [
    jobTypeWord(card.type),
    card.objects === undefined
      ? undefined
      : `${card.objects} ${plural(card.objects, 'объект', 'объекта', 'объектов')}`,
    card.disabled ? '⚠️ выключено в Veeam' : undefined,
  ].filter((part): part is string => Boolean(part));

  lines.push(`📦 <b>${escapeHtml(card.name)}</b>`);
  if (subtitle.length > 0) lines.push(`<i>${escapeHtml(subtitle.join(' · '))}</i>`);
  lines.push('');

  const newest = card.sessions[0];
  const inFlight = newest && !newest.endedAt;
  if (inFlight) {
    const started = agoOf(newest.startedAt, clock.now);
    lines.push(
      `▶️ <b>Выполняется сейчас</b>${newest.percent === undefined ? '' : ` — ${newest.percent}%`}`,
    );
    if (started) lines.push(`<b>Начато:</b> ${started}`);
    lines.push('');
  }

  lines.push(
    ...[
      // A running job has no result yet — Veeam says NONE — and the ▶️ line
      // above has already said why.
      inFlight && card.lastResult === 'none'
        ? undefined
        : `${iconOf(card.lastResult)} <b>Последний результат:</b> ${escapeHtml(resultWord(card.lastResult) ?? 'нет данных')}`,
      label('Запуск', whenOf(card.lastRun, clock)),
      label('Длительность', newest && !inFlight ? spanOf(newest) : undefined),
      label(
        'Причина',
        // Only where the run went wrong — on a success Veeam puts its own "job
        // finished" boilerplate in the same field — and only where the
        // per-object block below is not about to say the same thing at length.
        (card.lastResult === 'failed' || card.lastResult === 'warning') &&
          card.failedObjects.length === 0 &&
          newest?.message
          ? escapeHtml(clip(oneLine(newest.message), REASON_SHOWN))
          : undefined,
      ),
      label(
        'Неудачных подряд',
        card.failures && card.failures > 1 ? String(card.failures) : undefined,
      ),
      label('Следующий запуск', card.nextRun ? dayOf(card.nextRun, clock) : undefined),
    ].filter((line): line is string => Boolean(line)),
  );

  // Directly under the failure it explains, because "which machine" is the
  // next question every single time, and the session message names the job.
  if (card.failedObjects.length > 0) {
    lines.push('', '<b>❗ Что именно не прошло</b>');
    for (const object of card.failedObjects.slice(0, FAILURES_SHOWN)) {
      const why = object.message
        ? ` — ${escapeHtml(clip(oneLine(object.message), MESSAGE_SHOWN))}`
        : '';
      lines.push(`${iconOf(object.result ?? '')} ${escapeHtml(object.name)}${why}`);
    }
    lines.push(...more(card.failedObjects.length, FAILURES_SHOWN));
  }

  if (card.speed) lines.push('', ...speedLines(card.speed, clock));

  if (card.settings) {
    const settings = [
      label('Расписание', card.settings.schedule),
      label('Повтор при ошибке', card.settings.retry),
      label('Репозиторий', card.settings.repository),
      label('Прокси', card.settings.proxies),
      label('Хранение', card.settings.retention),
      label('Режим', card.settings.mode),
    ].filter((line): line is string => Boolean(line));
    if (settings.length > 0) lines.push('', '<b>⚙️ Настройки</b>', ...settings);
  }

  if (card.machines.length > 0) {
    lines.push('', `<b>💻 Машины (${card.machines.length})</b>`);
    for (const machine of card.machines.slice(0, MACHINES_SHOWN)) {
      const detail = [machine.size, machine.hostName].filter(Boolean).join(' · ');
      lines.push(`${escapeHtml(machine.name)}${detail ? ` — ${escapeHtml(detail)}` : ''}`);
    }
    lines.push(...more(card.machines.length, MACHINES_SHOWN));
    if (card.excluded > 0) lines.push(`<i>исключено из задания: ${card.excluded}</i>`);
  }

  lines.push('', '<b>🗂 Точки восстановления</b>');
  if (card.depth) {
    const { runs, points, machines, newest: freshest, oldest, chain } = card.depth;
    lines.push(
      `Запусков в хранении: <b>${runs}</b> · точек: ${points} · машин: ${machines}`,
      `Новейшая: ${momentOf(freshest, clock)}`,
      `Старейшая: ${momentOf(oldest, clock)}`,
    );
    if (chain) lines.push(`Цепочка: ${chainWords(runs, chain, clock)}`);
    const cadence = cadenceLabel(card.cadenceDays);
    if (cadence) lines.push(`Периодичность: ${cadence}`);
  } else if (card.pointsElsewhere && !card.pointsUnavailable) {
    // Said instead of "no points at all", which is what a replica read as
    // while it was replicating every night.
    lines.push('Точки заданий этого типа Veeam хранит отдельно; защищённость видна по успешным запускам.');
    const cadence = cadenceLabel(card.cadenceDays);
    if (cadence) lines.push(`Периодичность: ${cadence}`);
  } else {
    lines.push(card.pointsUnavailable ?? 'У задания нет ни одной точки восстановления.');
  }

  // Runs, not sessions: four twenty-second retries and the attempt that worked
  // are one night, and listed a line each they read as a disaster.
  const runs = runsOf(card.sessions.filter((session) => session.endedAt), card.retryWindowMs);
  // A Run the read cut short would be listed with fewer attempts than it had,
  // so it is left out — unless it is the only one there is.
  const finished = card.sessionsCut && runs.length > 1 ? runs.slice(0, -1) : runs;
  if (finished.length > 0) {
    lines.push('', '<b>Последние запуски</b>');
    for (const run of finished.slice(0, RUNS_SHOWN)) {
      const first = run.attempts[run.attempts.length - 1];
      const last = run.attempts[0];
      const when = stampOfIso(first.startedAt, clock) ?? '—';
      const span = spanOf({ startedAt: first.startedAt, endedAt: last.endedAt });
      const tries = run.attempts.length > 1 ? ` · попыток: ${run.attempts.length}` : '';
      // The reason only on the runs that went wrong, and from the attempt that
      // finished the run: on a success Veeam puts its own boilerplate in the
      // same field and it says nothing.
      const why =
        isBadResult(run.result) && last.message
          ? `\n   <i>${escapeHtml(clip(oneLine(last.message), MESSAGE_SHOWN))}</i>`
          : '';
      lines.push(`${iconOf(run.result)} ${when}${span ? ` · ${span}` : ''}${tries}${why}`);
    }
  }

  return lines.join('\n');
};

/** Rows the rich card lists before counting the rest: it holds more than a plain message. */
const RICH_FAILURES_SHOWN = 20;
const RICH_RUNS_SHOWN = 10;
const RICH_MACHINES_SHOWN = 100;

/** "Ошибка", "Успешно" — the result as the card's first word says it. */
const resultTitle = (result: string): string => {
  const word = resultWord(result) ?? 'нет данных';
  return word.charAt(0).toUpperCase() + word.slice(1);
};

/**
 * The Job card as a rich message, in the reports' look: the job and its
 * result, what it is, the verdict set off — running now, or why the last run
 * went wrong — then «Коротко», what did not go through, how fast the last run
 * went, the last runs, the restore points, and folded away the settings and
 * the machines. It says what `renderJobCard` says, laid out, and its
 * opening is drawn as the reports' first page.
 */
export const renderRichJobCard = (card: JobCard, clock: Clock): RichMessage => {
  const newest = card.sessions[0];
  const inFlight = Boolean(newest && !newest.endedAt);
  const icon = inFlight ? '▶️' : iconOf(card.lastResult);
  const bad = card.lastResult === 'failed' || card.lastResult === 'warning';

  const meta = [
    escapeHtml(jobTypeWord(card.type) ?? ''),
    card.objects === undefined ? undefined : `${card.objects} ${plural(card.objects, 'объект', 'объекта', 'объектов')}`,
    card.disabled ? '⚠️ выключено в Veeam' : undefined,
  ];

  const running = inFlight
    ? `▶️ <b>Выполняется сейчас</b>${newest.percent === undefined ? '' : ` — ${newest.percent}%`}` +
      (agoOf(newest.startedAt, clock.now) ? ` · начато ${agoOf(newest.startedAt, clock.now)}` : '')
    : undefined;

  // Why the last run went wrong: Veeam's own reason where no machine is named,
  // else how many machines did not go through — the table under it says which.
  const failedCount = card.failedObjects.filter((object) => object.result === 'failed').length;
  const warnedCount = card.failedObjects.length - failedCount;
  const why =
    card.failedObjects.length > 0
      ? [
          failedCount ? `${plural(failedCount, 'не прошла', 'не прошли', 'не прошли')} ${failedCount} ${plural(failedCount, 'машина', 'машины', 'машин')}` : '',
          warnedCount ? `${warnedCount} с предупреждением` : '',
        ]
          .filter(Boolean)
          .join(', ')
      : newest?.message
        ? escapeHtml(clip(oneLine(newest.message), REASON_SHOWN))
        : '';
  const streak = card.failures && card.failures > 1 ? ` · неудачных подряд: ${card.failures}` : '';
  const wrong =
    bad && !(inFlight && card.lastResult === 'none')
      ? `${iconOf(card.lastResult)} <b>${escapeHtml(resultTitle(card.lastResult))}:</b> ${why || 'Veeam не сказал почему'}${streak}`
      : undefined;

  const depth = card.depth;

  const failed =
    card.failedObjects.length > 0
      ? richDocument([
          section('Что не прошло'),
          grid(
            ['Машина', 'Что сказал Veeam'],
            [
              ...card.failedObjects
                .slice(0, RICH_FAILURES_SHOWN)
                .map((object) => [
                  `${iconOf(object.result ?? '')} <b>${escapeHtml(object.name)}</b>`,
                  object.message ? escapeHtml(clip(oneLine(object.message), REASON_SHOWN)) : '—',
                ]),
              ...(card.failedObjects.length > RICH_FAILURES_SHOWN ? [[`<i>…и ещё ${card.failedObjects.length - RICH_FAILURES_SHOWN}</i>`]] : []),
            ],
          ),
        ])
      : undefined;

  const speed = card.speed ? speedFacts(card.speed, clock) : undefined;
  const fast = speed
    ? richDocument([
        section(`Скорость запуска ${speed.at}`),
        facts([
          ['Объём', speed.summary],
          ['Узкое место', speed.bottleneck],
          ['Загрузка', speed.load],
          ['Чтение', speed.reading],
          ['Запись', speed.writing],
          ['Дольше всех', speed.slowest],
        ]),
      ])
    : undefined;

  // Runs, as the plain card counts them: a run cut short by the read is left out unless it is the only one.
  const runs = runsOf(card.sessions.filter((session) => session.endedAt), card.retryWindowMs);
  const finished = card.sessionsCut && runs.length > 1 ? runs.slice(0, -1) : runs;
  const history =
    finished.length > 0
      ? richDocument([
          section('Последние запуски'),
          grid(
            ['Итог', 'Начало', 'Шёл', 'Попыток'],
            finished.slice(0, RICH_RUNS_SHOWN).flatMap((run) => {
              const first = run.attempts[run.attempts.length - 1];
              const last = run.attempts[0];
              const row = [
                `${iconOf(run.result)} ${escapeHtml(resultTitle(run.result))}`,
                stampOfIso(first.startedAt, clock) ?? '—',
                spanOf({ startedAt: first.startedAt, endedAt: last.endedAt }) ?? '—',
                String(run.attempts.length),
              ];
              const reason = isBadResult(run.result) && last.message ? [[`<i>${escapeHtml(clip(oneLine(last.message), MESSAGE_SHOWN))}</i>`]] : [];
              return [row, ...reason];
            }),
          ),
        ])
      : undefined;

  const cadence = cadenceLabel(card.cadenceDays);
  const points = richDocument([
    section('Точки восстановления'),
    depth
      ? facts([
          ['Запусков в хранении', String(depth.runs)],
          ['Точек', String(depth.points)],
          ['Машин', String(depth.machines)],
          ['Новейшая', momentOf(depth.newest, clock)],
          ['Старейшая', momentOf(depth.oldest, clock)],
          ['Цепочка', depth.chain ? chainWords(depth.runs, depth.chain, clock) : undefined],
          ['Периодичность', cadence],
        ])
      : card.pointsElsewhere && !card.pointsUnavailable
        ? richDocument([
            paragraph('Точки заданий этого типа Veeam хранит отдельно; защищённость видна по успешным запускам.'),
            facts([['Периодичность', cadence]]),
          ])
        : paragraph(escapeHtml(card.pointsUnavailable ?? 'У задания нет ни одной точки восстановления.')),
  ]);

  const settings = card.settings
    ? fold(
        '⚙️ Настройки',
        facts([
          ['Расписание', card.settings.schedule],
          ['Повтор при ошибке', card.settings.retry],
          ['Репозиторий', card.settings.repository],
          ['Прокси', card.settings.proxies],
          ['Хранение', card.settings.retention],
          ['Режим', card.settings.mode],
        ]),
      )
    : undefined;

  const machines =
    card.machines.length > 0
      ? fold(
          `💻 Машины (${card.machines.length})`,
          richDocument([
            grid(
              ['Машина', 'Размер', 'Хост'],
              [
                ...card.machines
                  .slice(0, RICH_MACHINES_SHOWN)
                  .map((machine) => [escapeHtml(machine.name), escapeHtml(machine.size ?? '—'), escapeHtml(machine.hostName ?? '—')]),
                ...(card.machines.length > RICH_MACHINES_SHOWN ? [[`<i>…и ещё ${card.machines.length - RICH_MACHINES_SHOWN}</i>`]] : []),
              ],
            ),
            card.excluded > 0 ? paragraph(`<i>исключено из задания: ${card.excluded}</i>`) : undefined,
          ]),
        )
      : undefined;

  return richMessage(
    {
      icon,
      title: card.name,
      tone: inFlight ? 'run' : toneOf(card.lastResult),
      status: inFlight ? 'Выполняется' : resultTitle(card.lastResult),
      meta,
      verdicts: [running, wrong],
      // The result is said above, in the line under the title and set off; the figures are what follows it.
      facts: [
        ['Запуск', whenOf(card.lastRun, clock)],
        ['Длительность', newest && !inFlight ? spanOf(newest) : undefined],
        ['Следующий запуск', card.nextRun ? dayOf(card.nextRun, clock) : undefined],
        ['Точки', depth ? `${depth.runs} ${plural(depth.runs, 'запуск', 'запуска', 'запусков')} · новейшая ${momentOf(depth.newest, clock)}` : undefined],
      ],
      factsTitle: 'Коротко',
      what: 'карточка задания',
      language: 'ru',
    },
    [failed, fast, history, points, settings, machines],
    clock,
  );
};

/** How a result colours the card's picture. */
const toneOf = (result: string): Tone =>
  result === 'failed' ? 'crit' : result === 'warning' ? 'warn' : result === 'success' ? 'ok' : 'info';

/* ------------------------------------------------------------------ *
 * How fast the last run went
 * ------------------------------------------------------------------ */

/** Veeam's names for its stages, which are what its console and logs say. */
const STAGE_NAMES: Record<Stage, string> = { source: 'Source', proxy: 'Proxy', network: 'Network', target: 'Target' };

/** What each stage being the slowest means, and so where to look. */
const STAGE_WORDS: Record<Stage, string> = {
  source: 'медленно читаются диски ВМ: хранилище ВМ, хост или режим NBD',
  proxy: 'прокси не хватает процессора',
  network: 'узкая сеть между прокси и репозиторием',
  target: 'репозиторий или его шлюз не успевают писать',
};

/** How the proxies reached the disks. A mode this does not know is shown as Veeam wrote it. */
const MODE_WORDS: Record<string, string> = {
  nbd: 'NBD (по сети через ESXi)',
  hotadd: 'HotAdd',
  san: 'Direct SAN',
  nfs: 'Direct NFS',
};

/**
 * The proxy role of the Veeam server itself, by the name Veeam gives it. Said
 * outright: OPS_Exchange's 15.5 TB went through it for five days, and the name
 * does not say it is the backup server.
 */
const BUILT_IN_PROXY = 'VMware Backup Proxy';

const SLOWEST_SHOWN = 3;
const PROXIES_SHOWN = 4;

/**
 * A few lines: what kind of run, how much in how long, the stage that held it
 * back and what that means, how busy each stage was, and the path the data
 * took. The machines that took longest close it — one of them is often why
 * the whole job ran into the morning.
 */
const speedLines = (speed: RunSpeed, clock: Clock): string[] => {
  const facts = speedFacts(speed, clock);
  return [
    `<b>⚡ Скорость запуска ${facts.at}</b>`,
    facts.summary,
    facts.bottleneck && `Узкое место: ${facts.bottleneck}`,
    facts.load && `Загрузка: ${facts.load}`,
    facts.reading && `Чтение: ${facts.reading}`,
    facts.writing && `Запись: ${facts.writing}`,
    facts.slowest && `Дольше всех: ${facts.slowest}`,
  ].filter((line): line is string => Boolean(line));
};

/** What `speedLines` says, part by part, as HTML: the plain card writes it as lines, the rich one as a table. */
interface SpeedFacts {
  at: string;
  summary?: string;
  bottleneck?: string;
  load?: string;
  reading?: string;
  writing?: string;
  slowest?: string;
}

const speedFacts = (speed: RunSpeed, clock: Clock): SpeedFacts => {
  const kind =
    speed.fulls > 0 && speed.increments > 0
      ? `Full у ${speed.fulls} ВМ, инкремент у ${speed.increments}`
      : speed.fulls > 0
        ? 'Full'
        : speed.increments > 0
          ? 'Инкремент'
          : undefined;
  const { read, took } = speed;
  const volume =
    read !== undefined && took
      ? `прочитано ${sizeWords(read)} за ${duration(took)} — ${rateWords(read / (took / 1000))}`
      : took
        ? `за ${duration(took)}`
        : undefined;
  const sent = speed.transferred === undefined ? undefined : `передано ${sizeWords(speed.transferred)}`;
  const summary = [kind, volume, sent].filter((part): part is string => part !== undefined).join(' · ');
  const { load, bottleneck } = speed;
  return {
    at: momentOf(speed.startedAt, clock),
    ...(summary ? { summary: summary.charAt(0).toUpperCase() + summary.slice(1) } : {}),
    ...(bottleneck
      ? { bottleneck: `<b>${STAGE_NAMES[bottleneck]}${load ? ` ${load[bottleneck]}%` : ''}</b> — ${STAGE_WORDS[bottleneck]}` }
      : {}),
    ...(load
      ? { load: (Object.keys(STAGE_NAMES) as Stage[]).map((stage) => `${STAGE_NAMES[stage]} ${load[stage]}%`).join(' · ') }
      : {}),
    ...(readingWords(speed) ? { reading: readingWords(speed) } : {}),
    ...(speed.gateways.length > 0 ? { writing: `через шлюз ${escapeHtml(speed.gateways.join(', '))}` } : {}),
    ...(speed.machines > 1 && speed.slowest.length > 0
      ? {
          slowest: speed.slowest
            .slice(0, SLOWEST_SHOWN)
            .map((machine) => `${escapeHtml(machine.name)} — ${duration(machine.ms)}`)
            .join(' · '),
        }
      : {}),
  };
};

/** "NBD (по сети через ESXi), прокси 192.0.2.24–27", or nothing when no disk was named. */
const readingWords = (speed: RunSpeed): string | undefined => {
  const modes = [...speed.modes.entries()].sort((a, b) => b[1] - a[1]);
  const word = (mode: string): string => MODE_WORDS[mode] ?? mode.toUpperCase();
  const parts = [
    modes.length === 1
      ? word(modes[0][0])
      : modes.map(([mode, disks]) => `${word(mode)} — ${disks} ${plural(disks, 'диск', 'диска', 'дисков')}`).join(', '),
    speed.proxies.length > 0 ? `прокси ${proxiesWords(speed.proxies)}` : '',
  ].filter(Boolean);
  if (parts.length === 0) return undefined;
  // Said, because "NBD" read off the thirty longest machines is not every machine.
  const partial = speed.logged < speed.machines ? ` <i>(по ${speed.logged} самым долгим ВМ из ${speed.machines})</i>` : '';
  return `${parts.join(', ')}${partial}`;
};

/** "192.0.2.20–22, 24, VMware Backup Proxy (сам сервер Veeam)": addresses of one network folded together. */
const proxiesWords = (names: string[]): string => {
  const networks = new Map<string, number[]>();
  const others: string[] = [];
  for (const name of names) {
    const address = /^(\d+\.\d+\.\d+)\.(\d+)$/.exec(name);
    if (address) networks.set(address[1], [...(networks.get(address[1]) ?? []), Number(address[2])]);
    else others.push(name === BUILT_IN_PROXY ? `${name} (сам сервер Veeam)` : name);
  }
  const folded = [...networks.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([network, hosts]) => `${network}.${spansOf(hosts.sort((a, b) => a - b))}`);
  const all = [...folded, ...others.sort()];
  const shown = all.slice(0, PROXIES_SHOWN).map(escapeHtml).join(', ');
  return all.length > PROXIES_SHOWN ? `${shown} и ещё ${all.length - PROXIES_SHOWN}` : shown;
};

/** "20–22, 24" from 20, 21, 22, 24. */
const spansOf = (sorted: number[]): string => {
  const spans: string[] = [];
  let from = sorted[0];
  for (let i = 1; i <= sorted.length; i += 1) {
    if (sorted[i] === sorted[i - 1] + 1) continue;
    spans.push(from === sorted[i - 1] ? `${from}` : `${from}–${sorted[i - 1]}`);
    from = sorted[i];
  }
  return spans.join(', ');
};
