import { Progress, Step } from './answer';

/**
 * A report's steps as it is made, told to whoever shows them each time one
 * moves: named once, in order, and each begun, counted and done in turn.
 * The message saying a report is coming shows them (`Waiting`); a report
 * that has nothing to count says only which step it is on.
 */
export class Steps<K extends string> {
  private readonly order: K[];
  private readonly named: Record<K, string>;
  private readonly now = new Map<K, Step>();

  constructor(
    named: Record<K, string>,
    private readonly told: Progress = () => undefined,
    /** How much of the report each step usually takes, against the others: 1 unless said. */
    private readonly weights: Partial<Record<K, number>> = {},
  ) {
    this.named = named;
    this.order = Object.keys(named) as K[];
    for (const key of this.order) this.now.set(key, { text: named[key], state: 'next' });
  }

  /** The steps as they stand. */
  get steps(): Step[] {
    return this.order.map((key) => {
      const weight = this.weights[key];
      return { ...(this.now.get(key) as Step), ...(weight !== undefined ? { weight } : {}) };
    });
  }

  /** `key` is under way: as named, or as `text` says; `part` of it done, where that is known. */
  begin(key: K, text = this.named[key], part?: number): void {
    this.set(key, { text, state: 'now', ...(part !== undefined ? { part } : {}) });
  }

  /** `key` is under way, `done` of `of`: «text — 3 из 7». */
  count(key: K, done: number, of: number, text = this.named[key]): void {
    this.set(key, { text: `${text} — ${done} из ${of}`, state: done >= of ? 'done' : 'now', part: of ? done / of : 0 });
  }

  /** `key` is done: as named, or as `text` says. */
  done(key: K, text = this.named[key]): void {
    this.set(key, { text, state: 'done' });
  }

  private set(key: K, step: Step): void {
    this.now.set(key, step);
    this.told(this.steps);
  }
}

/**
 * Reads begun together, each counted as it settles — done or failed — so
 * that a step made of several reads Veeam answers at its own pace moves as
 * they come back. `told` hears how many of all of them have.
 */
export const countedReads = (of: number, told: (done: number, of: number) => void) => {
  let done = 0;
  return <T>(read: Promise<T>): Promise<T> => {
    read.then(
      () => told(++done, of),
      () => told(++done, of),
    );
    return read;
  };
};
