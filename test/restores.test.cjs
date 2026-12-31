const { test } = require('node:test');
const assert = require('node:assert/strict');
const { monitorWorld, job } = require('./world.cjs');

/* ------------------------------------------------------------------ *
 * Restores: what somebody brings back out of a backup, by hand
 *
 * No job owns a restore, so the job alerts never saw one: a restore that
 * failed was first heard of from the person who started it.
 * ------------------------------------------------------------------ */

const MINUTE = 60_000;

/** A session as Veeam lists it, begun `ago` ms before now. */
const restoreSession = (id, sessionType, name, ago, { state = 'Working', result = 'None', took, canceled = false } = {}) => {
  const created = Date.now() - ago;
  return {
    id,
    name,
    sessionType,
    jobId: `${id}-job`,
    state,
    creationTime: new Date(created).toISOString(),
    endTime: took === undefined ? null : new Date(created + took).toISOString(),
    result: { result, message: result, isCanceled: canceled },
  };
};

/** A log as Veeam answers it. */
const logOf = (...records) => ({ records: records.map(([status, title]) => ({ status, title })) });

/** What an entire VM restore writes, as a VBR 12.3 wrote it, names invented. */
const VM_RESTORE_LOG = logOf(
  ['Succeeded', 'Starting restore job'],
  ['Succeeded', 'Restoring from REPO_SSD_01'],
  ['Succeeded', 'Processing ops-db-01-Ab3x'],
  ['Succeeded', '5 files to restore (320 GB)'],
  ['Succeeded', 'Restoring [DS_RESTORE_01] ops-db-01_restoretest/ops-db-01_restoretest.vmx'],
  ['Succeeded', 'Registering restored VM on host: esx01.example.com, pool: Resources, folder: vm, storage: DS_RESTORE_01'],
  ['Succeeded', 'Restoring Hard disk 1 (320 GB) : 14,4 GB restored at 241 MB/s  [hotadd]'],
  ['Succeeded', 'Restore completed successfully'],
);

test('a restore is a session of a restore type: the machine, its kind, and how it ended', () => {
  const { restoresOf } = require('../dist/estate/restores');
  const { sessionOf } = require('../dist/veeam/estate');
  const restores = restoresOf(
    [
      restoreSession('r1', 'RestoreVm', 'ops-db-01-Ab3x', 30 * MINUTE, { state: 'Stopped', result: 'Success', took: 20 * MINUTE }),
      restoreSession('r2', 'LinuxFileLevelRestore', 'FLR_[ops-app-02-Cd4y]', 10 * MINUTE),
      restoreSession('r3', 'RestoreVm', 'ops-db-02-Ef5z', 5 * MINUTE, { state: 'Stopped', result: 'Failed', took: MINUTE, canceled: true }),
      restoreSession('b1', 'BackupJob', 'OPS_Exchange', 5 * MINUTE),
      restoreSession('m1', 'MalwareDetection', 'Malware Detection', 5 * MINUTE),
    ].map(sessionOf),
  );

  assert.deepEqual(
    restores.map(({ id, name, kind, result, canceled }) => ({ id, name, kind, result, canceled })),
    [
      { id: 'r1', name: 'ops-db-01-Ab3x', kind: 'Entire VM restore', result: 'success', canceled: false },
      { id: 'r2', name: 'ops-app-02-Cd4y', kind: 'File-level restore (Linux)', result: undefined, canceled: false },
      { id: 'r3', name: 'ops-db-02-Ef5z', kind: 'Entire VM restore', result: 'failed', canceled: true },
    ],
    'a backup job and a malware scan are not restores; FLR_[machine] is the machine',
  );
  assert.equal(restores[0].endedAt - restores[0].startedAt, 20 * MINUTE);
  assert.equal(restores[1].endedAt, undefined, 'one still going has not ended');
});

test('a restore log says where it came from, where it went, how much and why it failed', () => {
  const { restoreDetailsOf } = require('../dist/estate/restores');

  assert.deepEqual(restoreDetailsOf(VM_RESTORE_LOG.records), {
    from: 'REPO_SSD_01',
    host: 'esx01.example.com',
    datastore: 'DS_RESTORE_01',
    restoredAs: 'ops-db-01_restoretest',
    size: '320 GB',
    speed: '241 MB/s [hotadd]',
    errors: [],
  });

  const instant = logOf(
    ['Succeeded', 'Starting ops-cab-02_rest recovery'],
    ['Succeeded', 'Connecting to host esx02.example.com'],
    ['Succeeded', 'Restoring from REPO_7K_03'],
    ['Succeeded', 'Powering on VM'],
  );
  assert.deepEqual(restoreDetailsOf(instant.records), {
    from: 'REPO_7K_03', host: 'esx02.example.com', restoredAs: 'ops-cab-02_rest', errors: [],
  });

  const linux = logOf(
    ['Succeeded', 'Multi-OS file level restore started'],
    ['Succeeded', 'Restoring from REPO_7K_03'],
    ['Failed', 'Failed to retrieve FLR appliance IP address Error: Timed out waiting for FLR helper appliance to respond.\n 1. Appliance is configured to run on different network'],
    ['Failed', 'Failed to mount restore point.'],
  );
  assert.deepEqual(restoreDetailsOf(linux.records).errors, [
    'Failed to retrieve FLR appliance IP address Error: Timed out waiting for FLR helper appliance to respond.',
    'Failed to mount restore point.',
  ]);
});

/** A world whose server lists `sessions()` and answers each restore's log from `logs`. */
const restoringWorld = (sessions, logs = {}) =>
  monitorWorld({}, [job('1', 'OPS_Exchange', 'Success')], {
    '/api/v1/sessions': (req) => ({
      data: req.params?.createdAfterFilter ? sessions() : [],
    }),
    ...Object.fromEntries(Object.entries(logs).map(([id, log]) => [`/api/v1/sessions/${id}/logs`, log])),
  });

const restoreMessages = (w) => w.api.sent().filter((m) => /Restore /.test(m.text)).map((m) => m.text);

test('a restore is said when it starts and when it ends, once each, and a restart does not say the old ones again', async () => {
  let sessions = [
    restoreSession('old', 'RestoreVm', 'ops-old-01', 3 * 60 * MINUTE, { state: 'Stopped', result: 'Success', took: 30 * MINUTE }),
  ];
  const w = restoringWorld(() => sessions, { r1: VM_RESTORE_LOG });

  await w.monitor.check();
  assert.deepEqual(restoreMessages(w), [], 'what was there before the bot looked is not news');

  sessions = [restoreSession('r1', 'RestoreVm', 'ops-db-01-Ab3x', 2 * MINUTE), ...sessions];
  await w.monitor.check();
  await w.monitor.check();
  const [started] = restoreMessages(w);
  assert.equal(restoreMessages(w).length, 1, 'said once, however many cycles see it running');
  assert.match(started, /^ℹ️ <b>Restore started: ops-db-01-Ab3x<\/b>/);
  assert.match(started, /<b>Kind:<\/b> Entire VM restore/);
  assert.match(started, /<b>From:<\/b> REPO_SSD_01/);

  sessions = [
    restoreSession('r1', 'RestoreVm', 'ops-db-01-Ab3x', 25 * MINUTE, { state: 'Stopped', result: 'Success', took: 25 * MINUTE }),
    ...sessions.slice(1),
  ];
  await w.monitor.check();
  await w.monitor.check();
  const finished = restoreMessages(w).slice(1);
  assert.equal(finished.length, 1);
  assert.match(finished[0], /^ℹ️ <b>Restore finished: ops-db-01-Ab3x<\/b>/);
  assert.match(finished[0], /<b>Took:<\/b> 25 min/);
  assert.match(finished[0], /<b>Restored as:<\/b> ops-db-01_restoretest/);
  assert.match(finished[0], /<b>Host:<\/b> esx01\.example\.com/);
  assert.match(finished[0], /<b>Datastore:<\/b> DS_RESTORE_01/);
  assert.match(finished[0], /<b>Size:<\/b> 320 GB/);
  assert.match(finished[0], /<b>Speed:<\/b> 241 MB\/s \[hotadd\]/);
});

test('a failed restore is an alert with Veeam’s reason, and a canceled one is not', async () => {
  let sessions = [];
  const w = restoringWorld(() => sessions, {
    f1: logOf(['Succeeded', 'Restoring from REPO_7K_03'], ['Failed', 'Failed to mount restore point.']),
    c1: logOf(['Succeeded', 'Restoring from REPO_7K_03']),
  });
  await w.monitor.check();

  sessions = [
    restoreSession('f1', 'LinuxFileLevelRestore', 'FLR_[ops-app-02-Cd4y]', 12 * MINUTE, { state: 'Stopped', result: 'Failed', took: 12 * MINUTE }),
    restoreSession('c1', 'RestoreVm', 'ops-db-02-Ef5z', 5 * MINUTE, { state: 'Stopped', result: 'Failed', took: MINUTE, canceled: true }),
  ];
  await w.monitor.check();

  const [canceled, failed] = restoreMessages(w);
  assert.match(failed, /^🔴 <b>Restore failed: ops-app-02-Cd4y<\/b>/);
  assert.match(failed, /<b>Kind:<\/b> File-level restore \(Linux\)/);
  assert.match(failed, /<pre>Failed to mount restore point\.<\/pre>/);
  assert.match(canceled, /^ℹ️ <b>Restore canceled: ops-db-02-Ef5z<\/b>/, 'somebody stopped it: nothing to alarm about');
});

test('a restore whose message reached nobody is said again next cycle', async () => {
  const { RestoreWatch } = require('../dist/monitor/restore-watch');
  let sessions = [];
  const outcomes = ['failed', 'delivered'];
  const said = [];
  const watch = new RestoreWatch(
    { sessionsCreatedAfter: async () => sessions, sessionLog: async () => [] },
    { send: async (event) => (said.push(event.title), { outcome: outcomes.shift() ?? 'delivered' }), forget: () => {} },
    { timezone: 'UTC', now: Date.now },
  );
  await watch.check();
  sessions = [restoreSession('r1', 'InstantRecovery', 'ops-cab-02-U2K3', MINUTE)];
  await watch.check();
  await watch.check();
  await watch.check();
  assert.deepEqual(said, ['Restore started: ops-cab-02-U2K3', 'Restore started: ops-cab-02-U2K3']);
});

test('▶️ shows the restores going on with their percent, beside the jobs and not counted among them', () => {
  const { renderRunning } = require('../dist/live/format');
  const clock = { now: new Date('2026-09-30T05:52:00Z'), timezone: 'Asia/Qyzylorda' };
  const restores = [
    { name: 'ops-db-01-Ab3x', type: 'восстановление ВМ', percent: 42, startedAt: '2026-09-30T05:40:00Z' },
    { name: 'ops-app-02', type: 'Instant Recovery', startedAt: '2026-09-30T05:50:00Z' },
  ];

  const idle = renderRunning({ jobs: [], restores, totalJobs: 12 }, clock);
  assert.match(idle, /♻️ <b>Восстановление: 2<\/b>/);
  assert.match(idle, /<b>ops-db-01-Ab3x<\/b> — 42%\n█+░+ · старт 10:40 · идёт 12 мин · восстановление ВМ/);
  assert.match(idle, /<b>ops-app-02<\/b>\nстарт 10:50/, 'no percent is said when Veeam gives none');
  assert.match(idle, /не выполняется ни одно задание/);

  const jobs = Array.from({ length: 200 }, (_, i) => ({ name: `JOB_${i}`, percent: 5 }));
  const busy = renderRunning({ jobs, restores, totalJobs: 200 }, clock);
  assert.match(busy, /^♻️ <b>Восстановление: 2<\/b>/);
  assert.match(busy, /выполняются: 200 заданий/);
  assert.ok(busy.length <= 4096);
});

test('a restore Veeam is running reaches ▶️ through a whole cycle', async () => {
  const going = { ...restoreSession('r1', 'RestoreVm', 'ops-db-01-Ab3x', 5 * MINUTE), progressPercent: 37 };
  const w = monitorWorld({ TELEGRAM_LIVE: 'true' }, [job('1', 'OPS_Exchange', 'Success')], { '/api/v1/sessions': { data: [going] } });
  await w.monitor.check();
  const texts = w.api.calls.map((call) => JSON.stringify(call));
  assert.ok(
    texts.some((text) => text.includes('Восстановление: 1') && text.includes('ops-db-01-Ab3x') && text.includes('37%')),
    'the live topic names it with its percent',
  );
  assert.ok(!texts.some((text) => /Служебные сессии Veeam: [^<]*ops-db-01/.test(text)), 'and 📈 does not call it Veeam’s own');
});

test('a session whose result is not a word does not take the list down', () => {
  const { sessionOf } = require('../dist/veeam/estate');
  assert.equal(sessionOf({ result: { result: 3 } }).result.result, 'none');
  assert.equal(sessionOf({ result: { result: null } }).result.result, 'none');
  assert.equal(sessionOf({ result: { result: 'FAILED' } }).result.result, 'failed');
});

/* ------------------------------------------------------------------ *
 * The Restore report
 * ------------------------------------------------------------------ */

const { sessionOf } = require('../dist/veeam/estate');
const readerOf = (sessions, logs = {}) => ({
  sessionsCreatedAfter: async () => sessions.map(sessionOf),
  sessionLog: async (id) => {
    if (!logs[id]) throw new Error('Not found');
    return logs[id].records;
  },
});

test('the restore report counts how each ended, and tells a failure brought back later from one that was not', async () => {
  const { readRestores } = require('../dist/estate/restores-reports');
  const { restoresReportOf } = require('../dist/estate/restores-report');
  const { restoresReportPage } = require('../dist/estate/restores-report-page');
  const at = Date.now();
  const ended = (result, extra = {}) => ({ state: 'Stopped', result, took: 5 * MINUTE, ...extra });
  const one = await readRestores({ name: 'veeam01', reader: readerOf([
    restoreSession('r5', 'RestoreVm', 'ops-db-05', 2 * MINUTE),
    restoreSession('r4', 'RestoreVm', 'ops-db-01', 20 * MINUTE, ended('Success')),
    restoreSession('r3', 'RestoreVm', 'ops-db-01', 40 * MINUTE, ended('Failed')),
    restoreSession('r2', 'InstantRecovery', 'ops-<app>-02', 60 * MINUTE, ended('Failed')),
    restoreSession('r1', 'FileLevelRestore', 'FLR_[ops-db-03]', 80 * MINUTE, ended('Failed', { canceled: true })),
    restoreSession('b1', 'BackupJob', 'OPS_Exchange', 80 * MINUTE, ended('Success')),
  ], { r4: VM_RESTORE_LOG, r2: logOf(['Failed', 'No space left on <datastore>']), r3: logOf(), r1: logOf() }) }, at);
  const two = await readRestores({ name: 'veeam02', reader: { sessionsCreatedAfter: async () => { throw new Error('timeout'); } } }, at);

  const report = restoresReportOf([one, two], at, 'Все серверы');
  assert.deepEqual(report.rows.map((row) => [row.name, row.outcome, row.broughtBack]), [
    ['ops-db-05', 'running', undefined],
    ['ops-db-01', 'success', undefined],
    ['ops-db-01', 'failed', true],
    ['ops-<app>-02', 'failed', false],
    ['ops-db-03', 'canceled', undefined],
  ]);
  assert.equal(report.unlogged, 1, 'the running one has no log yet');
  assert.equal(report.verdict.status, 'warn');
  assert.match(report.verdict.text, /^1 восстановление закончилось ошибкой/);
  assert.deepEqual(report.servers.map(({ name, count, failed, error }) => [name, count, failed, error]), [['veeam01', 5, 2, undefined], ['veeam02', 0, 0, 'timeout']]);

  const html = restoresReportPage(report, 'Asia/Qyzylorda');
  assert.match(html, /No space left on &lt;datastore&gt;/);
  assert.doesNotMatch(html, /<app>|<datastore>/);
  assert.match(html, /ops-db-01_<wbr>restoretest/);
  assert.match(html, /Потом восстановили удачно/);

  assert.equal(restoresReportOf([{ name: 'a', restores: [], unlogged: 0 }], at, 'a').verdict.status, 'ok');
  assert.equal(restoresReportOf([two], at, 'veeam02').verdict.status, 'unknown', 'not read is not "none"');
});

test('/restores is about every server, or the one its name points at, and sends a PDF', async () => {
  const { RestoresReports } = require('../dist/estate/restores-reports');
  const { EstateAnswers } = require('../dist/estate/estate-answers');
  const all = ['veeam01', 'veeam02'].map((name) => ({ name, key: name, reader: readerOf([restoreSession(name, 'RestoreVm', `vm-of-${name}`, MINUTE)]) }));
  const estates = { all, timezone: 'UTC', selected: () => all[0] };
  const pages = [];
  const reports = new RestoresReports(
    { getOrThrow: () => ({ timezone: 'UTC' }) }, estates, { print: async (page) => (pages.push(page), Buffer.from('%PDF')) },
  );
  const answers = new EstateAnswers(estates, { selectedServer: () => undefined }, undefined, undefined, undefined, undefined, undefined, reports);

  const every = await answers.restores('').later(() => undefined);
  assert.match(every.document.filename, /^Восстановления Все серверы \d\d\.\d\d\.\d{4}\.pdf$/);
  assert.match(every.text, /^♻️ <b>Восстановления · Все серверы<\/b> — 2/);
  assert.match(pages[0], /vm-of-veeam01[\s\S]*vm-of-veeam02|vm-of-veeam02[\s\S]*vm-of-veeam01/);

  await answers.restores('02').later(() => undefined);
  assert.doesNotMatch(pages[1], /vm-of-veeam01/);
  assert.match(answers.restores('baas').text, /Сервера «baas» нет/);
});
