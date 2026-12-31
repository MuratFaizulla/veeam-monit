import { escapeHtml as esc } from '../telegram/format';
import { duration } from '../telegram/time';
import { GUIDE, guideBand, guideFoot, guideStyle } from './guide-look';
import { envelope, ReportDocument, stampOf, STATUS_WORD } from './report-envelope';
import { Outcome, RESTORE_DAYS, RestoreRow, RestoresReport } from './restores-report';

/**
 * The Restore report's pages, landscape A4 in the Guide's look: the first
 * says how many there were, how they ended, where and of what kind, and which
 * failed ones nobody brought back; the ones after it list every restore.
 */
export const restoresReportPage = (report: RestoresReport, timezone: string): ReportDocument => {
  const stamp = stampOf(report.at, timezone);
  const foot = `Veeam Backup & Replication | Восстановления · ${report.title} | ${stamp}`;
  return envelope({
    lang: 'ru',
    title: `Восстановления · ${report.title}`,
    style: `${guideStyle(foot)}${STYLE}`,
    body: `${cover(report, stamp, foot, timezone)}${list(report, timezone)}`,
  });
};

const WORD: Record<Outcome, string> = {
  running: 'идёт', success: 'успешно', warning: 'предупреждение', failed: 'ошибка', canceled: 'отменено', unknown: 'результат неизвестен',
};
const DOT: Record<Outcome, string> = {
  running: GUIDE.link, success: GUIDE.green, warning: GUIDE.warning, failed: GUIDE.failed, canceled: '#adacaf', unknown: '#adacaf',
};

const chip = (row: RestoreRow): string => {
  const percent = row.outcome === 'running' && row.percent !== undefined ? ` ${Math.round(row.percent)}%` : '';
  return `<span class="st ${row.outcome}"><i style="background:${DOT[row.outcome]}"></i>${WORD[row.outcome]}${percent}</span>`;
};
/** A name with a break allowed after its underscores and dots. */
const wb = (text: string): string => esc(text).replace(/([_.])/g, '$1<wbr>');
const or = (text: string | undefined): string => (text ? wb(text) : '<span class="muted">—</span>');
const started = (row: RestoreRow, timezone: string): string => (row.startedAt === undefined ? '—' : stampOf(row.startedAt, timezone));

/** Failed restores the first page has room for. */
const SHOWN = 6;

const cover = (report: RestoresReport, stamp: string, foot: string, timezone: string): string => {
  const { rows } = report;
  const count = (outcome: Outcome) => rows.filter((row) => row.outcome === outcome).length;
  const tile = (key: string, value: number, detail: string, tone = '') =>
    `<div class="cv-tile ${value ? tone : ''}"><div class="cv-tk">${key}</div><div class="cv-tv">${value}</div><div class="cv-td">${detail}</div></div>`;
  const left = rows.filter((row) => row.outcome === 'failed' && !row.broughtBack);
  const unread = report.servers.filter((server) => server.error);
  const table = (head: string, lines: Array<{ name: string; count: number; failed: number; error?: string }>) =>
    `<table class="g-table sm"><tr><th>${head}</th><th class="n">Всего</th><th class="n">С ошибкой</th></tr>${lines
      .map((line) => `<tr><td>${esc(line.name)}</td>${line.error ? '<td colspan="2"><b class="warn">не прочитан</b></td>' : `<td class="n">${line.count}</td><td class="n">${line.failed ? `<b class="crit">${line.failed}</b>` : '0'}</td>`}</tr>`)
      .join('')}</table>`;
  return `<section class="g-cover">
${guideBand('Восстановления')}
<div class="g-kicker">Восстановления за ${RESTORE_DAYS} дней</div>
<h1 class="g-title">${esc(report.title)}</h1>
<hr class="g-rule">
<div class="g-meta"><span>${stampOf(report.at - RESTORE_DAYS * 86_400_000, timezone).slice(0, 10)} – ${stamp}</span></div>
<div class="g-note ${report.verdict.status}"><b>${STATUS_WORD[report.verdict.status]}:</b> ${esc(report.verdict.text)}${unread.length ? ` Не прочитаны: ${unread.map((server) => `<b>${esc(server.name)}</b> (${esc(server.error ?? '')})`).join(', ')}.` : ''}</div>
<div class="cv-tiles">
${tile('Всего', rows.length, `за ${RESTORE_DAYS} дней`)}
${tile('Успешно', count('success') + count('warning'), count('warning') ? `из них ${count('warning')} с предупреждением` : 'без предупреждений')}
${tile('С ошибкой', count('failed'), `${left.length} без удачной попытки после`, 'crit')}
${tile('Отменено', count('canceled') + count('unknown'), count('unknown') ? `из них ${count('unknown')} — результат неизвестен` : 'остановлено вручную')}
${tile('Идёт сейчас', count('running'), 'на момент отчёта')}
</div>
<div class="cv-cols">
  <div><h2 class="g-h2">Ошибка, и потом не восстановили</h2>${
    left.length
      ? left
          .slice(0, SHOWN)
          .map((row) => `<div class="bad"><b>${wb(row.name)}</b> <span class="muted">${started(row, timezone)} · ${esc(row.server)} · ${esc(row.kind)}</span><p>${esc(row.details.errors[0] ?? 'Причины в журнале нет.')}</p></div>`)
          .join('') + (left.length > SHOWN ? `<p class="muted">и ещё ${left.length - SHOWN} — в списке дальше</p>` : '')
      : '<p class="muted">Таких нет.</p>'
  }</div>
  <div>${report.servers.length > 1 ? `<h2 class="g-h2">По серверам</h2>${table('Сервер', report.servers)}` : ''}${
    report.kinds.length ? `<h2 class="g-h2">Что делали</h2>${table('Вид', report.kinds.slice(0, 7).map((one) => ({ ...one, name: one.kind })))}` : ''
  }</div>
</div>
${guideFoot(foot)}
</section>`;
};

const list = (report: RestoresReport, timezone: string): string => {
  if (!report.rows.length) return '';
  const line = (row: RestoreRow, index: number): string => {
    const { from, restoredAs, host, datastore, size, speed, errors } = row.details;
    const why = errors.length || row.broughtBack
      ? `<tr class="why"><td></td><td colspan="9">${row.broughtBack ? '<b class="ok">Потом восстановили удачно.</b> ' : ''}${errors.slice(0, 3).map(esc).join('<br>')}</td></tr>`
      : '';
    return `<tbody><tr><td class="muted">${index + 1}</td><td>${started(row, timezone)}</td><td><b>${wb(row.name)}</b></td><td>${esc(row.kind)}</td><td>${or(row.server)}</td><td>${or(from)}</td><td>${restoredAs ? wb(restoredAs) : ''}${host || datastore ? `<div class="sub">${[host, datastore].filter(Boolean).map((part) => wb(part as string)).join(' · ')}</div>` : restoredAs ? '' : '<span class="muted">—</span>'}</td><td class="n">${size ? esc(size) : '—'}${speed ? `<div class="sub">${esc(speed)}</div>` : ''}</td><td class="n">${row.took === undefined ? '—' : duration(row.took)}</td><td>${chip(row)}</td></tr>${why}</tbody>`;
  };
  return `<section class="pg"><h2 class="g-h2 first">Все восстановления <small>— ${report.rows.length}, новые сверху</small></h2>
${report.unlogged ? `<p class="muted">У ${report.unlogged} журнал не прочитан: откуда, куда и сколько — неизвестно.</p>` : ''}
<table class="g-table rs"><thead><tr><th style="width:9mm">№</th><th style="width:19mm">Начало</th><th style="width:36mm">Что</th><th style="width:27mm">Вид</th><th style="width:27mm">Сервер</th><th style="width:28mm">Откуда</th><th>Куда</th><th class="n" style="width:28mm">Объём</th><th class="n" style="width:19mm">Длилось</th><th style="width:29mm">Итог</th></tr></thead>${report.rows.map(line).join('')}</table></section>`;
};

const STYLE = `
@page { size: 297mm 210mm; margin: 12mm 14mm 14mm; }
.g-cover { height: 210mm; padding: 0 14mm; }
.g-band { margin: 0 -14mm; height: 30mm; }
.g-band .veeam-logo { left: 14mm; top: 7.5mm; } .g-product { left: 14mm; top: 17.5mm; }
.g-foot { left: 14mm; right: 14mm; bottom: 6.5mm; }
.g-kicker { margin-top: 5.5mm; } .g-title { font-size: 24pt; }
.g-note { margin-top: 3.4mm; padding: 2.2mm 4mm; }
.g-h2 { margin: 4mm 0 1.8mm; font-size: 13pt; } .g-h2.first { margin-top: 0; }
.pg { break-before: page; }
.muted { color: ${GUIDE.muted}; } .n { text-align: right; white-space: nowrap; }
b.ok { color: #00873c; } b.warn { color: #c4600a; } b.crit { color: ${GUIDE.failed}; }
.cv-tiles { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); border: 0.25mm solid ${GUIDE.rule}; margin-top: 3.4mm; }
.cv-tile { border-left: 0.25mm solid ${GUIDE.rule}; } .cv-tile:first-child { border-left: none; }
.cv-tk { background: ${GUIDE.head}; color: #fff; font-weight: 500; font-size: 8pt; padding: 1.4mm 2.6mm; }
.cv-tv { font-size: 18pt; font-weight: 300; line-height: 1.15; padding: 1.4mm 2.6mm 0; } .cv-tile.crit .cv-tv { color: ${GUIDE.failed}; }
.cv-td { font-size: 7.6pt; color: ${GUIDE.muted}; padding: 0.4mm 2.6mm 1.8mm; }
.cv-cols { display: grid; grid-template-columns: 1.3fr 1fr; gap: 8mm; }
.bad { border-left: 0.8mm solid ${GUIDE.failed}; padding: 0 0 0 2.6mm; margin-bottom: 2.4mm; font-size: 8.4pt; }
.bad p { margin: 0.4mm 0 0; font-size: 7.9pt; line-height: 1.33; max-height: 7.4mm; overflow: hidden; overflow-wrap: anywhere; }
.g-table.sm th, .g-table.sm td { padding: 0.9mm 2mm; font-size: 7.8pt; }
.g-table.rs { table-layout: fixed; } .g-table.rs thead { display: table-header-group; }
.g-table.rs th, .g-table.rs td { box-sizing: border-box; padding: 0.9mm 1.6mm; font-size: 7.4pt; line-height: 1.28; overflow-wrap: anywhere; }
.g-table.rs tbody { break-inside: avoid; }
.g-table.rs tr.why td { background: #fdf3f2; font-size: 7.1pt; }
.sub { color: ${GUIDE.muted}; font-size: 6.7pt; }
.st i { display: inline-block; width: 2.2mm; height: 2.2mm; border-radius: 50%; margin-right: 1.2mm; }
.st.failed { color: #b8231e; font-weight: 600; } .st.warning { color: #b05608; font-weight: 600; } .st.running { color: #0079a5; font-weight: 600; }
`;
