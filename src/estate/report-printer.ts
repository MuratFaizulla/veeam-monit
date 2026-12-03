import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { AppConfig } from '../config/configuration';
import { ReportDocument } from './report-envelope';

/** Longest a page may take to print. Thirty pages take about ten seconds. */
const PRINT_TIMEOUT_MS = 120_000;

/** Longest a picture may take: one screen, drawn in a second or two. */
const SHOT_TIMEOUT_MS = 30_000;

/**
 * What the browser is started with. No sandbox: the container runs with no
 * capability to make one, and the page is a report's own HTML in its
 * envelope (`./report-envelope`), which lets it fetch nothing. No GPU, no
 * /dev/shm — the container has neither to spare.
 */
const FLAGS = [
  '--headless',
  '--no-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--disable-extensions',
  '--disable-background-networking',
  '--no-first-run',
  '--no-pdf-header-footer',
  '--hide-scrollbars',
  // Time for the embedded fonts to load before the page is printed.
  '--virtual-time-budget=10000',
];

/** A picture's size in pixels: the browser's window, which is all it draws. */
export interface Shot {
  width: number;
  height: number;
}

/**
 * A browser, as the printer uses one: the page at `page`, a file, printed to
 * a PDF at `out` — or, given a `shot`, drawn to a PNG there at that size —
 * with `dir` to keep whatever else it writes. The headless Chromium of
 * `REPORT_BROWSER` unless one is handed in — a test hands in its own, which
 * needs no Chromium.
 */
export type Browser = (page: string, out: string, dir: string, shot?: Shot) => Promise<void>;

/** Nest's handle for a `Browser` handed in; nothing provides one but a test. */
export const BROWSER = Symbol('Browser');

/**
 * Prints one page of HTML to PDF with a headless Chromium.
 *
 * The browser's own `--print-to-pdf`, one process per report, nothing kept
 * running between: a report is asked for a few times a week, and a browser
 * idling in the container for the rest of it would be the bot's largest
 * tenant. Page size and margins are the page's own (`@page`), and so are the
 * colours (`print-color-adjust`).
 */
@Injectable()
export class ReportPrinter {
  private readonly browser: Browser;
  /** The print before this one, done or not. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(config: ConfigService, @Optional() @Inject(BROWSER) browser?: Browser) {
    this.browser = browser ?? chromium(config.getOrThrow<AppConfig['report']>('report').browser);
  }

  /**
   * One browser at a time: a few hundred megabytes each, in a container of a
   * gigabyte, and three people pressing a repository each in the same minute.
   * A page that fails to print does not hold up the next.
   */
  print(document: ReportDocument): Promise<Buffer> {
    return this.inTurn(() => this.printed(document));
  }

  /**
   * One page drawn to a PNG of `shot`'s size, in the same line as the
   * reports: a rich message's picture (`./banner`).
   */
  shoot(document: ReportDocument, shot: Shot): Promise<Buffer> {
    return this.inTurn(() => this.printed(document, shot));
  }

  private inTurn(work: () => Promise<Buffer>): Promise<Buffer> {
    const done = this.turn.then(work);
    this.turn = done.catch(() => undefined);
    return done;
  }

  private async printed(document: ReportDocument, shot?: Shot): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), 'veeam-report-'));
    try {
      const page = join(dir, 'report.html');
      const out = join(dir, shot ? 'picture.png' : 'report.pdf');
      await writeFile(page, document);
      await this.browser(page, out, dir, shot);
      return await readFile(out);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

/** The headless Chromium at `browser`, one process a page. */
const chromium =
  (browser: string): Browser =>
  async (page, out, dir, shot) => {
    if (!browser) throw new Error('REPORT_BROWSER не задан — PDF собрать нечем.');
    try {
      await access(browser);
    } catch {
      throw new Error(`Нет браузера для PDF: ${browser}. В образе бота он есть; вне образа укажите REPORT_BROWSER.`);
    }
    const what = shot
      ? [`--screenshot=${out}`, `--window-size=${shot.width},${shot.height}`, '--force-device-scale-factor=1']
      : [`--print-to-pdf=${out}`];
    await run(browser, [...FLAGS, `--user-data-dir=${join(dir, 'profile')}`, ...what, pathToFileURL(page).href], shot ? 'картинку' : 'PDF', shot ? SHOT_TIMEOUT_MS : PRINT_TIMEOUT_MS, {
      // The image's file system is read-only but for /tmp, where the browser writes everything.
      HOME: dir,
      XDG_CONFIG_HOME: dir,
      XDG_CACHE_HOME: dir,
    });
  };

const run = (file: string, args: string[], what: string, timeout: number, env: Record<string, string>): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout, env: { ...process.env, ...env } }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      const said = String(stderr).split('\n').filter(Boolean).slice(-2).join(' ');
      reject(new Error(`Браузер не напечатал ${what}: ${error.killed ? 'не уложился во время' : error.message}${said ? ` — ${said}` : ''}`));
    });
  });
