import { RichMessage } from '../telegram/rich';

/** A reply to a chat question, with the jobs its buttons may open next. */
export interface Answer {
  text: string;
  /** What `text` says, as a rich message, sent in its place where Telegram takes it. */
  rich?: RichMessage;
  jobs?: Array<{ id: string; name: string }>;
  jobId?: string;
  /**
   * What a Button for one of these jobs opens: its card, or its restore
   * points. A /points answer that offered cards would send whoever pressed it
   * somewhere else than they asked to go.
   */
  about?: 'card' | 'points';
  /**
   * The key of the Veeam server the jobs are on. A job's Button carries it, so
   * that pressing it after somebody selected another server still opens the
   * job it was labelled with.
   */
  server?: string;
  /** A file the answer is, with `text` as its caption: a report's PDF. */
  document?: AnswerDocument;
  /**
   * Files sent right after `document`, each under a caption of its own, as
   * HTML: the same report as an Excel to filter.
   */
  also?: Array<AnswerDocument & { caption: string }>;
  /**
   * The Answer this one says is coming: a report, read and printed once this
   * one is said. What a report says meanwhile, and how long it takes, is the
   * report's own. One that has `waiting` tells `progress` each step it takes.
   */
  later?: (progress: Progress) => Promise<Answer>;
  /**
   * The report coming, shown as it is made: the message saying so is edited
   * step by step until the files are sent, and then says it is done. Without
   * it the message stays as `text` says.
   */
  waiting?: Waiting;
}

/** One step of a report being made, as the message saying it is coming shows it. */
export interface Step {
  /** What the step does, in HTML. */
  text: string;
  state: 'done' | 'now' | 'next';
  /** How much of a step under way is done, 0 to 1, where that is counted. */
  part?: number;
  /** How much of the whole report the step usually takes, against the others: 1 unless said. */
  weight?: number;
}

/** Told the steps of a report as they stand, each time one moves. */
export type Progress = (steps: readonly Step[]) => void;

/**
 * A report coming, as its message shows it: what is being made, the steps,
 * how long it has been going and how long it took the last time. Nobody can
 * say beforehand how long Veeam takes to answer, so there is no percentage:
 * the steps, and a count within a step where there is one, are what is known.
 */
export interface Waiting {
  /** What is being made, in HTML: it follows «Готовлю» and «Готово:». */
  what: string;
  /** The steps, none begun. */
  steps: Step[];
  /** How long the same report took the last time, from asked to sent. */
  before?: number;
  /** Said under the steps while it is made, in HTML. */
  note?: string;
  /** Said once it is sent, in HTML: where the files are. */
  sent?: string;
  /** Told how long it took, from asked to sent, once it is sent. */
  took?: (ms: number) => void;
}

/** A file sent as an answer. */
export interface AnswerDocument {
  filename: string;
  content: Buffer;
}
