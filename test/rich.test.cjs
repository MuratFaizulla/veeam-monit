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

test('an answer about one of several servers names it on the line under its title', () => {
  const { aboutServerRich, head } = require('../dist/telegram/rich');

  const card = `${head('🔴', 'OPS_SQL', ['<b>Ошибка</b>', 'бэкап ВМ'])}\n<p>rest</p>`;
  assert.equal(aboutServerRich(card, 'veeam<02>'), '<h2>🔴 OPS_SQL</h2>\n<p><b>Ошибка</b> · бэкап ВМ · 🖥 veeam&lt;02&gt;</p>\n<p>rest</p>');
  assert.equal(aboutServerRich('<p>bare</p>', 'veeam02'), '<p>🖥 veeam02</p>\n<p>bare</p>');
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
  );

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
  );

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

  const rich = renderRichEvent(richSummary(), CLOCK);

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

  const rich = renderRichEvent(digestEvent(summarise([jobOf({ id: '1', name: 'Files', status: 'Stopped', lastResult: 'Success' })], new Set())), CLOCK);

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

  const rich = renderRichEvent(digestEvent(summarise(jobs, new Set())), CLOCK);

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
  const rich = answer.rich;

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
  );
  assert.match(card, /^<h2>🟢 ESBTST<\/h2>\n<p><b>Успешно<\/b> · бэкап ВМ<\/p>\n<h3>Коротко<\/h3>/);
  assert.doesNotMatch(card, /<blockquote>/, 'nothing to set off on a job that is fine');
  assert.match(card, /<h3>Точки восстановления<\/h3>\n<table bordered compact><tr><td>Запусков в хранении<\/td><td align="right"><b>11<\/b>/);
  assert.match(card, /<tr><td>Цепочка<\/td><td align="right"><b>Full 26\.09 \+ 4 инкр\./);

  const plain = answersWorld({}, [job('1', 'SQL Daily', 'Failed')]);
  const rich = (await plain.answers.describeJob('SQL')).rich;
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
  );
  assert.match(card, /^<h2>▶️ NIGHTLY<\/h2>\n<p><b>Выполняется<\/b> · бэкап ВМ · 3 объекта · ⚠️ выключено в Veeam<\/p>\n<blockquote>▶️ <b>Выполняется сейчас<\/b> — 45% · начато 2 ч назад<\/blockquote>/);
  assert.doesNotMatch(card, /<blockquote>⚪/, 'a run with no result yet has no verdict to set off');
});
