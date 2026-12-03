const { test } = require('node:test');
const assert = require('node:assert/strict');

const { world, job, configuredJob, answersWorld } = require('./world.cjs');

/* ------------------------------------------------------------------ *
 * Rich messages (Bot API 10.1) in the look of the PDF reports
 *
 * Everything the bot says in rich form is built from one set of pieces —
 * the title with its colour, the line under it, the verdict set off, the
 * sections, the ruled tables and the footer — so the summary, the alerts
 * and the cards read as one family, as the reports do.
 * ------------------------------------------------------------------ */

const CLOCK = { now: new Date('2026-11-12T05:00:00Z'), timezone: 'Asia/Almaty' };

/** Blocks Telegram counts against its 500: rows, paragraphs, items, headings, quotations, folds. */
const blocks = (html) => (html.match(/<(tr|p|li|h[1-6]|blockquote|details|pre|footer)\b/g) ?? []).length;

test('the pieces: figures leave out what has no value, a table counts what it leaves out', () => {
  const { facts, grid, fold, footer } = require('../dist/telegram/rich');

  assert.equal(facts([['Запуск', undefined], ['Шёл', '']]), '');
  assert.equal(
    facts([['Запуск', 'вчера в 22:00'], ['Шёл', undefined]]),
    '<table bordered compact><tr><td>Запуск</td><td align="right"><b>вчера в 22:00</b></td></tr></table>',
  );

  const rows = Array.from({ length: 205 }, (_, at) => [`job ${at}`, 'ok']);
  const table = grid(['Задание', 'Итог'], [...rows.slice(0, 1), ['<i>reason under it</i>'], ...rows.slice(1)]);
  assert.match(table, /^<table bordered striped compact><tr><th>Задание<\/th><th>Итог<\/th><\/tr><tr><td>job 0<\/td><td>ok<\/td><\/tr>/);
  assert.match(table, /<tr><td colspan="2"><i>reason under it<\/i><\/td><\/tr>/, 'a row of one cell spans the table');
  assert.equal((table.match(/<tr><td/g) ?? []).length, 200);
  assert.match(table, /<p><i>…и ещё 6<\/i><\/p>$/);
  assert.equal(grid(['a'], []), '', 'nothing to list is nothing');

  assert.equal(fold('⚙️ Настройки', ''), '', 'an empty fold is left out');
  assert.match(fold('⚙️ Настройки', '<p>x</p>'), /^<details><summary>⚙️ Настройки<\/summary><p>x<\/p><\/details>$/);

  const last = footer('карточка задания', CLOCK);
  assert.match(last, /^<footer>Veeam Backup &amp; Replication · карточка задания · <tg-time unix="1794459600" format="dt">12\.11, 10:00:00<\/tg-time><\/footer>$/);
});

test('an answer about one of several servers names it on the line under its title, and on its picture', () => {
  const { aboutServerHtml, aboutServerRich, head, richMessage } = require('../dist/telegram/rich');

  const card = `${head('🔴', 'OPS_SQL', ['<b>Ошибка</b>', 'бэкап ВМ'])}\n<p>rest</p>`;
  assert.equal(aboutServerHtml(card, 'veeam<02>'), '<h2>🔴 OPS_SQL</h2>\n<p><b>Ошибка</b> · бэкап ВМ · 🖥 veeam&lt;02&gt;</p>\n<p>rest</p>');
  assert.equal(aboutServerHtml('<p>bare</p>', 'veeam02'), '<p>🖥 veeam02</p>\n<p>bare</p>');

  const rich = richMessage({ icon: '🔴', title: 'OPS_SQL', tone: 'crit', status: 'Ошибка', meta: ['бэкап ВМ'], what: 'карточка задания', language: 'ru' }, [], CLOCK);
  const named = aboutServerRich(rich, 'veeam<02>');
  assert.match(named.html, /^<h2>🔴 OPS_SQL<\/h2>\n<p><b>Ошибка<\/b> · бэкап ВМ · 🖥 veeam&lt;02&gt;<\/p>/);
  assert.deepEqual(named.pictured.banner.meta, ['бэкап ВМ', 'veeam&lt;02&gt;']);
  assert.equal(named.pictured.html, rich.pictured.html, 'the line under the title is on the picture');
});

/* ------------------------------------------------------------------ *
 * Events
 * ------------------------------------------------------------------ */

test('every event has a rich form: its title with its colour, the verdict in a word, its figures, its body', () => {
  const { renderRichEvent } = require('../dist/telegram/rich');

  const rich = renderRichEvent(
    {
      kind: 'repository',
      severity: 'warning',
      title: 'BKP07 <low> on space',
      fields: [['Free', '8.8 TiB'], ['Empty', ''], ['Used', '91%']],
      body: 'line one\nline <two>',
    },
    CLOCK,
  ).html;

  assert.match(rich, /^<h2>🟡 BKP07 &lt;low&gt; on space<\/h2>\n<p><b>Warning<\/b><\/p>\n/);
  assert.match(rich, /<table bordered compact><tr><td>Free<\/td><td align="right"><b>8\.8 TiB<\/b><\/td><\/tr><tr><td>Used<\/td>/);
  assert.doesNotMatch(rich, /Empty/);
  assert.match(rich, /<pre>line one\nline &lt;two&gt;<\/pre>/);
  assert.match(rich, /<footer>Veeam Backup &amp; Replication · repository · <tg-time /);
});

test('an event laid out by its raiser says its facts under the title, its verdict set off and its own body, not its lines again', () => {
  const { renderRichEvent } = require('../dist/telegram/rich');

  const rich = renderRichEvent(
    {
      kind: 'job',
      severity: 'critical',
      title: 'veeam01 · OPS_SQL — failed',
      lines: ['<i>VM backup · ran 42 min</i>', '', '❌ <b>sql01</b> — gone'],
      richMeta: ['VM backup · ran 42 min'],
      richVerdict: '🔁 Veeam will retry ≈ today at 03:54 (retry 1).',
      richBody: '<h3>Machines</h3>',
    },
    CLOCK,
  ).html;

  assert.match(rich, /^<h2>🔴 veeam01 · OPS_SQL — failed<\/h2>\n<p><b>Critical<\/b> · VM backup · ran 42 min<\/p>\n<blockquote>🔁 Veeam will retry/);
  assert.match(rich, /<h3>Machines<\/h3>\n<footer>Veeam Backup &amp; Replication · job alert · /);
  assert.doesNotMatch(rich, /sql01/, 'the plain lines are not said twice');
});

test('a failed job alert lists its machines as a table, failed first, the rest counted', () => {
  const { machinesRich } = require('../dist/monitor/job-alerts');
  const objects = [
    ...Array.from({ length: 22 }, (_, at) => ({ name: `vm${at}`, result: 'failed', message: at === 0 ? 'Disk <0> gone' : undefined })),
    { name: 'web01', result: 'warning', message: 'CBT reset' },
    { name: 'ok01', result: 'success' },
    { name: 'ok02', result: 'success' },
  ];

  const rich = machinesRich(objects);

  assert.match(rich, /^<h3>Machines<\/h3>\n<table bordered striped compact><tr><th>Machine<\/th><th>What Veeam said<\/th><\/tr><tr><td>❌ <b>vm0<\/b><\/td><td>Disk &lt;0&gt; gone<\/td><\/tr><tr><td>❌ <b>vm1<\/b><\/td><td>—<\/td><\/tr>/);
  assert.equal((rich.match(/❌ <b>vm/g) ?? []).length, 20);
  assert.match(rich, /<td colspan="2"><i>… and 2 more failed<\/i><\/td>/);
  assert.match(rich, /⚠️ <b>web01<\/b><\/td><td>CBT reset/);
  assert.match(rich, /<td colspan="2">✅ 2 other machines — no errors<\/td>/);

  assert.equal(machinesRich([], 'Processing APPDB1 <x>'), '<p>Processing APPDB1 &lt;x&gt;</p>', 'the session message, where Veeam named no machine');
  assert.equal(machinesRich([]), '');
});

test('alerts go as rich messages too, and as plain text where Telegram refuses one', async () => {
  const sent = async (handlers) => {
    const w = world({ TELEGRAM_RICH_MESSAGES: 'true' }, handlers);
    await w.service.notify({ kind: 'job', severity: 'critical', subject: 'OPS_SQL', title: 'OPS_SQL — failed', lines: ['x'] });
    return w;
  };

  const taken = await sent();
  const [rich] = taken.api.of('sendRichMessage');
  assert.ok(rich.message_thread_id > 0, 'to its topic');
  assert.match(rich.rich_message.html, /^<h2>🔴 OPS_SQL — failed<\/h2>/);
  assert.equal(taken.api.sent().length, 0);

  const refused = await sent({ sendRichMessage: () => ({ ok: false, error_code: 400, description: 'Bad Request: method not found' }) });
  assert.match(refused.api.sent()[0].text, /OPS_SQL — failed/);
});

/* ------------------------------------------------------------------ *
 * The Summary
 * ------------------------------------------------------------------ */

const richSummary = () => {
  const { summarise, digestEvent } = require('../dist/estate/digest');
  const { jobOf } = require('../dist/veeam/estate');
  const jobs = [
    { id: '1', name: 'Old', status: 'Stopped', lastResult: 'Failed', lastRun: '2026-09-16T10:03:45+05:00' },
    { id: '2', name: 'Nightly <SQL> & co', status: 'Stopped', lastResult: 'Failed', lastRun: '2026-11-11T23:49:35+05:00', nextRun: '2026-11-12T21:00:00+05:00' },
    { id: '3', name: 'Warned', status: 'Stopped', lastResult: 'Warning', lastRun: '2026-11-10T19:00:23+05:00', nextRun: '2026-11-13T19:00:00+05:00' },
    { id: '4', name: 'Files', status: 'Stopped', lastResult: 'Success', nextRun: '2026-11-13T19:00:00+05:00' },
  ].map(jobOf);
  return digestEvent(summarise(jobs, new Set()), CLOCK);
};

test('the rich summary: its verdict set off, its figures, the jobs not well, the ones with no next run folded', () => {
  const { renderRichEvent } = require('../dist/telegram/rich');

  const rich = renderRichEvent(richSummary(), CLOCK).html;

  assert.match(rich, /^<h2>🔴 Veeam: сводка по заданиям<\/h2>\n<p><b>Критично<\/b><\/p>\n/);
  assert.match(rich, /<blockquote>🔴 <b>Критично:<\/b> 2 задания с ошибкой, 1 с предупреждением\.<\/blockquote>/);
  assert.match(rich, /<table bordered compact><tr><td>Всего заданий<\/td><td align="right"><b>4<\/b><\/td><\/tr>/);
  assert.match(rich, /<tr><td>С ошибкой<\/td><td align="right"><b>2<\/b><\/td><\/tr>/);
  // The ones with a next run first, each with the day it last ran, the name escaped.
  assert.match(rich, /<h3>Не в порядке<\/h3>\n<table bordered striped compact><tr><th>Задание<\/th><th>Последний запуск<\/th><\/tr><tr><td>🔴 Nightly &lt;SQL&gt; &amp; co<\/td><td>11\.11<\/td><\/tr><tr><td>🟡 Warned<\/td><td>10\.11<\/td><\/tr><\/table>/);
  // The one with none folded away, counted on its fold.
  assert.match(rich, /<details><summary>Следующего запуска нет — 1<\/summary><table bordered striped compact>.*🔴 Old<\/td><td>16\.09<\/td>.*<\/details>\n<footer>Veeam Backup &amp; Replication · сводка по заданиям · /s);
});

test('a rich summary of a server where all is well says so, and lists nothing', () => {
  const { summarise, digestEvent } = require('../dist/estate/digest');
  const { renderRichEvent } = require('../dist/telegram/rich');
  const { jobOf } = require('../dist/veeam/estate');

  const rich = renderRichEvent(digestEvent(summarise([jobOf({ id: '1', name: 'Files', status: 'Stopped', lastResult: 'Success' })], new Set())), CLOCK).html;

  assert.match(rich, /^<h2>🟢 /);
  assert.match(rich, /<blockquote>🟢 <b>Норма:<\/b> все задания в порядке\.<\/blockquote>/);
  assert.doesNotMatch(rich, /Не в порядке|<details>|<pre>/);
});

test('a rich summary lists 200 jobs and counts the rest, inside what a rich message holds', () => {
  const { summarise, digestEvent } = require('../dist/estate/digest');
  const { renderRichEvent } = require('../dist/telegram/rich');
  const { jobOf } = require('../dist/veeam/estate');
  const jobs = Array.from({ length: 250 }, (_, at) =>
    jobOf({ id: String(at), name: `CUST_${String(at).padStart(3, '0')}`, status: 'Stopped', lastResult: 'Failed', nextRun: '2026-11-13T19:00:00+05:00' }));

  const rich = renderRichEvent(digestEvent(summarise(jobs, new Set())), CLOCK).html;

  assert.equal((rich.match(/<tr><td>🔴 CUST_/g) ?? []).length, 200);
  assert.match(rich, /<p><i>…и ещё 50<\/i><\/p>/);
  assert.ok(rich.length < 32_768);
  assert.ok(blocks(rich) < 500, `${blocks(rich)} blocks`);
});

/* ------------------------------------------------------------------ *
 * The Job card
 * ------------------------------------------------------------------ */

test('the rich Job card: the job and its result, the verdict set off, the machine that failed, the settings folded', async () => {
  const answer = await configuredJob().answers.describeJob('APP_DB1');
  const rich = answer.rich.html;

  assert.match(rich, /^<h2>🔴 OPS_ERP_APP_DB1<\/h2>\n<p><b>Ошибка<\/b> · бэкап ВМ · 1 объект<\/p>\n<blockquote>🔴 <b>Ошибка:<\/b> не прошла 1 машина<\/blockquote>/);
  assert.match(rich, /<h3>Коротко<\/h3>\n<table bordered compact><tr><td>Запуск<\/td><td align="right"><b>16\.09, 03:44:58/);
  assert.doesNotMatch(rich, /Последний результат/, 'the result is said once, above');
  assert.match(rich, /<h3>Что не прошло<\/h3>\n<table bordered striped compact><tr><th>Машина<\/th><th>Что сказал Veeam<\/th><\/tr><tr><td>🔴 <b>APPDB1-T3Q4<\/b><\/td><td>Virtual Machine APPDB1-T3Q4 is unavailable/);
  assert.match(rich, /<details><summary>⚙️ Настройки<\/summary><table bordered compact><tr><td>Расписание<\/td><td align="right"><b>пн, ср, пт в 03:12<\/b>/);
  assert.match(rich, /<details><summary>💻 Машины \(1\)<\/summary><table bordered striped compact><tr><th>Машина<\/th><th>Размер<\/th><th>Хост<\/th><\/tr><tr><td>APPDB1-T3Q4<\/td><td>3,9 TB<\/td><td>192\.0\.2\.194<\/td><\/tr>/);
  assert.match(rich, /<footer>Veeam Backup &amp; Replication · карточка задания · <tg-time /);
  assert.ok(blocks(rich) < 500 && rich.length < 32_768);
});

test('a rich Job card says the chain and the points, and the reason Veeam gave where it named no machine', async () => {
  const { renderRichJobCard } = require('../dist/estate/job-card');
  const now = Date.UTC(2026, 9, 1, 7);
  const at = (day) => Date.UTC(2026, 8, day, 20);
  const card = renderRichJobCard(
    {
      name: 'ESBTST', type: 'Backup', disabled: false, lastResult: 'success',
      sessions: [], sessionsCut: false, retryWindowMs: 0, failedObjects: [], machines: [], excluded: 0, cadenceDays: 1,
      depth: { runs: 11, points: 43, machines: 4, oldest: at(19), newest: now, chain: { fulls: 2, lastFull: at(26), sinceFull: 4 } },
    },
    { now: new Date(now), timezone: 'UTC' },
  ).html;
  assert.match(card, /^<h2>🟢 ESBTST<\/h2>\n<p><b>Успешно<\/b> · бэкап ВМ<\/p>\n<h3>Коротко<\/h3>/);
  assert.doesNotMatch(card, /<blockquote>/, 'nothing to set off on a job that is fine');
  assert.match(card, /<h3>Точки восстановления<\/h3>\n<table bordered compact><tr><td>Запусков в хранении<\/td><td align="right"><b>11<\/b>/);
  assert.match(card, /<tr><td>Цепочка<\/td><td align="right"><b>Full 26\.09 \+ 4 инкр\./);

  const plain = answersWorld({}, [job('1', 'SQL Daily', 'Failed')]);
  const rich = (await plain.answers.describeJob('SQL')).rich.html;
  assert.match(rich, /<blockquote>🔴 <b>Ошибка:<\/b> Agent failed to process method/);
  assert.doesNotMatch(rich, /Что не прошло/);
});

test('a running job says so first, with how far it has got', () => {
  const { renderRichJobCard } = require('../dist/estate/job-card');
  const now = Date.UTC(2026, 9, 1, 7);
  const card = renderRichJobCard(
    {
      name: 'NIGHTLY', type: 'Backup', disabled: true, lastResult: 'none', objects: 3,
      sessions: [{ id: 's1', startedAt: new Date(now - 2 * 3600e3).toISOString(), percent: 45 }],
      sessionsCut: false, retryWindowMs: 0, failedObjects: [], machines: [], excluded: 0,
    },
    { now: new Date(now), timezone: 'UTC' },
  ).html;
  assert.match(card, /^<h2>▶️ NIGHTLY<\/h2>\n<p><b>Выполняется<\/b> · бэкап ВМ · 3 объекта · ⚠️ выключено в Veeam<\/p>\n<blockquote>▶️ <b>Выполняется сейчас<\/b> — 45% · начато 2 ч назад<\/blockquote>/);
  assert.doesNotMatch(card, /<blockquote>⚪/, 'a run with no result yet has no verdict to set off');
});

/* ------------------------------------------------------------------ *
 * The picture: the opening drawn as the PDF's first page
 *
 * Telegram writes a rich message's text in its own colours; the picture is
 * where Veeam's are. Under the title the message carries its opening drawn
 * — the green band and the logo, the verdict in its colour, «Коротко» as
 * tiles — and says in text only what the picture has no room for.
 * ------------------------------------------------------------------ */

const opening = (more = {}) => ({
  icon: '🔴',
  title: 'OPS_SQL',
  tone: 'crit',
  status: 'Ошибка',
  meta: ['бэкап ВМ', '⚠️ выключено в Veeam'],
  verdicts: ['🔴 <b>Ошибка:</b> не прошла 1 машина'],
  facts: [['Запуск', 'вчера'], ['Пусто', undefined], ['Шёл', '8 мин'], ['A', '1'], ['B', '2'], ['C', '3'], ['Шестой', '6']],
  factsTitle: 'Коротко',
  what: 'карточка задания',
  language: 'ru',
  ...more,
});

test('a pictured message has the title, the picture under it, and of the opening only what the picture has no room for', () => {
  const { richMessage, PICTURE } = require('../dist/telegram/rich');

  const rich = richMessage(opening(), ['<h3>Что не прошло</h3>'], CLOCK);

  // The text: everything, as before.
  assert.match(rich.html, /^<h2>🔴 OPS_SQL<\/h2>\n<p><b>Ошибка<\/b> · бэкап ВМ · ⚠️ выключено в Veeam<\/p>\n<blockquote>🔴 <b>Ошибка:<\/b> не прошла 1 машина<\/blockquote>\n<h3>Коротко<\/h3>\n<table bordered compact>/);
  // The pictured: the title for the notification, the picture, the sixth figure, the rest.
  assert.equal(PICTURE, '<img src="tg://photo?id=veeam"/>');
  assert.match(
    rich.pictured.html,
    /^<h2>🔴 OPS_SQL<\/h2>\n<img src="tg:\/\/photo\?id=veeam"\/>\n<table bordered compact><tr><td>Шестой<\/td><td align="right"><b>6<\/b><\/td><\/tr><\/table>\n<h3>Что не прошло<\/h3>\n<footer>/,
  );
  assert.doesNotMatch(rich.pictured.html, /blockquote|Коротко|бэкап ВМ/, 'what the picture says is not said again');

  const { banner } = rich.pictured;
  assert.equal(banner.title, 'OPS_SQL');
  assert.equal(banner.tone, 'crit');
  assert.equal(banner.status, 'Ошибка');
  assert.deepEqual(banner.meta, ['бэкап ВМ', '⚠️ выключено в Veeam']);
  assert.equal(banner.verdict, '🔴 <b>Ошибка:</b> не прошла 1 машина');
  assert.deepEqual(banner.figures, [['Запуск', 'вчера'], ['Шёл', '8 мин'], ['A', '1'], ['B', '2'], ['C', '3']], 'five tiles, the empty one left out');
  assert.equal(banner.at, CLOCK.now.getTime());
  assert.equal(banner.timezone, 'Asia/Almaty');
});

test('a verdict longer than the picture holds is said under it too', () => {
  const { richMessage } = require('../dist/telegram/rich');
  const long = `🔴 <b>Ошибка:</b> ${'Unable to allocate processing resources. '.repeat(5)}`;

  const rich = richMessage(opening({ verdicts: [long], facts: [] }), [], CLOCK);

  assert.match(rich.pictured.html, /^<h2>🔴 OPS_SQL<\/h2>\n<img [^>]+>\n<blockquote>🔴 <b>Ошибка:<\/b> Unable/);
});

test('a figure too long for a tile stays in the text, where it can be read whole', () => {
  const { richMessage } = require('../dist/telegram/rich');
  const error = 'connect ETIMEDOUT 192.0.2.10:9419 after three attempts over a minute';

  const rich = richMessage(opening({ facts: [['Server', 'veeam01'], ['Error', error], ['Run', 'today']] }), [], CLOCK);

  assert.deepEqual(rich.pictured.banner.figures, [['Server', 'veeam01'], ['Run', 'today']]);
  assert.match(rich.pictured.html, /<tr><td>Error<\/td><td align="right"><b>connect ETIMEDOUT/);
});

test('the picture is drawn as the PDF\'s first page: the band, the title, the verdict in its colour, «Коротко» as tiles, the foot', () => {
  const { bannerPage, bannerHeight, withoutEmoji } = require('../dist/estate/banner');
  const { richMessage } = require('../dist/telegram/rich');
  const { banner } = richMessage(
    opening({ title: 'OPS_<SQL>', facts: [['Точки', '36 запусков · новейшая 02.12 01:00'], ['Шёл', '8 мин']] }),
    [],
    CLOCK,
  ).pictured;

  const page = bannerPage(banner);

  assert.match(page, /Content-Security-Policy" content="default-src 'none'/, 'it fetches nothing, as every report');
  assert.match(page, /<div class="g-band">.*class="veeam-logo".*Backup &amp; Replication · карточка задания/s);
  assert.match(page, /<div class="kicker">карточка задания<\/div>/);
  assert.match(page, /<h1 style="font-size:\d+px">OPS_<wbr>&lt;SQL&gt;<\/h1>/);
  assert.match(page, /<span class="state"><svg class="mk"[^>]*><circle[^>]*fill="#e8403a"/, 'the mark in the colour of a failure');
  assert.match(page, /Ошибка<\/span><span>бэкап ВМ<\/span><span>выключено в Veeam<\/span>/, 'no emoji: the picture has the colour itself');
  assert.match(page, /<div class="note" style="border-left-color:#e8403a;background:#fdeceb"><b>Ошибка:<\/b> не прошла 1 машина<\/div>/);
  assert.match(page, /<th>Точки<\/th><th>Шёл<\/th><\/tr><tr><td><div class="v">36 запусков<\/div><div class="n">новейшая 02\.12 01:00<\/div><\/td><td><div class="v">8 мин<\/div><\/td>/);
  assert.match(page, /<div class="foot">Veeam Backup &amp; Replication \| карточка задания \| 12\.11\.2026 10:00<\/div>/);

  // A title that says what the message is goes without the line over it.
  const digest = bannerPage({ ...banner, title: 'Veeam: сводка по заданиям', what: 'сводка по заданиям' });
  assert.doesNotMatch(digest, /class="kicker"/);

  // Taller for what it holds; the foot keeps to the bottom of what is left.
  const bare = { ...banner, verdict: undefined, figures: [] };
  assert.ok(bannerHeight(bare) < bannerHeight({ ...bare, verdict: 'x' }));
  assert.ok(bannerHeight({ ...bare, verdict: 'x' }) < bannerHeight({ ...bare, verdict: 'x '.repeat(200) }));
  assert.ok(bannerHeight(bare) < bannerHeight(banner));

  assert.equal(withoutEmoji('🔴 <b>Критично:</b> 2 задания'), '<b>Критично:</b> 2 задания');
  assert.equal(withoutEmoji('▶️ <b>Выполняется</b> · ⚠️ выключено'), '<b>Выполняется</b> · выключено');
});

test('a running job is drawn in the Guide\'s blue, a job that is well in Veeam\'s green', () => {
  const { bannerPage } = require('../dist/estate/banner');
  const base = { what: 'карточка задания', title: 'NIGHTLY', status: 'x', meta: [], figures: [], at: CLOCK.now.getTime(), timezone: 'UTC', language: 'ru', verdict: 'v' };

  assert.match(bannerPage({ ...base, tone: 'run' }), /class="note" style="border-left-color:#00a7e2/);
  assert.match(bannerPage({ ...base, tone: 'ok' }), /class="note" style="border-left-color:#00b336/);
  assert.match(bannerPage({ ...base, tone: 'warn' }), /class="note" style="border-left-color:#fe8a25/);
});

test('the summary, the alert and the card each carry a picture', async () => {
  const { renderRichEvent } = require('../dist/telegram/rich');

  const summary = renderRichEvent(richSummary(), CLOCK).pictured;
  assert.deepEqual(summary.banner.figures.map(([label]) => label), ['Всего заданий', 'Успешно', 'С предупреждением', 'С ошибкой', 'Выполняются']);
  assert.equal(summary.banner.tone, 'crit');
  assert.match(summary.html, /^<h2>🔴 Veeam: сводка по заданиям<\/h2>\n<img [^>]+>\n<h3>Не в порядке<\/h3>/);

  const { machineFigures } = require('../dist/monitor/job-alerts');
  assert.deepEqual(machineFigures([{ result: 'failed' }, { result: 'warning' }, { result: 'success' }, { result: 'success' }]), [
    ['Failed', 1],
    ['Warnings', 1],
    ['No errors', 2],
  ]);
  const alert = renderRichEvent({ kind: 'job', severity: 'critical', title: 'OPS_SQL — failed', lines: ['x'], richFacts: [['Failed', 1]], richBody: '' }, CLOCK);
  assert.deepEqual(alert.pictured.banner.figures, [['Failed', '1']]);
  assert.equal(alert.pictured.banner.language, 'en');
  assert.match(alert.html, /<tr><td>Failed<\/td><td align="right"><b>1<\/b>/, 'and the text counts them where no picture goes');

  const card = (await configuredJob().answers.describeJob('APP_DB1')).rich.pictured;
  assert.equal(card.banner.title, 'OPS_ERP_APP_DB1');
  assert.equal(card.banner.status, 'Ошибка');
  assert.match(card.html, /^<h2>🔴 OPS_ERP_APP_DB1<\/h2>\n<img [^>]+>\n<h3>Что не прошло<\/h3>/);
});

/* ------------------------------------------------------------------ *
 * Sending the picture
 * ------------------------------------------------------------------ */

const ALERT = { kind: 'job', severity: 'critical', subject: 'OPS_SQL', title: 'OPS_SQL — failed', lines: ['x'], richBody: '<p>body</p>' };

test('a rich message goes up with its picture, placed by its name', async () => {
  const w = world({ TELEGRAM_RICH_MESSAGES: 'true' });
  const drawn = [];
  w.transport.paintWith(async (banner) => {
    drawn.push(banner.title);
    return Buffer.from('PNG');
  });

  await w.service.notify(ALERT);

  const [rich] = w.api.of('sendRichMessage');
  assert.match(rich.rich_message.html, /^<h2>🔴 OPS_SQL — failed<\/h2>\n<img src="tg:\/\/photo\?id=veeam"\/>\n<p>body<\/p>/);
  assert.deepEqual(rich.rich_message.media, [{ id: 'veeam', media: { type: 'photo', media: 'attach://veeam' } }]);
  assert.equal(rich.veeam.filename, 'veeam.png');
  assert.equal(String(rich.veeam.content), 'PNG');
  assert.deepEqual(drawn, ['OPS_SQL — failed']);
});

test('a picture that could not be drawn, or that Telegram refused, leaves the message as it was', async () => {
  const failing = world({ TELEGRAM_RICH_MESSAGES: 'true' });
  failing.transport.paintWith(async () => {
    throw new Error('no browser');
  });
  await failing.service.notify(ALERT);
  const [unpainted] = failing.api.of('sendRichMessage');
  assert.match(unpainted.rich_message.html, /^<h2>🔴 OPS_SQL — failed<\/h2>\n<p><b>Critical<\/b><\/p>/);
  assert.equal(unpainted.rich_message.media, undefined);
  assert.equal(unpainted.veeam, undefined);

  const refusing = world({ TELEGRAM_RICH_MESSAGES: 'true' }, {
    sendRichMessage: (payload) => (payload.rich_message.media ? { ok: false, error_code: 400, description: 'Bad Request: MEDIA_INVALID' } : undefined),
  });
  refusing.transport.paintWith(async () => Buffer.from('PNG'));
  await refusing.service.notify(ALERT);
  const [pictured, plain] = refusing.api.of('sendRichMessage');
  assert.ok(pictured.rich_message.media);
  assert.equal(plain.rich_message.media, undefined);
  assert.match(plain.rich_message.html, /<p><b>Critical<\/b><\/p>/);
  assert.equal(refusing.api.sent().length, 0, 'still a rich message');
});

test('with pictures off, nothing is drawn', async () => {
  const w = world({ TELEGRAM_RICH_MESSAGES: 'true', TELEGRAM_RICH_PICTURES: 'false' });
  let drawn = 0;
  w.transport.paintWith(async () => {
    drawn += 1;
    return Buffer.from('PNG');
  });

  await w.service.notify(ALERT);

  assert.equal(drawn, 0);
  assert.equal(w.api.of('sendRichMessage')[0].rich_message.media, undefined);
});

test('the picture is drawn by the browser that prints the reports, in the same line, at its size', async () => {
  const { ReportPrinter } = require('../dist/estate/report-printer');
  const { writeFile } = require('fs/promises');
  const calls = [];
  const printer = new ReportPrinter({ getOrThrow: () => ({ browser: '' }) }, async (page, out, dir, shot) => {
    calls.push(shot ? `shot ${shot.width}x${shot.height}` : 'print');
    await writeFile(out, shot ? 'PNG' : '%PDF');
  });

  const [pdf, png] = await Promise.all([printer.print('<p>report</p>'), printer.shoot('<p>picture</p>', { width: 1200, height: 640 })]);

  assert.equal(String(pdf), '%PDF');
  assert.equal(String(png), 'PNG');
  assert.deepEqual(calls, ['print', 'shot 1200x640'], 'one browser at a time');
});

test('the estate hands the transport its painter where pictures are on, and none where they are off', () => {
  const { BannerPainter } = require('../dist/estate/banner');
  const painted = (telegram) => {
    let painter;
    const config = { getOrThrow: () => telegram };
    new BannerPainter(config, {}, { paintWith: (given) => (painter = given) }).onModuleInit();
    return painter;
  };

  assert.equal(typeof painted({ richMessages: true, richPictures: true }), 'function');
  assert.equal(painted({ richMessages: true, richPictures: false }), undefined);
  assert.equal(painted({ richMessages: false, richPictures: true }), undefined);
});
