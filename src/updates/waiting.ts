import { Step, Waiting } from '../estate/answer';

/**
 * The message that says a report is coming, kept saying how far it has got.
 *
 * It used to be said once — «это 1–2 минуты» — and then nothing until the
 * files came: whoever asked could not tell a report under way from one that
 * had died. Now the same message is edited as the report moves: its steps
 * ticked off, a count within a step where there is one, how long it has been
 * going and how long it took the last time; and once the files are sent, that
 * it is done and how long it took.
 *
 * Telegram edits only a message without a keyboard under the input field, so
 * the one this edits is sent without one, and the menu comes with the files.
 */

/** Edits at most this often while steps move: a group takes some twenty messages a minute. */
const GAP_MS = 4_000;
/** And this often when nothing moved, for the time gone to read on. */
const TICK_MS = 8_000;

const MARK: Record<Step['state'], string> = { done: '✅', now: '⏳', next: '▫️' };
const CELLS = 10;
/** The bar's cells, done and to come: coloured squares, as easy to see on a phone as on a desktop. */
const FILLED = '🟩';
const EMPTY = '⬜';

/** «9 с», «1 мин 5 с». */
export const durationWords = (ms: number): string => {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} с`;
  const rest = seconds % 60;
  return `${Math.floor(seconds / 60)} мин${rest ? ` ${rest} с` : ''}`;
};

/**
 * How much of the steps is done, as ten cells: each step by its weight — reading
 * every server is most of a report, printing it a moment — and a step under way
 * by what of it is counted.
 */
const barOf = (steps: readonly Step[]): string => {
  const weight = (step: Step) => step.weight ?? 1;
  const all = steps.reduce((sum, step) => sum + weight(step), 0);
  const done = steps.reduce((sum, step) => sum + weight(step) * (step.state === 'done' ? 1 : step.state === 'now' ? Math.min(1, Math.max(0, step.part ?? 0)) : 0), 0);
  const filled = all ? Math.floor((done / all) * CELLS) : 0;
  return FILLED.repeat(filled) + EMPTY.repeat(CELLS - filled);
};

/** The message while the report is made, `elapsed` after it was asked for. */
export const waitingText = (waiting: Waiting, steps: readonly Step[], elapsed: number): string => {
  const before = waiting.before === undefined ? undefined : durationWords(waiting.before);
  const time = elapsed < 1000 ? (before ? `В прошлый раз заняло ${before}.` : undefined) : `Прошло ${durationWords(elapsed)}${before ? ` · в прошлый раз ${before}` : ''}`;
  return [
    `⏳ <b>Готовлю ${waiting.what}</b>`,
    barOf(steps),
    '',
    ...steps.map((step) => `${MARK[step.state]} ${step.text}`),
    ...(time || waiting.note ? [''] : []),
    ...(time ? [time] : []),
    ...(waiting.note ? [waiting.note] : []),
  ].join('\n');
};

/** How it ended: the files sent, the report failed and said why below, or Telegram took no file. */
export type Ending = 'sent' | 'failed' | 'unsent';

/** The message once it ended, `took` after it was asked for. */
export const endedText = (waiting: Waiting, ending: Ending, took: number): string => {
  if (ending === 'sent') return `✅ <b>Готово: ${waiting.what}</b> — за ${durationWords(took)}.${waiting.sent ? ` ${waiting.sent}` : ''}`;
  if (ending === 'failed') return `❌ <b>Не получилось: ${waiting.what}</b> — через ${durationWords(took)}. Почему — ниже.`;
  return `❌ <b>Не отправил: ${waiting.what}</b> — Telegram не принял файл. Попробуйте ещё раз.`;
};

/**
 * One such message, from the moment it is said to the files: `moved` with
 * each step, `ended` once. Edits are best effort — one Telegram refuses is
 * left, and the next is a while later — and never hold the report up.
 */
export class WaitingMessage {
  private steps: readonly Step[];
  private shown: string;
  private editedAt: number;
  private timer?: NodeJS.Timeout;
  private due = Infinity;
  private writing: Promise<unknown> = Promise.resolve();
  private over = false;

  constructor(
    private readonly waiting: Waiting,
    /** Edits the message to `text`; says whether Telegram took it. */
    private readonly edit: (text: string) => Promise<boolean>,
    private readonly startedAt = Date.now(),
    private readonly pace = { gap: GAP_MS, tick: TICK_MS },
  ) {
    this.steps = waiting.steps;
    this.shown = waitingText(waiting, waiting.steps, 0);
    this.editedAt = startedAt;
    this.plan(pace.tick);
  }

  /** The steps as they stand now. */
  moved(steps: readonly Step[]): void {
    if (this.over) return;
    this.steps = steps;
    this.plan(this.pace.gap);
  }

  /** Says how it ended, once whatever edit is under way is done; tells `took` when sent. */
  async ended(ending: Ending): Promise<void> {
    this.over = true;
    clearTimeout(this.timer);
    const took = Date.now() - this.startedAt;
    if (ending === 'sent') this.waiting.took?.(took);
    await this.writing;
    await this.edit(endedText(this.waiting, ending, took)).catch(() => false);
  }

  /** The next edit, `after` the last one at the soonest; one planned sooner stands. */
  private plan(after: number): void {
    const at = this.editedAt + after;
    if (this.timer && this.due <= at) return;
    clearTimeout(this.timer);
    this.due = at;
    this.timer = setTimeout(() => this.write(), Math.max(0, at - Date.now()));
    this.timer.unref?.();
  }

  private write(): void {
    this.timer = undefined;
    this.due = Infinity;
    if (this.over) return;
    const text = waitingText(this.waiting, this.steps, Date.now() - this.startedAt);
    this.editedAt = Date.now();
    if (text !== this.shown) {
      this.shown = text;
      this.writing = this.writing
        .then(() => this.edit(text))
        .then(
          (taken) => {
            // Refused or not answered: give Telegram a while before the next.
            if (!taken) this.editedAt = Date.now() + this.pace.tick;
          },
          () => undefined,
        );
    }
    this.plan(this.pace.tick);
  }
}
