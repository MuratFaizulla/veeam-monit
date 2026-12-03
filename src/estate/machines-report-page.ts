import { escapeHtml as esc } from '../telegram/format';
import { GUIDE, guideBand, guideFoot, guideStyle } from './guide-look';
import { ChainKind, MachineRow, MachinesReport, MachineState, OldChain, plural, REPLICA_TARGET, sizeWords, UNLISTED } from './machines-report';
import { envelope, ReportDocument, stampOf, STATUS_WORD } from './report-envelope';

/**
 * The VM report's pages, landscape A4 in the Guide's look:
 *
 * 1. the server — its name and address — or every server: the verdict, five
 *    numbers, what to look at first, where the machines are and where they
 *    are written;
 * 2. every machine, by vCenter (by server first, for every server);
 * 3. the machines to look at, the ones in two jobs, the jobs switched off;
 * 4. the old chains on the repositories, and where in Veeam to delete each kind.
 */
export const machinesReportPage = (report: MachinesReport, timezone: string): ReportDocument => {
  const stamp = stampOf(report.at, timezone);
  const heading = headingOf(report);
  const foot = `Veeam Backup & Replication | ВМ под бэкапом ${heading} | ${stamp}`;
  const when = clock(timezone);
  return envelope({
    lang: 'ru',
    title: `ВМ под бэкапом ${heading}`,
    style: `${guideStyle(foot)}${STYLE}`,
    body: `${cover(report, heading, stamp, foot)}${list(report, when)}${remarks(report, when)}${oldChains(report, when)}`,
  });
};

const headingOf = (report: MachinesReport): string =>
  report.every ? 'Все серверы' : `${report.title}${report.servers[0]?.address ? ` · ${report.servers[0].address}` : ''}`;

/** «02.12 03:11» and «02.12.2026» in the operator's zone. */
const clock = (timezone: string) => {
  const parts = (at: number) =>
    Object.fromEntries(
      new Intl.DateTimeFormat('ru-RU', { timeZone: timezone || undefined, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(at))
        .map((part) => [part.type, part.value]),
    );
  return {
    short: (at: number | undefined) => (at ? (({ day, month, hour, minute }) => `${day}.${month} ${hour}:${minute}`)(parts(at)) : '—'),
    day: (at: number | undefined) => (at ? (({ day, month, year }) => `${day}.${month}.${year}`)(parts(at)) : '—'),
  };
};
type Clock = ReturnType<typeof clock>;

/** A name with a break allowed after its underscores and dots. */
const wb = (text: string): string => esc(text).replace(/([_.])/g, '$1<wbr>');
/** A repository as the list names it: «BKP05» for «AST01_FAS8200_7K_BKP05», «BACKUP_01» for «ALM01_7K_BACKUP_01». */
const shortRepository = (name: string): string => /_([A-Z]+\d+)$/i.exec(name)?.[1] ?? /_([A-Z]+_\d+)$/i.exec(name)?.[1] ?? name;
/** A vCenter without its domain. */
const shortHost = (host: string): string => host.replace(/\.(mgmt\.)?[a-z0-9-]+\.[a-z]{2,}$/i, '') || host;

const DOT: Record<MachineState, string> = { ok: GUIDE.green, warn: GUIDE.warning, crit: GUIDE.failed, neutral: '#adacaf' };
const chip = (state: MachineState, text: string): string => `<span class="st ${state}"><i style="background:${DOT[state]}"></i>${esc(text)}</span>`;
const lastRunWords = (row: MachineRow, when: Clock): string => (row.lastRun ? `${when.short(row.lastRun.at)} ${RESULT[row.lastRun.result] ?? row.lastRun.result}` : '—');
const RESULT: Record<string, string> = { success: 'Success', warning: 'Warning', failed: 'Failed' };

/* ------------------------------------------------------------------ *
 * 1. The cover
 * ------------------------------------------------------------------ */

const cover = (report: MachinesReport, heading: string, stamp: string, foot: string): string => {
  const { rows } = report;
  const count = (state: MachineState) => rows.filter((row) => row.state === state).length;
  const scheduled = rows.filter((row) => !row.manual && row.state !== 'neutral').length;
  const ok = count('ok');
  const late = count('warn');
  const crit = count('crit');
  const fresh = scheduled ? Math.round((100 * ok) / scheduled) : 0;
  const manual = rows.filter((row) => row.manual).length;
  const elsewhere = rows.filter((row) => !row.manual && row.state === 'neutral').length;
  const size = rows.reduce((sum, row) => sum + (row.size ?? 0), 0);
  const vcenters = report.vcenters.filter((vcenter) => vcenter.name).length;
  const repositories = report.repositories.filter((repository) => ![REPLICA_TARGET, UNLISTED, '—'].includes(repository.name)).length;
  const tile = (key: string, value: string, detail: string, tone = '') =>
    `<div class="cv-tile ${tone}"><div class="cv-tk">${key}</div><div class="cv-tv">${value}</div><div class="cv-td">${detail}</div></div>`;
  const servers = report.every
    ? `<h2 class="g-h2">Серверы</h2><table class="g-table sm"><tr><th>Сервер</th><th>Адрес</th><th class="n">Заданий</th><th class="n">ВМ</th><th>Прочитан</th></tr>${report.servers
        .map((server) => `<tr><td>${esc(server.name)}</td><td>${esc(server.address ?? '—')}</td><td class="n">${server.jobs}</td><td class="n">${server.machines}</td><td>${server.error ? '<b class="warn">не полностью</b>' : 'да'}</td></tr>`)
        .join('')}</table>`
    : '';
  const unread = report.servers.filter((server) => server.error);
  const shownVcenters = [...report.vcenters].sort((a, b) => b.machines - a.machines).slice(0, report.every ? 6 : 9);
  const vcenterRest = report.vcenters.length - shownVcenters.length;
  const shownRepositories = report.repositories.slice(0, report.every ? 0 : 7);

  return `<section class="g-cover">
${guideBand('ВМ под бэкапом')}
<div class="g-kicker">ВМ под бэкапом</div>
<h1 class="g-title">${esc(heading)}</h1>
<hr class="g-rule">
<div class="g-meta"><span>${report.jobs} ${plural(report.jobs, 'включённое задание', 'включённых задания', 'включённых заданий')}</span><span>${rows.length} ВМ</span><span>${vcenters} vCenter</span><span>${repositories} ${plural(repositories, 'репозиторий', 'репозитория', 'репозиториев')}</span><span>${stamp}</span></div>
<div class="g-note ${report.verdict.status}"><b>${STATUS_WORD[report.verdict.status]}:</b> ${esc(report.verdict.text)}${unread.length ? ` <b>${unread.map((server) => esc(server.name)).join(', ')}</b> ${unread.length > 1 ? 'прочитаны' : 'прочитан'} не полностью: ${esc(unread[0].error ?? '')}.` : ''}</div>
<div class="cv-tiles">
${tile('ВМ под бэкапом', `${rows.length}`, `в ${report.jobs} ${plural(report.jobs, 'задании', 'заданиях', 'заданиях')}`)}
${tile('Объём ВМ', size ? sizeWords(size) : '—', 'занято на дисках ВМ, по Veeam')}
${tile('Точка вовремя', scheduled ? `${fresh}<small>%</small>` : '—', `${ok} из ${scheduled} ВМ по расписанию`, scheduled && fresh < 95 ? 'warn' : '')}
${tile('Без свежей точки', `${crit + late}`, `<b class="crit">● ${crit} ошибка или нет точки</b> <b class="warn">● ${late} старая или предупреждение</b>`, crit ? 'crit' : late ? 'warn' : '')}
${tile('Не по расписанию', `${manual + elsewhere}`, `${manual} вручную · ${elsewhere} реплика или копия`)}
</div>
<div class="cv-cols">
  <div><h2 class="g-h2">На что обратить внимание</h2>${
    report.findings.length
      ? `<div class="cv-steps">${report.findings.map((finding, index) => `<div class="cv-step ${finding.status}"><span class="n">${index + 1}</span><div><b>${esc(finding.title)}</b><p>${esc(finding.text)}</p></div></div>`).join('')}</div>`
      : '<p class="muted">Все ВМ с точкой по расписанию, старых цепочек нет.</p>'
  }</div>
  <div>${servers}<h2 class="g-h2">Где лежат ВМ</h2>
    <table class="g-table sm"><tr><th>vCenter</th><th class="n">ВМ</th><th class="n">Объём</th><th class="n">Заданий</th></tr>${shownVcenters
      .map((vcenter) => `<tr><td>${esc(vcenter.name ? shortHost(vcenter.name) : 'не указан')}</td><td class="n">${vcenter.machines}</td><td class="n">${sizeWords(vcenter.size)}</td><td class="n">${vcenter.jobs}</td></tr>`)
      .join('')}${vcenterRest > 0 ? `<tr><td colspan="4" class="muted">и ещё ${vcenterRest}</td></tr>` : ''}</table>
    ${shownRepositories.length ? `<h2 class="g-h2">Куда пишут</h2><table class="g-table sm"><tr><th>Репозиторий</th><th class="n">ВМ</th><th class="n">Заданий</th></tr>${shownRepositories.map((repository) => `<tr><td>${wb(repository.name)}</td><td class="n">${repository.machines}</td><td class="n">${repository.jobs}</td></tr>`).join('')}</table>` : ''}
  </div>
</div>
${guideFoot(foot)}
</section>`;
};

/* ------------------------------------------------------------------ *
 * 2. Every machine
 * ------------------------------------------------------------------ */

const LEGEND = `<div class="legend"><span>${chip('ok', 'свежая')} точка по расписанию</span><span>${chip('warn', 'точка старая')} или предупреждение в последнем запуске</span><span>${chip('crit', 'нет точки')} или ошибка в последнем запуске</span><span>${chip('neutral', 'вручную')} без расписания, реплика или копия</span></div>`;

const list = (report: MachinesReport, when: Clock): string => {
  if (!report.rows.length) return '';
  const head = `<tr><th class="c-n">№</th><th class="c-vm">ВМ</th><th class="c-job">Задание</th><th class="c-k">Тип</th><th class="c-rp">Репозиторий</th><th class="c-sc">Расписание</th><th class="c-kp">Хранит</th><th class="c-lp">Последняя точка</th><th class="c-pc n">Точек</th><th class="c-sz n">Объём</th><th class="c-st">Состояние</th></tr>`;
  const groups = new Map<string, MachineRow[]>();
  for (const row of report.rows) {
    const key = `${row.server}\u0000${row.vcenter}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  let n = 0;
  const body = [...groups.values()]
    .map((rows) => {
      const [first] = rows;
      const size = rows.reduce((sum, row) => sum + (row.size ?? 0), 0);
      const title = `${report.every ? `${esc(first.server)} · ` : ''}<b>${esc(first.vcenter || 'vCenter не указан')}</b> · ${rows.length} ВМ${size ? ` · ${sizeWords(size)}` : ''}`;
      return `<tbody><tr class="grp"><td colspan="11">${title}</td></tr>${rows
        .map(
          (row) =>
            `<tr class="${row.state}"><td class="c-n muted">${++n}</td><td>${wb(row.vm)}${row.via ? `<div class="sub">${esc(row.via)}</div>` : ''}</td><td>${wb(row.job)}</td><td>${esc(row.kind)}</td><td>${wb(shortRepository(row.repository))}</td><td>${esc(row.schedule)}</td><td>${esc(row.retention)}</td><td>${when.short(row.lastPoint)}</td><td class="n">${row.points || '—'}</td><td class="n">${sizeWords(row.size)}</td><td>${chip(row.state, row.stateText)}</td></tr>`,
        )
        .join('')}</tbody>`;
    })
    .join('');
  return `<section class="pg"><h2 class="g-h2 first">Все ВМ по vCenter <small>— ${report.rows.length} ВМ, по алфавиту внутри vCenter</small></h2>${LEGEND}
<table class="g-table vm"><thead>${head}</thead>${body}</table></section>`;
};

/* ------------------------------------------------------------------ *
 * 3. What to look at
 * ------------------------------------------------------------------ */

const remarks = (report: MachinesReport, when: Clock): string => {
  const bad = report.rows.filter((row) => row.state === 'crit' || row.state === 'warn');
  const parts: string[] = [];
  if (bad.length) {
    parts.push(`<h2 class="g-h2 first">ВМ без свежей точки <small>— ${bad.length}</small></h2>
<table class="g-table sm fix"><tr><th style="width:32mm">ВМ</th><th style="width:30mm">vCenter</th><th style="width:36mm">Задание</th><th style="width:28mm">Расписание</th><th style="width:20mm">Последняя точка</th><th style="width:28mm">Запуск задания</th><th style="width:30mm">Состояние</th><th>Почему</th></tr>${bad
      .map(
        (row) =>
          `<tr><td>${wb(row.vm)}</td><td>${esc(shortHost(row.vcenter) || '—')}</td><td>${wb(row.job)}</td><td>${esc(row.schedule)}</td><td>${when.short(row.lastPoint)}</td><td>${lastRunWords(row, when)}</td><td>${chip(row.state, row.stateText)}</td><td class="why">${esc(row.reason ?? '')}</td></tr>`,
      )
      .join('')}</table>`);
  }
  if (report.twice.length) {
    const byHand = report.twice.filter((one) => one.manual).length;
    parts.push(`<h2 class="g-h2${parts.length ? '' : ' first'}">ВМ в двух заданиях <small>— ${report.twice.length}${byHand ? `, из них ${byHand} — второе задание ручное` : ''}</small></h2>
<table class="g-table sm"><tr><th style="width:60mm">ВМ</th><th style="width:60mm">vCenter</th><th>Задания</th></tr>${report.twice
      .map((one) => `<tr><td>${wb(one.vm)}</td><td>${esc(one.vcenter || '—')}</td><td>${one.jobs.map(wb).join(', ')}</td></tr>`)
      .join('')}</table>${byHand ? '<p class="muted fine">«(вручную)» — задание без расписания: второй бэкап ВМ делается, только когда его запускают руками.</p>' : ''}`);
  }
  if (report.disabled.length) {
    const machines = report.disabled.reduce((sum, job) => sum + job.machines.length, 0);
    parts.push(`<h2 class="g-h2${parts.length ? '' : ' first'}">Отключённые задания <small>— ${report.disabled.length}, ${machines} ВМ в них</small></h2>
<table class="g-table sm fix"><tr><th style="width:62mm">Задание</th><th class="n" style="width:10mm">ВМ</th><th>Какие</th><th style="width:70mm">Описание</th></tr>${report.disabled
      .map(
        (job) =>
          `<tr><td>${report.every ? `${esc(job.server)} · ` : ''}${wb(job.job)}</td><td class="n">${job.machines.length}</td><td class="cut">${esc(job.machines.join(', ') || '—')}</td><td class="cut muted">${esc(job.note ?? '')}</td></tr>`,
      )
      .join('')}</table>`);
  }
  return parts.length ? `<section class="pg">${parts.join('')}</section>` : '';
};

/* ------------------------------------------------------------------ *
 * 4. Old chains
 * ------------------------------------------------------------------ */

export const CHAIN_KINDS: Array<{ kind: ChainKind; title: string; where: string; tone: string }> = [
  { kind: 'deleted', title: 'Задание удалено', where: 'Home → Backups → Disk (Orphaned) → цепочка → Delete from disk', tone: 'crit' },
  { kind: 'stale', title: 'Старая цепочка живого задания', where: 'Home → Backups → Disk (Orphaned или Imported) → цепочка со старыми датами → Delete from disk. Цепочку с сегодняшними точками не трогать', tone: 'warn' },
  { kind: 'disabled', title: 'Задание отключено', where: 'Home → Backups → Disk → задание → Delete from disk; затем само задание: Jobs → Delete', tone: 'warn' },
  { kind: 'outside', title: 'Вне репозиториев: VeeamZIP, экспорт, импорт', where: 'Home → Backups → Disk (Exported) или Disk (Imported) → бэкап → Delete from disk', tone: 'warn' },
  { kind: 'removed', title: 'ВМ убрана из задания', where: 'Home → Backups → Disk → задание → раскрыть → ВМ → Delete from disk (только эту ВМ)', tone: 'ok' },
];

const DAY = 86_400_000;

/** What the last column says of a chain: why it is there beyond its kind, and where it is listed. */
export const chainNote = (chain: OldChain, every: boolean): string => {
  if (chain.kind === 'removed') return `в задании ${chain.job ?? ''}${every ? ` (${chain.servers[0]})` : ''}`;
  if (!chain.points) return 'пустая запись, точек нет: Remove from configuration';
  const listed = `числится на: ${chain.servers.join(', ')}`;
  if (chain.kind === 'stale') return `задание с этим именем пишет новую цепочку · ${listed}`;
  if (chain.kind === 'disabled') return [chain.note, `задание ${chain.job ?? ''} на ${chain.servers.join(', ')}`].filter(Boolean).join(' · ');
  return listed;
};

const oldChains = (report: MachinesReport, when: Clock): string => {
  const { chains, hidden } = report;
  if (!chains.length && !hidden.growing && !hidden.carriedOn.length && !hidden.imported) return '';
  const total = chains.reduce((sum, chain) => sum + (chain.size ?? 0), 0);
  const unknown = chains.some((chain) => chain.kind !== 'removed' && chain.size === undefined);
  const tiles = CHAIN_KINDS.map(({ kind, title, tone }) => {
    const of = chains.filter((chain) => chain.kind === kind);
    const bytes = of.reduce((sum, chain) => sum + (chain.size ?? 0), 0);
    const missing = of.some((chain) => chain.size === undefined);
    const detail =
      kind === 'removed'
        ? 'ВМ, точки в живой цепочке'
        : `${plural(of.length, 'цепочка', 'цепочки', 'цепочек')} · ${bytes ? `${sizeWords(bytes)}${missing ? '+' : ''}` : of.length ? 'объём не известен' : '—'}`;
    return `<div class="cv-tile ${of.length ? tone : ''}"><div class="cv-tk">${title}</div><div class="cv-tv">${of.length}</div><div class="cv-td">${detail}</div></div>`;
  }).join('');
  const notShown = [
    hidden.carriedOn.length ? `${hidden.carriedOn.length} ${plural(hidden.carriedOn.length, 'цепочка отключённого здесь задания', 'цепочки отключённых здесь заданий', 'цепочек отключённых здесь заданий')}, которые продолжает другой сервер (${hidden.carriedOn.map(esc).join(', ')})` : '',
    hidden.imported ? `${hidden.imported} ${plural(hidden.imported, 'запись импорта', 'записи импорта', 'записей импорта')} живых цепочек другого сервера: у них те же точки, что у живого задания` : '',
    hidden.growing ? `${hidden.growing} ${plural(hidden.growing, 'цепочка, которая пополнялась', 'цепочки, которые пополнялись', 'цепочек, которые пополнялись')} последние 14 дней: её кто-то пишет` : '',
  ].filter(Boolean);
  const unread = hidden.unread.length
    ? `<div class="g-note crit"><b>Не все серверы прочитаны:</b> ${hidden.unread.map(esc).join(', ')}. Их живые цепочки могли попасть в этот список — ничего не удалять, пока отчёт не соберётся со всех серверов.</div>`
    : '';
  const idle = (chain: OldChain) => {
    if (!chain.last) return '—';
    const days = Math.floor((report.at - chain.last) / DAY);
    return days >= 365 ? `${(days / 365).toFixed(1).replace('.', ',')} г.` : `${days} дн.`;
  };
  const groups = CHAIN_KINDS.map(({ kind, title, where }) => {
    const of = chains.filter((chain) => chain.kind === kind);
    if (!of.length) return '';
    const bytes = of.reduce((sum, chain) => sum + (chain.size ?? 0), 0);
    return `<tbody><tr class="grp"><td colspan="8"><b>${title}</b> · ${of.length} · ${sizeWords(bytes)} <span class="how">Удалить: ${esc(where)}</span></td></tr>${of
      .map(
        (chain) =>
          `<tr><td>${wb(chain.name)}</td><td>${esc(shortRepository(chain.repository))}</td><td class="n">${chain.machines || '—'}</td><td class="n">${chain.points || '—'}</td><td>${chain.first ? `${when.day(chain.first)} – ` : ''}${when.day(chain.last)}</td><td class="n ${chain.last && report.at - chain.last > 180 * DAY ? 'old' : ''}">${idle(chain)}</td><td class="n">${sizeWords(chain.size)}</td><td class="muted cut">${esc(chainNote(chain, report.every))}</td></tr>`,
      )
      .join('')}</tbody>`;
  }).join('');
  return `<section class="pg oc"><h2 class="g-h2 first">Старые цепочки на диске <small>— ${chains.length} ${plural(chains.length, 'запись', 'записи', 'записей')}${total ? `, ${sizeWords(total)}${unknown ? '+' : ''}` : ''} на репозиториях ${report.every ? 'серверов' : 'этого сервера'}</small></h2>
<p class="lead">Бэкапы, которые больше не пополняет ни одно включённое задание <b>ни на одном сервере</b>. Сами они не уйдут — лежат и занимают место. Удаляет человек и только после проверки: часть таких цепочек хранят намеренно — номер заявки и срок бывают в описании задания.</p>
<div class="cv-tiles four">${tiles}</div>
${unread}
${notShown.length ? `<div class="g-note unknown"><b>Не показаны:</b> ${notShown.join('; ')}.</div>` : ''}
<div class="g-note"><b>Перед удалением</b> проверьте на сервере, где цепочка числится, что её папку не пишет живое задание: запись импорта показывает папку такой, какой она была при последнем rescan.</div>
${chains.length ? `<table class="g-table vm oc-t"><thead><tr><th style="width:62mm">Цепочка</th><th style="width:20mm">Репозиторий</th><th class="n" style="width:10mm">ВМ</th><th class="n" style="width:12mm">Точек</th><th style="width:38mm">Точки с – по</th><th class="n" style="width:20mm">Не пополняется</th><th class="n" style="width:16mm">Объём</th><th>Заметка</th></tr></thead>${groups}</table>` : ''}
</section>`;
};

/* ------------------------------------------------------------------ *
 * The style
 * ------------------------------------------------------------------ */

const STYLE = `
@page { size: 297mm 210mm; margin: 12mm 14mm 14mm; }
.g-cover { height: 210mm; padding: 0 14mm; }
.g-band { margin: 0 -14mm; height: 30mm; }
.g-band .veeam-logo { left: 14mm; top: 7.5mm; } .g-product { left: 14mm; top: 17.5mm; }
.g-foot { left: 14mm; right: 14mm; bottom: 6.5mm; }
.g-kicker { margin-top: 5.5mm; } .g-title { font-size: 24pt; }
.g-note { margin-top: 3.4mm; padding: 2.2mm 4mm; }
.g-h2 { margin: 4mm 0 1.8mm; font-size: 13pt; }
.pg { break-before: page; } .g-h2.first { margin-top: 0; }
.muted { color: ${GUIDE.muted}; } .fine { font-size: 7.4pt; margin: 1mm 0 0; } .n { text-align: right; white-space: nowrap; }
b.ok { color: #00873c; } b.warn { color: #c4600a; } b.crit { color: ${GUIDE.failed}; }
.cv-tiles { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); border: 0.25mm solid ${GUIDE.rule}; margin-top: 3.4mm; }
.cv-tiles.four { grid-template-columns: repeat(5, minmax(0, 1fr)); margin-top: 0; }
.cv-tile { border-left: 0.25mm solid ${GUIDE.rule}; } .cv-tile:first-child { border-left: none; }
.cv-tk { background: ${GUIDE.head}; color: #fff; font-weight: 500; font-size: 8pt; padding: 1.4mm 2.6mm; }
.cv-tv { font-size: 18pt; font-weight: 300; line-height: 1.15; padding: 1.4mm 2.6mm 0; } .cv-tv small { font-size: 10pt; color: ${GUIDE.muted}; }
.cv-tile.crit .cv-tv { color: ${GUIDE.failed}; } .cv-tile.warn .cv-tv { color: #d06a10; }
.cv-td { font-size: 7.6pt; color: ${GUIDE.muted}; padding: 0.4mm 2.6mm 1.8mm; } .cv-td b { font-weight: 600; margin-right: 1.6mm; }
.cv-cols { display: grid; grid-template-columns: 1.15fr 1fr; gap: 8mm; }
.cv-steps { display: flex; flex-direction: column; gap: 2mm; }
.cv-step { display: flex; gap: 2.4mm; }
.cv-step .n { flex: none; width: 5mm; height: 5mm; border-radius: 50%; background: ${GUIDE.green}; color: #fff; font-weight: 650; font-size: 7.8pt; display: flex; align-items: center; justify-content: center; text-align: center; }
.cv-step.crit .n { background: ${GUIDE.failed}; } .cv-step.warn .n { background: ${GUIDE.warning}; }
.cv-step b { font-weight: 650; font-size: 8.6pt; } .cv-step p { margin: 0.2mm 0 0; color: #333; font-size: 7.9pt; line-height: 1.33; }
.g-table.sm th, .g-table.sm td { padding: 0.9mm 2mm; font-size: 7.8pt; }
.g-table.fix { table-layout: fixed; } .g-table.fix td { overflow: hidden; } .g-table td.cut { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.g-table td.why { font-size: 7.2pt; line-height: 1.25; }
.g-table.vm { table-layout: fixed; margin-top: 2mm; }
.g-table.vm th, .g-table.vm td { padding: 0.75mm 1.6mm; font-size: 7.3pt; line-height: 1.25; }
.g-table.vm thead { display: table-header-group; }
/* Widths without the cells' padding, which adds 3.2 mm to each: the eleven come to 231 mm of the page's 269. */
.c-n { width: 6mm; } .c-vm { width: 44mm; } .c-job { width: 40mm; } .c-k { width: 11mm; } .c-rp { width: 19mm; } .c-sc { width: 33mm; }
.c-kp { width: 13mm; } .c-lp { width: 19mm; } .c-pc { width: 9mm; } .c-sz { width: 12mm; } .c-st { width: 25mm; }
.g-table.vm tr.grp td { background: ${GUIDE.tealMist}; color: ${GUIDE.dark}; font-size: 7.8pt; padding: 1.1mm 1.6mm; border-color: ${GUIDE.tealPale}; }
.g-table.vm tr.grp { break-after: avoid; }
.g-table.vm tr.crit td { background: #fdf3f2; } .g-table.vm tr.warn td { background: #fff8f0; }
.sub { color: ${GUIDE.muted}; font-size: 6.6pt; }
.st { display: inline-flex; align-items: center; gap: 1.2mm; white-space: nowrap; } .st i { width: 2.4mm; height: 2.4mm; border-radius: 50%; flex: none; }
.st.crit { color: #b8231e; font-weight: 600; } .st.warn { color: #b05608; font-weight: 600; } .st.neutral { color: ${GUIDE.muted}; }
.legend { display: flex; flex-wrap: wrap; gap: 0.6mm 5mm; font-size: 7.2pt; color: ${GUIDE.muted}; }
.legend > span { display: inline-flex; align-items: center; gap: 1.4mm; }
.lead { margin: 0 0 2.4mm; font-size: 8.4pt; color: #333; max-width: 230mm; }
.oc .g-note { margin: 2.4mm 0 0; font-size: 8pt; }
.oc-t { margin-top: 3mm; }
.oc-t .how { margin-left: 3mm; color: ${GUIDE.muted}; font-weight: 400; }
.oc-t td.old { color: ${GUIDE.failed}; font-weight: 600; }
`;
