import { escapeHtml, SEVERITY_ICON } from './format';
import { Clock, stampOf } from './time';
import { NotificationEvent, NotificationKind, NotificationSeverity } from './types';

/**
 * Rich messages (Bot API 10.1) in the look of the PDF reports.
 *
 * A report's first page is a title, a line of what it is about under it, a
 * verdict with a bar beside it, sections headed in Veeam's green, ruled
 * tables, and a footer naming Veeam Backup & Replication and the moment. A
 * rich message has no colours of its own: the green is the heading's, the
 * coloured bar is a block quotation's, and the colours of the PDF's verdict
 * are the 🔴🟡🟢 that the plain messages already use. Everything a message
 * says in rich form is built from the pieces here, so the summary, the
 * alerts and the cards read as one family, as the reports do.
 *
 * The title comes first, not a kicker as on the PDF: a notification shows
 * the beginning of the message, and the beginning has to say what happened.
 * What the PDF puts above the title — which report this is — is in the
 * footer.
 *
 * What a rich message may hold is Telegram's: 32 768 characters and 500
 * blocks, table rows and list items among them. A list that could grow is
 * cut by `capped` and the rest counted.
 */

/** Telegram's limit on a rich message's text. */
export const RICH_LENGTH = 32_768;

/** Rows a table lists before counting the rest: well inside the 500 blocks a rich message holds. */
export const RICH_ROWS = 200;

/** The language a message is in: alerts are written in English, the rest in Russian. */
export type RichLanguage = 'ru' | 'en';

/** The verdict in a word, as the reports say it: «Критично», «Внимание», «Норма». */
const STATUS_WORDS: Record<RichLanguage, Record<NotificationSeverity, string>> = {
  ru: { critical: 'Критично', warning: 'Внимание', success: 'Норма', info: 'Сведения' },
  en: { critical: 'Critical', warning: 'Warning', success: 'OK', info: 'Info' },
};

/** The verdict in a word, as the line under the title opens with it: «<b>Критично</b>». */
export const statusOf = (severity: NotificationSeverity, language: RichLanguage): string =>
  `<b>${STATUS_WORDS[language][severity]}</b>`;

/**
 * The title, its colour before it, and the line under it: the verdict in a
 * word and the facts that place it — «Критично · бэкап ВМ · 4 машины». The
 * colour is in the title because the title is what a notification shows.
 * `title` is plain text; `meta` is HTML.
 */
export const head = (icon: string, title: string, meta: ReadonlyArray<string | undefined | false>): string => {
  const line = meta.filter((part): part is string => Boolean(part));
  return [`<h2>${icon} ${escapeHtml(title)}</h2>`, `<p>${line.join(' · ')}</p>`].join('\n');
};

/** The verdict in a sentence, beside a bar, as the reports set it off: HTML. */
export const verdict = (html: string): string => `<blockquote>${html}</blockquote>`;

/** A section's heading, the green one of the reports. */
export const section = (title: string): string => `<h3>${escapeHtml(title)}</h3>`;

/** A paragraph of HTML. */
export const paragraph = (html: string): string => `<p>${html}</p>`;

/**
 * Figures as a two-column table, the label on the left and the value, in
 * bold, on the right: the reports' «Коротко», which a phone shows as one
 * column of tiles would not fit. Labels are plain text; values HTML. A row
 * without a value is left out; nothing at all is an empty string.
 */
export const facts = (rows: ReadonlyArray<readonly [string, string | number | undefined | null | false]>): string => {
  const shown = rows.filter(([, value]) => value !== undefined && value !== null && value !== false && value !== '');
  if (shown.length === 0) return '';
  const cells = shown.map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td align="right"><b>${value}</b></td></tr>`);
  return `<table bordered compact>${cells.join('')}</table>`;
};

/**
 * A ruled table with a header row, as the reports' tables are: `header` is
 * plain text, every cell of `rows` HTML. A row of one cell spans the table —
 * the reason under a run, say. Rows past `RICH_ROWS` are counted under it.
 */
export const grid = (header: readonly string[], rows: ReadonlyArray<readonly string[]>, more = 'и ещё'): string => {
  if (rows.length === 0) return '';
  const { shown, rest } = capped(rows);
  const head = header.length ? `<tr>${header.map((label) => `<th>${escapeHtml(label)}</th>`).join('')}</tr>` : '';
  const body = shown
    .map((cells) =>
      cells.length === 1 && header.length > 1
        ? `<tr><td colspan="${header.length}">${cells[0]}</td></tr>`
        : `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<table bordered striped compact>${head}${body}</table>${rest > 0 ? `\n<p><i>…${more} ${rest}</i></p>` : ''}`;
};

/** A block that is folded until pressed: what most readers do not need, there for the one who does. */
export const fold = (summary: string, content: string): string =>
  content ? `<details><summary>${summary}</summary>${content}</details>` : '';

/** A moment, written by the reader's own Telegram in the reader's own zone and language. */
export const timeOf = (at: number, format: 'r' | 'dt' | 'wdt' | 'd' | 't', fallback: string): string =>
  `<tg-time unix="${Math.floor(at / 1000)}" format="${format}">${escapeHtml(fallback)}</tg-time>`;

/**
 * The footer, as the reports' last line: «Veeam Backup & Replication ·
 * карточка задания · 03.12 22:22». `what` is plain text.
 */
export const footer = (what: string, clock: Clock): string =>
  `<footer>Veeam Backup &amp; Replication · ${escapeHtml(what)} · ${timeOf(clock.now.getTime(), 'dt', stampOf(clock.now, clock))}</footer>`;

/** A message from its blocks, the empty ones left out. */
export const richDocument = (blocks: ReadonlyArray<string | undefined | false>): string =>
  blocks.filter((block): block is string => Boolean(block)).join('\n');

/** The first `RICH_ROWS` of `rows`, and how many were left out. */
export const capped = <T>(rows: readonly T[], limit = RICH_ROWS): { shown: readonly T[]; rest: number } => ({
  shown: rows.slice(0, limit),
  rest: Math.max(0, rows.length - limit),
});

/**
 * The same message naming the server it is about, at the end of the line
 * under its title — where the reports name it. What an answer is given when
 * there are several servers; an event names its server in its title instead.
 */
export const aboutServerRich = (rich: string, server: string): string => {
  const named = `🖥 ${escapeHtml(server)}`;
  const start = rich.indexOf('</h2>\n<p>');
  if (start < 0) return `${paragraph(named)}\n${rich}`;
  const end = rich.indexOf('</p>', start);
  const line = rich.slice(start + '</h2>\n<p>'.length, end);
  return `${rich.slice(0, end)}${line ? ' · ' : ''}${named}${rich.slice(end)}`;
};

/* ------------------------------------------------------------------ *
 * An event
 * ------------------------------------------------------------------ */

/** What the footer calls each kind of event. Alerts are in English, the summary in Russian. */
const KIND_WORDS: Record<NotificationKind, string> = {
  job: 'job alert',
  infrastructure: 'Veeam server',
  repository: 'repository',
  security: 'security',
  restore: 'restore',
  digest: 'сводка по заданиям',
  manual: 'message',
};

/** The language an event is written in: the summary is Russian, every alert English. */
const languageOf = (event: NotificationEvent): RichLanguage => (event.kind === 'digest' ? 'ru' : 'en');

/**
 * Any event as a rich message, in the reports' look: the title with its
 * colour, the verdict in a word and the facts under it, the verdict in a
 * sentence where the event has one, its fields as a table of figures, its
 * lines and its body, the rich body its raiser laid out, and the footer.
 *
 * Every event has a rich form; the plain one, `renderEvent`, is what goes
 * where Telegram refuses a rich message.
 */
export const renderRichEvent = (event: NotificationEvent, clock?: Clock): string => {
  const language = languageOf(event);
  const at: Clock = clock ?? { now: new Date(), timezone: '' };
  // Lines are the plain message's own layout. Where the raiser laid out a rich body, it says what they said.
  const lines = event.richBody === undefined ? (event.lines ?? []).filter((line) => line !== '') : [];
  const fields = (event.lines ? [] : event.fields ?? []).map(
    ([label, value]) => [label, value === null || value === undefined || value === '' ? undefined : escapeHtml(value)] as const,
  );
  return richDocument([
    head(SEVERITY_ICON[event.severity], event.title, [statusOf(event.severity, language), ...(event.richMeta ?? [])]),
    event.richVerdict && verdict(event.richVerdict),
    facts(fields),
    ...lines.map(paragraph),
    event.body && event.richBody === undefined ? `<pre>${escapeHtml(event.body)}</pre>` : undefined,
    event.richBody,
    footer(KIND_WORDS[event.kind], at),
  ]);
};
