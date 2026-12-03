import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppConfig } from '../config/configuration';
import { escapeHtml as esc } from '../telegram/format';
import { Banner, Tone } from '../telegram/rich';
import { TelegramTransportService } from '../telegram/transport.service';
import { GUIDE, guideBand } from './guide-look';
import { envelope, ReportDocument, stampOf } from './report-envelope';
import { ReportPrinter } from './report-printer';

/**
 * A rich message's opening drawn as the PDF reports' first page draws
 * theirs: Veeam's green band with its logo in white, what the message is in
 * small capitals, the title in the Guide's light green under a thin rule,
 * the verdict in a word beside its mark, the verdict in a sentence beside a
 * bar of its colour, «Коротко» as tiles under a grey head, and the foot line.
 *
 * Telegram writes a rich message's text in its own colours, which are none
 * of Veeam's; a picture is the one thing in it whose colours are ours. The
 * text under the picture says the rest.
 */

/** The picture's width in pixels: twice what a phone shows it at, so that it is sharp there. */
export const BANNER_WIDTH = 1200;

/** Characters of the verdict a line holds, at the verdict's size: what its height is reckoned by. */
const VERDICT_LINE = 74;
/** Characters a tile's value holds on a line at its size, for five tiles; fewer tiles are wider. */
const VALUE_LINE_FIVE = 10;
/** Characters a tile's note under its value holds on a line, for five tiles. */
const NOTE_LINE_FIVE = 18;
/** Characters a tile's label holds on a line, for five tiles. */
const LABEL_LINE_FIVE = 18;

/**
 * A tile's value as the PDF's «Коротко» sets one: the figure large and what
 * qualifies it small under it — «36 запусков» over «новейшая 02.12 01:00».
 * The value's first « · » is where the two meet.
 */
const tileOf = (value: string): { figure: string; note?: string } => {
  const plain = withoutEmoji(value);
  const at = plain.indexOf(' · ');
  return at < 0 ? { figure: plain } : { figure: plain.slice(0, at), note: plain.slice(at + 3) };
};

/** How a row of tiles is set: how many lines its labels, figures and notes take. */
const tileRows = (figures: Banner['figures']): { labels: number; figures: number; notes: number } => {
  const share = 5 / Math.max(1, figures.length);
  const tiles = figures.map(([label, value]) => ({ label, ...tileOf(value) }));
  const most = (lines: number[]): number => (lines.length ? Math.max(...lines) : 0);
  return {
    labels: most(tiles.map((tile) => linesOf(tile.label, Math.floor(LABEL_LINE_FIVE * share), 2))),
    figures: most(tiles.map((tile) => linesOf(textOf(tile.figure), Math.floor(VALUE_LINE_FIVE * share), 2))),
    notes: most(tiles.map((tile) => (tile.note ? linesOf(textOf(tile.note), Math.floor(NOTE_LINE_FIVE * share), 2) : 0))),
  };
};

/** How each tone is drawn: its colour, the tint behind a verdict in it, and its mark. */
const TONES: Record<Tone, { colour: string; tint: string; mark: string }> = {
  crit: {
    colour: GUIDE.failed,
    tint: '#fdeceb',
    mark: `<svg class="mk" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="${GUIDE.failed}"/><path d="M5.2 5.2l5.6 5.6M10.8 5.2l-5.6 5.6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  },
  warn: {
    colour: GUIDE.warning,
    tint: '#fff3e8',
    mark: `<svg class="mk" viewBox="0 0 16 16"><path d="M8 1.2 15.4 14.2H.6z" fill="${GUIDE.warning}"/><path d="M8 6v4" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/><circle cx="8" cy="12" r="1" fill="#fff"/></svg>`,
  },
  ok: {
    colour: GUIDE.green,
    tint: '#e6faef',
    mark: `<svg class="mk" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="${GUIDE.green}"/><path d="M4.6 8.3l2.3 2.3 4.5-4.9" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  },
  run: {
    colour: GUIDE.link,
    tint: GUIDE.linkPale,
    mark: `<svg class="mk" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="${GUIDE.link}"/><path d="M6.4 4.9v6.2l5-3.1z" fill="#fff"/></svg>`,
  },
  info: {
    colour: GUIDE.teal,
    tint: GUIDE.tealMist,
    mark: `<svg class="mk" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="${GUIDE.teal}"/><path d="M5.4 8h5.2" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  },
};

/**
 * The HTML without the emoji the text gives colour by: the picture has the
 * colour itself, and the server's browser has no font to draw an emoji in.
 */
export const withoutEmoji = (html: string): string =>
  html
    .replace(/\p{Extended_Pictographic}[\u{FE0F}\u{200D}\u{20E3}\p{Extended_Pictographic}]*\s*/gu, '')
    .replace(/[\u{FE0F}\u{20E3}]/gu, '')
    .trim();

/** The HTML as text, for reckoning how many lines it takes. */
const textOf = (html: string): string => html.replace(/<[^>]*>/g, '').replace(/&[a-z]+;|&#\d+;/g, ' ');

/**
 * Whether the line over the title says what the message is: not where the
 * title says it already — «Veeam: сводка по заданиям» under «СВОДКА ПО
 * ЗАДАНИЯМ» would say it three times with the band.
 */
const kickerOf = (banner: Banner): string | undefined =>
  banner.title.toLowerCase().includes(banner.what.toLowerCase()) ? undefined : banner.what;

/** Lines `text` takes where a line holds `perLine` characters, at most `most`. */
const linesOf = (text: string, perLine: number, most: number): number => Math.min(most, Math.max(1, Math.ceil(text.length / perLine)));

/** The title's size in pixels: as the PDF's where it fits, smaller for a long name, never under 36. */
const titleSize = (title: string): number => Math.max(36, Math.min(58, Math.floor((BANNER_WIDTH - 120) / (0.55 * Math.max(1, title.length)))));

/**
 * How tall the picture is. The browser draws at the size it is given and no
 * other, so the height is reckoned from what is on it; what could run longer
 * — the verdict, a tile — is cut at the lines reckoned for it, and the foot
 * keeps to the bottom whatever is left over.
 */
export const bannerHeight = (banner: Banner): number => {
  const verdict = banner.verdict ? withoutEmoji(banner.verdict) : '';
  const verdictLines = verdict ? linesOf(textOf(verdict), VERDICT_LINE, 3) : 0;
  const rows = tileRows(banner.figures);
  return (
    150 + // the band
    (kickerOf(banner) ? 40 + 26 : 34) + // the line over the title, or the room it would have
    Math.ceil(titleSize(banner.title) * 1.2) +
    36 + // the rule
    38 + // the line of the verdict in a word and the facts
    (verdictLines ? 24 + 36 + verdictLines * 37 : 0) +
    (banner.figures.length ? 26 + 20 + rows.labels * 26 + 30 + rows.figures * 44 + (rows.notes ? 4 + rows.notes * 27 : 0) : 0) +
    92 // the foot line, and the margin under it
  );
};

/** The foot line, as the reports' says it: «Veeam Backup & Replication | сводка по заданиям | 03.12.2026 22:22». */
const footOf = (banner: Banner): string => `Veeam Backup &amp; Replication | ${esc(banner.what)} | ${stampOf(banner.at, banner.timezone)}`;

/** The picture's page, in the envelope every report goes in: it fetches nothing. */
export const bannerPage = (banner: Banner): ReportDocument => {
  const tone = TONES[banner.tone];
  const meta = banner.meta.map(withoutEmoji).filter(Boolean);
  const tiles = banner.figures.length
    ? `<table class="tiles"><tr>${banner.figures.map(([label]) => `<th>${esc(label)}</th>`).join('')}</tr><tr>${banner.figures
        .map(([, value]) => {
          const tile = tileOf(value);
          return `<td><div class="v">${tile.figure}</div>${tile.note ? `<div class="n">${tile.note}</div>` : ''}</td>`;
        })
        .join('')}</tr></table>`
    : '';
  const body = `<main style="height:${bannerHeight(banner)}px">
${guideBand(banner.what)}
<div class="in">
${kickerOf(banner) ? `<div class="kicker">${esc(banner.what)}</div>` : '<div class="nokicker"></div>'}
<h1 style="font-size:${titleSize(banner.title)}px">${esc(banner.title).replace(/_/g, '_<wbr>')}</h1>
<hr>
<div class="meta"><span class="state">${tone.mark}${esc(banner.status)}</span>${meta.map((part) => `<span>${part}</span>`).join('')}</div>
${banner.verdict ? `<div class="note" style="border-left-color:${tone.colour};background:${tone.tint}">${withoutEmoji(banner.verdict)}</div>` : ''}
${tiles}
<div class="foot">${footOf(banner)}</div>
</div>
</main>`;
  return envelope({ lang: banner.language, title: banner.title, style: STYLE, body });
};

const STYLE = `
html, body { margin: 0; background: #fff; }
body { width: ${BANNER_WIDTH}px; font-family: 'Inter Variable', 'Segoe UI', sans-serif; font-weight: 350; color: ${GUIDE.ink}; font-feature-settings: 'tnum' 1; -webkit-font-smoothing: antialiased; }
main { width: ${BANNER_WIDTH}px; display: flex; flex-direction: column; overflow: hidden; }
.g-band { position: relative; flex: none; height: 150px; background: linear-gradient(100deg, ${GUIDE.green} 0%, ${GUIDE.bright} 70%, #3fe57f 100%); overflow: hidden; }
.g-wave { position: absolute; inset: 0; width: 100%; height: 100%; }
.g-band .veeam-logo { position: absolute; left: 60px; top: 30px; height: 50px; width: auto; }
.g-product { position: absolute; left: 60px; top: 96px; color: #fff; font-weight: 450; font-size: 24px; letter-spacing: 0.02em; }
.in { flex: 1; display: flex; flex-direction: column; padding: 0 60px; min-height: 0; }
.nokicker { height: 34px; flex: none; }
.kicker { margin-top: 40px; color: ${GUIDE.muted}; font-weight: 450; font-size: 19px; line-height: 26px; letter-spacing: 0.08em; text-transform: uppercase; }
h1 { margin: 0; color: ${GUIDE.green}; font-weight: 300; line-height: 1.2; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
hr { flex: none; width: 100%; border: 0; border-top: 2px solid ${GUIDE.rule}; margin: 16px 0 18px; }
.meta { display: flex; flex-wrap: nowrap; gap: 0 34px; align-items: center; height: 38px; font-size: 24px; color: ${GUIDE.muted}; white-space: nowrap; overflow: hidden; }
.meta .state { display: inline-flex; align-items: center; gap: 12px; color: ${GUIDE.ink}; font-weight: 600; }
.meta b { font-weight: 600; color: ${GUIDE.ink}; }
.mk { width: 28px; height: 28px; flex: none; }
.note { margin-top: 24px; padding: 18px 26px; border-left: 8px solid; font-size: 26px; line-height: 37px; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.note b { font-weight: 650; }
.tiles { margin-top: 26px; width: 100%; border-collapse: collapse; table-layout: fixed; }
.tiles th { background: ${GUIDE.head}; color: #fff; font-weight: 500; font-size: 19px; line-height: 26px; text-align: left; vertical-align: top; padding: 10px 16px; border: 2px solid ${GUIDE.head}; overflow-wrap: break-word; hyphens: manual; }
.tiles td { padding: 14px 16px 16px; border: 2px solid ${GUIDE.rule}; vertical-align: top; }
.tiles .v { font-size: 34px; line-height: 44px; font-weight: 300; color: ${GUIDE.ink}; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: break-word; }
.tiles .n { margin-top: 4px; font-size: 20px; line-height: 27px; color: ${GUIDE.muted}; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: break-word; }
.tiles .v b { font-weight: 400; }
.foot { margin-top: auto; padding: 22px 0 30px; font-weight: 300; font-size: 19px; color: #4a4a4a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;

/**
 * Hands the transport its painter once the estate is up: the browser that
 * prints the reports draws the pictures too, one page at a time with them.
 * Nothing is handed where pictures are off, or rich messages are.
 */
@Injectable()
export class BannerPainter implements OnModuleInit {
  private readonly logger = new Logger(BannerPainter.name);
  private readonly telegram: AppConfig['telegram'];

  constructor(
    config: ConfigService,
    private readonly printer: ReportPrinter,
    private readonly transport: TelegramTransportService,
  ) {
    this.telegram = config.getOrThrow<AppConfig['telegram']>('telegram');
  }

  onModuleInit(): void {
    if (!this.telegram.richMessages || !this.telegram.richPictures) return;
    this.transport.paintWith((banner) => this.paint(banner));
    this.logger.log('Rich messages open with a picture in the look of the PDF reports');
  }

  /** The picture of `banner`, as a PNG. */
  paint(banner: Banner): Promise<Buffer> {
    return this.printer.shoot(bannerPage(banner), { width: BANNER_WIDTH, height: bannerHeight(banner) });
  }
}
