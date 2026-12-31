const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inflateRawSync } = require('zlib');

const { CHAT, world, estatesOf } = require('./world.cjs');
const { machinesReportOf, chainsOf, oldChainViews, bytesOf, kindOf } = require('../dist/estate/machines-report');
const { readMachinesServer, readChainSizes, addressOf } = require('../dist/estate/machines-reports');
const { machinesReportPage, chainNote } = require('../dist/estate/machines-report-page');
const { machinesWorkbook } = require('../dist/estate/machines-workbook');
const { workbook, columnName, crc32 } = require('../dist/estate/xlsx');
const { EstateAnswers } = require('../dist/estate/estate-answers');

/* ------------------------------------------------------------------ *
 * The VM report: every machine a server backs up, and the old chains
 * ------------------------------------------------------------------ */

const TZ = 'Asia/Qyzylorda'; // +05:00, no summer time
const AT = Date.parse('2026-12-03T05:00:00Z'); // 10:00 on 03.12, local
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GB = 2 ** 30;

const include = (name, host = 'vc01.example.kz', type = 'VirtualMachine', size = 10 * GB) => ({ name, host, type, size });
const backupJob = (id, name, over = {}) => ({
  id,
  name,
  type: 'Backup',
  disabled: false,
  manual: false,
  schedule: 'ежедневно в 22:00',
  retention: '7 дней',
  repositoryId: 'rA',
  includes: [],
  lastRun: { at: AT - 12 * HOUR, result: 'success' },
  dueSince: AT - 12 * HOUR,
  ...over,
});
const points = (name, ...ago) => ago.map((hours) => ({ name, at: AT - hours * HOUR }));
const REPO_KEY = 'smb:bkp01:100';

/** One server with a job of every kind the report tells apart. */
const veeam01 = () => ({
  server: 'veeam01',
  address: '10.0.0.5',
  repositories: [{ id: 'rA', name: 'AST01_FAS8200_7K_BKP01', key: REPO_KEY }],
  jobs: [
    backupJob('j1', 'WEB_daily', {
      includes: [include('web01'), include('db01'), include('app01'), include('old01')],
      tasks: [
        { name: 'web01', result: 'success' },
        { name: 'db01', result: 'failed', reason: 'Snapshot creation failed' },
        { name: 'old01', result: 'success' },
      ],
    }),
    backupJob('j2', 'TEST_manual', { manual: true, schedule: 'только вручную', includes: [include('test01')], lastRun: undefined, dueSince: undefined }),
    backupJob('j3', 'WEB_replica', { type: 'VSphereReplica', repositoryId: undefined, includes: [include('web01')], tasks: [{ name: 'web01', result: 'success' }] }),
    backupJob('j4', 'TTC_vdc', {
      type: 'CloudDirectorBackup',
      includes: [{ name: 'ttc_main_vdc', host: 'vcd01.example.kz', type: 'OrganizationVDC' }],
      tasks: [{ name: 'vm-a', result: 'success' }, { name: 'vm-b', result: 'warning', reason: 'Guest tools are not running' }],
    }),
    backupJob('j5', 'WEB_second', { includes: [include('web01')], tasks: [{ name: 'web01', result: 'success' }] }),
    backupJob('j6', 'OLD_disabled', { disabled: true, description: 'Заявка #40816339, хранить до 01.03.2027', includes: [include('gone01')], lastRun: { at: AT - 30 * DAY, result: 'success' } }),
  ],
  backups: [
    { id: 'b1', name: 'WEB_daily', jobId: 'j1', repositoryId: 'rA', points: [...points('web01', 11, 35), ...points('db01', 48), ...points('old01', 72), ...points('ns01c', 100, 124)] },
    { id: 'b2', name: 'TEST_manual', jobId: 'j2', repositoryId: 'rA', points: points('test01', 24 * 20) },
    { id: 'b4', name: 'TTC_vdc', jobId: 'j4', repositoryId: 'rA', points: [...points('vm-a', 11), ...points('vm-b', 11), ...points('TTC vApp', 11)] },
    { id: 'b5', name: 'WEB_second', jobId: 'j5', repositoryId: 'rA', points: points('web01', 11) },
    { id: 'b6', name: 'OLD_disabled', jobId: 'j6', repositoryId: 'rA', points: points('gone01', 30 * 24) },
  ],
});

test('each machine stands by its own run and its newest point: fresh, failed, missing, late, by hand, replicated', () => {
  const report = machinesReportOf({ at: AT, servers: [veeam01()], scope: ['veeam01'] });
  const row = (vm, job) => report.rows.find((one) => one.vm === vm && one.job === job);

  assert.deepEqual([row('web01', 'WEB_daily').state, row('web01', 'WEB_daily').stateText], ['ok', 'свежая']);
  assert.equal(row('web01', 'WEB_daily').points, 2);
  assert.equal(row('web01', 'WEB_daily').size, 10 * GB);
  // Its run failed: said so with Veeam's words, whatever its points.
  assert.deepEqual([row('db01', 'WEB_daily').state, row('db01', 'WEB_daily').stateText, row('db01', 'WEB_daily').reason], ['crit', 'ошибка', 'Snapshot creation failed']);
  // Named by the job, never in its run, no point.
  assert.equal(row('app01', 'WEB_daily').stateText, 'нет точки');
  assert.match(row('app01', 'WEB_daily').reason, /в последнем запуске её не было/);
  // In the run, yet its newest point is older than the run.
  // And says how old: three days.
  assert.deepEqual([row('old01', 'WEB_daily').state, row('old01', 'WEB_daily').stateText], ['warn', 'точка старая · 3 дн.']);
  assert.equal(row('test01', 'TEST_manual').stateText, 'вручную');
  assert.equal(row('web01', 'WEB_replica').stateText, 'реплика: успешно');
  assert.equal(row('web01', 'WEB_replica').repository, 'реплика: на хост');
  // An Org VDC: its machines are the ones its run took, named by what holds them.
  assert.deepEqual([row('vm-a', 'TTC_vdc').via, row('vm-a', 'TTC_vdc').vcenter, row('vm-a', 'TTC_vdc').kind], ['из ttc_main_vdc', 'vcd01.example.kz', 'vCD']);
  assert.deepEqual([row('vm-b', 'TTC_vdc').state, row('vm-b', 'TTC_vdc').reason], ['warn', 'Guest tools are not running']);
  assert.equal(row('TTC vApp', 'TTC_vdc'), undefined, 'a vApp point is not a machine');
  assert.equal(report.jobs, 5);

  // Two scheduled backups of one machine are a double; a replica beside a backup is not.
  assert.deepEqual(report.twice, [{ vm: 'web01', vcenter: 'vc01.example.kz', jobs: ['WEB_daily', 'WEB_second'], manual: false }]);
  assert.deepEqual(report.disabled, [{ server: 'veeam01', job: 'OLD_disabled', machines: ['gone01'], note: 'Заявка #40816339, хранить до 01.03.2027' }]);

  assert.equal(report.verdict.status, 'crit');
  assert.equal(report.findings[0].status, 'crit');
  assert.match(report.findings[0].title, /^WEB_daily: 1 ВМ с ошибкой$/);
  assert.ok(report.findings.some((finding) => /в двух заданиях по расписанию/.test(finding.title)));
});

test('a vCloud run\'s task for the vApp is not a machine, and two jobs taking different machines of one vApp are not a double', () => {
  // CLT_AIFC_production and CLT_AIFC_production_1C take different machines of the vApp «aifc»; each run has a task for «aifc» too.
  const vcd = (id, name, machines, tasks) =>
    backupJob(id, name, { type: 'CloudDirectorBackup', includes: machines.map((vm) => include(vm, 'vcd.example.kz')), tasks: tasks.map((task) => ({ name: task, result: 'success' })) });
  const server = {
    server: 'veeam01',
    repositories: [{ id: 'rA', name: 'BKP01', key: REPO_KEY }],
    jobs: [
      vcd('j1', 'CLT_AIFC_production', ['aifc-app', 'aifc-db'], ['aifc', 'aifc-app', 'aifc-db']),
      vcd('j2', 'CLT_AIFC_production_1C', ['aifc-1c'], ['aifc', 'aifc-1c']),
      // A job of a whole vApp names it: its task of that name is the vApp's on every job.
      backupJob('j3', 'CLT_KHC_whole', { type: 'CloudDirectorBackup', includes: [{ name: 'khc_vApp', host: 'vcd.example.kz', type: 'vApp' }], tasks: [{ name: 'khc_vApp', result: 'success' }, { name: 'khc-web', result: 'success' }] }),
      backupJob('j4', 'CLT_KHC_org', { type: 'CloudDirectorBackup', includes: [{ name: 'khc_vdc', host: 'vcd.example.kz', type: 'OrganizationVDC' }], tasks: [{ name: 'khc_vApp', result: 'success' }, { name: 'khc-db', result: 'success' }] }),
    ],
    backups: [],
  };
  const report = machinesReportOf({ at: AT, servers: [server], scope: ['veeam01'] });
  assert.deepEqual(report.rows.map((row) => `${row.job}:${row.vm}`).sort(), [
    'CLT_AIFC_production:aifc-app', 'CLT_AIFC_production:aifc-db', 'CLT_AIFC_production_1C:aifc-1c', 'CLT_KHC_org:khc-db', 'CLT_KHC_whole:khc-web',
  ]);
  assert.deepEqual(report.twice, []);
});

test('a machine also in a job run by hand is shown in the doubles, marked, and not called a problem', () => {
  // REMS-DACA01 on veeam01ast01: TTC_ASUEDT_REMS_DBS03 on weekdays, and a job left to start by hand.
  const server = veeam01();
  server.jobs = [
    backupJob('j1', 'TTC_ASUEDT_REMS_DBS03', { includes: [include('REMS-DACA01')], tasks: [{ name: 'REMS-DACA01', result: 'success' }] }),
    backupJob('j2', 'TTC_ASUEDT_REMS_DACA01', { manual: true, schedule: 'только вручную', includes: [include('REMS-DACA01')], lastRun: undefined, dueSince: undefined }),
    backupJob('j3', 'TEST_one', { manual: true, includes: [include('lab01')] }),
    backupJob('j4', 'TEST_two', { manual: true, includes: [include('lab01')] }),
  ];
  server.backups = [{ id: 'b1', name: 'TTC_ASUEDT_REMS_DBS03', jobId: 'j1', repositoryId: 'rA', points: points('REMS-DACA01', 11) }];
  const report = machinesReportOf({ at: AT, servers: [server], scope: ['veeam01'] });
  // Two jobs run by hand are nobody's double backup.
  assert.deepEqual(report.twice, [{ vm: 'REMS-DACA01', vcenter: 'vc01.example.kz', jobs: ['TTC_ASUEDT_REMS_DBS03', 'TTC_ASUEDT_REMS_DACA01 (вручную)'], manual: true }]);
  assert.ok(!report.findings.some((finding) => /в двух заданиях/.test(finding.title)));
  assert.match(machinesReportPage(report, TZ), /ВМ в двух заданиях <small>— 1, из них 1 — второе задание ручное/);
});

test('a job started by hand says what its last run warned of', () => {
  // CLT_NIT_VCC_SUR_PIRAMIDA_16.226_17.2tb on veeamtonit: a migration replica, started by hand.
  const server = veeam01();
  server.jobs = [
    backupJob('j1', 'CLT_NIT_VCC_SUR_PIRAMIDA', { type: 'VSphereReplica', manual: true, includes: [include('VM_IS_SUR_16.226')], tasks: [{ name: 'VM_IS_SUR_16.226', result: 'warning', reason: 'One or more source networks were possibly mapped onto the same cloud network.' }] }),
    backupJob('j2', 'CLT_NIT_VM_EISUP', { manual: true, includes: [include('eisup01')], tasks: [{ name: 'eisup01', result: 'success' }] }),
  ];
  server.backups = [];
  const rows = machinesReportOf({ at: AT, servers: [server], scope: ['veeam01'] }).rows;
  assert.deepEqual(rows.map((row) => [row.vm, row.state, row.stateText]), [['eisup01', 'neutral', 'вручную'], ['VM_IS_SUR_16.226', 'warn', 'предупреждение']]);
  assert.match(rows[1].reason, /mapped onto the same cloud network/);
});

test('a run due by the schedule that never came leaves every point of the job late', () => {
  const server = veeam01();
  server.jobs = [backupJob('j1', 'WEB_daily', { includes: [include('web01')], lastRun: { at: AT - 3 * DAY, result: 'success' }, tasks: [{ name: 'web01', result: 'success' }] })];
  server.backups = [{ id: 'b1', name: 'WEB_daily', jobId: 'j1', repositoryId: 'rA', points: points('web01', 71) }];
  const [row] = machinesReportOf({ at: AT, servers: [server], scope: ['veeam01'] }).rows;
  assert.deepEqual([row.state, row.reason], ['warn', 'запуск по расписанию не состоялся']);
});

/** veeam01 and a second server, veeam02, on one share: a chain of each kind the old-chains section tells apart. */
const twoServers = () => {
  const a = veeam01();
  a.repositories.push({ id: 'rA2', name: 'AST01_FAS8200_7K_BKP02', key: 'smb:bkp02:100' });
  a.jobs.push(backupJob('jd', 'MOVED_job', { disabled: true, includes: [], lastRun: { at: AT - 10 * DAY, result: 'success' } }));
  a.backups.push(
    // veeam02's live chain, imported here: the same newest point.
    { id: 'a1', name: 'LIVE_on_02', jobId: '00000000-0000-0000-0000-000000000000', repositoryId: 'rA', points: points('x1', 20, 44) },
    // The same name in another folder, left when the job moved to BKP01: a newer chain of it lives.
    { id: 'a3', name: 'LIVE_on_02', repositoryId: 'rA2', points: points('x1', 200 * 24, 210 * 24) },
    // Nobody's.
    { id: 'a2', name: 'OLD_JOB', repositoryId: 'rA', points: [...points('o1', 400 * 24, 410 * 24), ...points('o2', 400 * 24)] },
    // Growing under an old name: somebody writes it.
    { id: 'a7', name: 'RENAMED', repositoryId: 'rA', points: points('r1', 30) },
    // Switched off here, carried on by veeam02 after it.
    { id: 'a5', name: 'MOVED_job', jobId: 'jd', repositoryId: 'rA', points: points('m1', 24, 11 * 24) },
    { id: 'a6', name: 'EMPTY', repositoryId: 'rA', points: [] },
  );
  const b = {
    server: 'veeam02',
    repositories: [
      { id: 'rB', name: 'BKP01', key: REPO_KEY },
      { id: 'rX', name: 'ONLY_02', key: 'smb:only02:50' },
    ],
    jobs: [backupJob('k1', 'LIVE_on_02', { repositoryId: 'rB', includes: [include('x1')], tasks: [{ name: 'x1', result: 'success' }] })],
    backups: [
      { id: 'c1', name: 'LIVE_on_02', jobId: 'k1', repositoryId: 'rB', points: points('x1', 20, 44) },
      // Old, but on a share veeam01 does not use.
      { id: 'c9', name: 'ELSEWHERE', repositoryId: 'rX', points: points('e1', 500 * 24) },
    ],
  };
  return { at: AT, servers: [a, b], scope: ['veeam01'] };
};

test('an old chain is one nobody writes on any server; a live one imported from another server is not old', () => {
  const { chains, hidden } = chainsOf(twoServers());
  const of = (kind) => chains.filter((chain) => chain.kind === kind).map((chain) => chain.name);

  assert.deepEqual(of('deleted'), ['OLD_JOB', 'EMPTY']);
  assert.deepEqual(of('stale'), ['LIVE_on_02']);
  assert.deepEqual(of('disabled'), ['OLD_disabled']);
  assert.deepEqual(of('removed'), ['ns01c']);
  assert.ok(!chains.some((chain) => chain.name === 'ELSEWHERE'), 'not on a repository of this server');
  assert.deepEqual(hidden, { growing: 1, carriedOn: ['MOVED_job'], imported: 0, unread: [] });

  const old = chains.find((chain) => chain.name === 'OLD_JOB');
  assert.deepEqual([old.machines, old.points, old.first, old.last, old.repository], [2, 3, AT - 410 * DAY, AT - 400 * DAY, 'AST01_FAS8200_7K_BKP01']);
  assert.equal(chains.find((chain) => chain.kind === 'disabled').note, 'Заявка #40816339, хранить до 01.03.2027');
  const removed = chains.find((chain) => chain.kind === 'removed');
  assert.deepEqual([removed.job, removed.points, removed.last], ['WEB_daily', 2, AT - 100 * HOUR]);

  assert.equal(chainNote(chains.find((chain) => chain.name === 'EMPTY'), false), 'пустая запись, точек нет: Remove from configuration');
  assert.equal(chainNote(removed, false), 'в задании WEB_daily');
  assert.equal(chainNote(old, false), 'числится на: veeam01');
});

test('a chain another server imported is matched to the second, and a VeeamZIP is on no repository', () => {
  const reading = twoServers();
  const [a, b] = reading.servers;
  // veeam02 writes it and gives its points in milliseconds; veeam01 imported it and gives whole seconds.
  b.jobs.push(backupJob('k2', 'SPLUNK_OLD', { disabled: true, repositoryId: 'rB', lastRun: { at: AT - 49 * DAY + 500, result: 'success' } }));
  b.backups.push({ id: 'c3', name: 'SPLUNK_OLD', jobId: 'k2', repositoryId: 'rB', points: [{ name: 's1', at: AT - 49 * DAY + 793 }] });
  a.backups.push({ id: 'a8', name: 'SPLUNK_OLD', jobId: '00000000-0000-0000-0000-000000000000', repositoryId: 'rA', points: [{ name: 's1', at: AT - 49 * DAY }] });
  b.jobs.push(backupJob('k3', 'MONTHLY_live', { repositoryId: 'rB' }));
  b.backups.push({ id: 'c4', name: 'MONTHLY_live', jobId: 'k3', repositoryId: 'rB', points: [{ name: 'q1', at: AT - 28 * DAY + 283 }] });
  a.backups.push({ id: 'a9', name: 'MONTHLY_live', repositoryId: 'rA', points: [{ name: 'q1', at: AT - 28 * DAY }] });
  // A VeeamZIP made on veeam01: Veeam gives it the empty repository id.
  a.backups.push({ id: 'z1', name: 'BaiterekFirewall-2_2026-06-16', repositoryId: '00000000-0000-0000-0000-000000000000', points: [{ name: 'BaiterekFirewall-2', at: AT - 170 * DAY }] });

  const { chains } = chainsOf(reading);
  const named = (name) => chains.filter((chain) => chain.name === name);
  assert.deepEqual(named('SPLUNK_OLD').map((chain) => [chain.kind, chain.job, chain.servers.join()]), [['disabled', 'SPLUNK_OLD', 'veeam01,veeam02']]);
  assert.deepEqual(named('MONTHLY_live'), [], 'a live monthly chain, imported, is not old');
  assert.deepEqual(named('BaiterekFirewall-2_2026-06-16').map((chain) => [chain.kind, chain.repository]), [['outside', 'вне репозитория']]);
});

test('an import a server has not rescanned is the live chain of its folder, however old its points and whatever its job is called now', () => {
  const reading = twoServers();
  const [a, b] = reading.servers;
  // CLT_KHC_1 Nurly zhol was CLT_KHC_ICCT_VM and writes on under that backup name; veeam01 lists it as it was at its last rescan, 40 days ago,
  // and veeam02 keeps a week, so no point is in both.
  b.jobs.push(backupJob('k5', 'CLT_KHC_1 Nurly zhol', { repositoryId: 'rB' }));
  b.backups.push({ id: 'c5', name: 'CLT_KHC_ICCT_VM', jobId: 'k5', repositoryId: 'rB', points: points('AD01', 11, 35, 59) });
  a.backups.push({ id: 'a10', name: 'CLT_KHC_ICCT_VM', jobId: '00000000-0000-0000-0000-000000000000', repositoryId: 'rA', points: points('AD01', 40 * 24, 41 * 24) });
  // Imported under a name of its own, with a point of a live chain: the same chain too.
  a.backups.push({ id: 'a11', name: 'KHC_copy_name', repositoryId: 'rA', points: [...points('AD01', 35), ...points('AD01', 30 * 24)] });
  // Its chain left on BKP02 before the job moved is an old chain of a live job, by its backup's name.
  a.backups.push({ id: 'a12', name: 'CLT_KHC_ICCT_VM', repositoryId: 'rA2', points: points('AD01', 230 * 24) });
  const { chains, hidden } = chainsOf(reading);
  assert.deepEqual(chains.filter((chain) => ['CLT_KHC_ICCT_VM', 'KHC_copy_name'].includes(chain.name)).map((chain) => [chain.kind, chain.repository]), [['stale', 'AST01_FAS8200_7K_BKP02']]);
  assert.equal(hidden.imported, 1);
});

test('one machine kept on two servers that added its vCenter by name and by address is a double', () => {
  // dc01alm01: 123's TTC_MGMT_MS_OLD on vc01alm01mgmt, 66's TTC_ALM_MGMT.DC on 10.20.0.3 — the same vCenter, the same moref.
  const server = (name, job, host, id) => ({
    server: name,
    repositories: [],
    backups: [{ id: `b-${name}`, name: job, jobId: `j-${name}`, points: points('dc01alm01_prod', 11) }],
    jobs: [backupJob(`j-${name}`, job, { includes: [{ ...include('dc01alm01_prod', host), id }], tasks: [{ name: 'dc01alm01_prod', result: 'success' }] })],
  });
  const one = machinesReportOf({ at: AT, servers: [server('veam01baas01', 'TTC_MGMT_MS_OLD', 'vc01alm01mgmt.alm01.mgmt.cloudttc.kz', 'vm-101'), server('srv-vbr-alm-dc', 'TTC_ALM_MGMT.DC', '10.20.0.3', 'vm-101')], scope: ['veam01baas01', 'srv-vbr-alm-dc'] });
  assert.deepEqual(one.twice, [{ vm: 'dc01alm01_prod', vcenter: 'vc01alm01mgmt.alm01.mgmt.cloudttc.kz / 10.20.0.3', jobs: ['veam01baas01: TTC_MGMT_MS_OLD', 'srv-vbr-alm-dc: TTC_ALM_MGMT.DC'], manual: false }]);
  assert.match(one.findings.map((finding) => finding.title).join(), /1 ВМ стоит в двух заданиях по расписанию/);
  // Three failing jobs do not push it off the cover.
  const crowded = [server('veam01baas01', 'TTC_MGMT_MS_OLD', 'vc01alm01mgmt.alm01.mgmt.cloudttc.kz', 'vm-101'), server('srv-vbr-alm-dc', 'TTC_ALM_MGMT.DC', '10.20.0.3', 'vm-101')];
  for (const n of [1, 2, 3, 4]) crowded[0].jobs.push(backupJob(`f${n}`, `FAIL_${n}`, { includes: [include(`x${n}`)], tasks: [{ name: `x${n}`, result: 'failed', reason: 'boom' }] }));
  const titles = machinesReportOf({ at: AT, servers: crowded, scope: ['veam01baas01', 'srv-vbr-alm-dc'] }).findings.map((finding) => finding.title);
  assert.equal(titles.length, 5);
  assert.match(titles[3], /в двух заданиях по расписанию/);
  assert.match(titles[4], /^veam01baas01 · FAIL_4/);
  // A machine of the same name with another id on another vCenter is another machine.
  const two = machinesReportOf({ at: AT, servers: [server('veam01baas01', 'A', 'vc01', 'vm-101'), server('srv-vbr-alm-dc', 'B', '10.20.0.3', 'vm-555')], scope: ['veam01baas01', 'srv-vbr-alm-dc'] });
  assert.deepEqual(two.twice, []);
});

test('the cover cuts what Veeam said, and says no «0 ВМ» of switched-off jobs whose configuration was not read', () => {
  const server = veeam01();
  server.jobs = [
    backupJob('j1', 'TTC_vCloud_new_alm', { includes: [include('vcd01')], tasks: [{ name: 'vcd01', result: 'failed', reason: `NFC storage connection is unavailable. ${'Storage: [stg:datastore-12,nfchost:host-21]. '.repeat(8)}` }] }),
    backupJob('j2', 'ofd_kgd_vdc', { disabled: true, includes: [] }),
  ];
  server.backups = [];
  const report = machinesReportOf({ at: AT, servers: [server], scope: ['veeam01'] });
  const [failed, disabled] = report.findings;
  assert.ok(failed.text.length < 200, failed.text);
  assert.match(failed.text, /…$/);
  assert.equal(report.rows[0].reason.length > 300, true, 'whole on the remarks page');
  assert.equal(disabled.title, '1 задание отключено');
});

test('a job whose configuration and runs were not read takes no machine out', () => {
  const server = veeam01();
  server.jobs = [backupJob('j1', 'WEB_daily', { includes: [], tasks: undefined })];
  server.backups = [{ id: 'b1', name: 'WEB_daily', jobId: 'j1', repositoryId: 'rA', points: [...points('web01', 11), ...points('db01', 11)] }];
  assert.deepEqual(chainsOf({ at: AT, servers: [server], scope: ['veeam01'] }).chains, []);
});

test('a server not read in full is said above the old chains: its live chains may be among them', () => {
  const reading = twoServers();
  reading.servers[1].error = 'бэкапы: timeout of 30000ms exceeded';
  reading.servers[1].chainsIncomplete = true;
  // One job's configuration missing says nothing of the chains.
  reading.servers[0].error = 'настройки 1 заданий не прочитаны';
  const report = machinesReportOf(reading);
  assert.deepEqual(report.hidden.unread, ['veeam02']);
  assert.match(machinesReportPage(report, TZ), /Не все серверы прочитаны:<\/b> veeam02/);
});

test('an old chain\'s size is read from whichever server lists its files', async () => {
  const reading = twoServers();
  const asked = [];
  const readers = new Map([
    ['veeam01', { backupFiles: async (id) => { asked.push(`veeam01:${id}`); throw new Error('Veeam API responded with HTTP 404'); } }],
    ['veeam02', { backupFiles: async (id) => { asked.push(`veeam02:${id}`); return [{ backupSize: 3 * GB }, { backupSize: 2 * GB }]; } }],
  ]);
  // The stale chain's view on veeam01 is the only one: its size stays unknown.
  assert.ok(oldChainViews(reading).every((views) => views.length >= 1));
  // Seen by both servers: veeam02 lists its files.
  reading.servers[1].backups.push({ id: 'c2', name: 'OLD_JOB', repositoryId: 'rB', points: [...points('o1', 400 * 24, 410 * 24), ...points('o2', 400 * 24)] });
  await readChainSizes(reading, readers);
  const { chains } = chainsOf(reading);
  const old = chains.find((chain) => chain.name === 'OLD_JOB');
  assert.equal(old.size, 5 * GB);
  assert.deepEqual(old.servers, ['veeam01', 'veeam02']);
  assert.ok(asked.includes('veeam01:a2') && asked.includes('veeam02:c2'), asked.join());
  assert.equal(chains.find((chain) => chain.name === 'EMPTY').size, undefined);
});

test('every server at once: one list, the doubles across servers, each old chain once', () => {
  const reading = twoServers();
  reading.scope = ['veeam01', 'veeam02'];
  const report = machinesReportOf(reading);
  assert.equal(report.every, true);
  assert.equal(report.title, 'Все серверы');
  assert.deepEqual(report.servers.map((server) => server.name), ['veeam01', 'veeam02']);
  assert.ok(report.rows.some((row) => row.server === 'veeam02'));
  assert.equal(report.chains.filter((chain) => chain.name === 'OLD_JOB').length, 1);
  assert.ok(report.chains.some((chain) => chain.name === 'ELSEWHERE'), 'every server\'s repositories now');
});

test('the PDF names the server by its address, and the old chains by where to delete them', () => {
  const server = veeam01();
  server.jobs[0].includes.push(include('<b>evil</b>'));
  const report = machinesReportOf({ at: AT, servers: [server], scope: ['veeam01'] });
  const html = machinesReportPage(report, TZ);
  assert.match(html, /<h1 class="g-title">veeam01 · 10\.0\.0\.5<\/h1>/);
  assert.match(html, /Все ВМ по vCenter/);
  assert.match(html, /&lt;b&gt;evil&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>evil<\/b>/);
  assert.match(html, /Старые цепочки на диске/);
  assert.match(html, /Home → Backups → Disk → задание → раскрыть → ВМ → Delete from disk/);
  assert.match(html, /Snapshot creation failed/);
});

/** The files of a zip, by name: enough of one to read back what `workbook` wrote. */
const unzip = (buffer) => {
  const files = new Map();
  for (let at = 0; buffer.readUInt32LE(at) === 0x04034b50; ) {
    const size = buffer.readUInt32LE(at + 18);
    const nameLength = buffer.readUInt16LE(at + 26);
    const extra = buffer.readUInt16LE(at + 28);
    const name = buffer.toString('utf8', at + 30, at + 30 + nameLength);
    const start = at + 30 + nameLength + extra;
    files.set(name, inflateRawSync(buffer.subarray(start, start + size)).toString('utf8'));
    at = start + size;
  }
  return files;
};

test('the Excel beside it: the machines with a filter on every column, the old chains with how to delete them', () => {
  const report = machinesReportOf({ ...twoServers(), servers: twoServers().servers });
  const files = unzip(machinesWorkbook(report, TZ));
  assert.deepEqual([...files.keys()].slice(0, 5), ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml']);
  assert.match(files.get('xl/workbook.xml'), /<sheet name="Сводка".*<sheet name="ВМ".*<sheet name="Старые цепочки"/);
  const machines = files.get('xl/worksheets/sheet2.xml');
  assert.match(machines, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
  assert.match(machines, /<autoFilter ref="A1:P\d+"\/>/);
  assert.match(machines, /<t xml:space="preserve">web01<\/t>/);
  assert.match(machines, /Snapshot creation failed/);
  const chains = files.get('xl/worksheets/sheet3.xml');
  assert.match(chains, /OLD_JOB/);
  assert.match(chains, /Home → Backups → Disk \(Orphaned\) → цепочка → Delete from disk/);
  // A date is a number Excel sorts by: the newest point of web01, 11 hours before the reading, on the operator's clock.
  const serial = (AT - 11 * HOUR + 5 * HOUR) / DAY + 25569;
  assert.ok(machines.includes(`<v>${serial}</v>`), 'the date as a serial');
});

test('the workbook is a zip Excel reads: names, escaping, columns past Z, the checksum', () => {
  assert.deepEqual([0, 25, 26, 701, 702].map(columnName), ['A', 'Z', 'AA', 'ZZ', 'AAA']);
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  const files = unzip(workbook([{ name: 'a/b:c', head: true, rows: [['x & <y>', 1.5, new Date(Date.UTC(2026, 0, 1))], ['\u0007bell']] }]));
  const sheet = files.get('xl/worksheets/sheet1.xml');
  assert.match(files.get('xl/workbook.xml'), /<sheet name="a b c"/);
  assert.match(sheet, /x &amp; &lt;y&gt;/);
  assert.match(sheet, /<v>1\.5<\/v>/);
  assert.match(sheet, /<v>46023<\/v>/);
  assert.match(sheet, /<t xml:space="preserve">bell<\/t>/);
});

test('a size as Veeam words it, and a job\'s kind', () => {
  assert.equal(bytesOf('3,9 TB'), Math.round(3.9 * 2 ** 40));
  assert.equal(bytesOf('62 GB'), 62 * GB);
  assert.equal(bytesOf('0 B'), 0);
  assert.equal(bytesOf('n/a'), undefined);
  assert.equal(bytesOf(undefined), undefined);
  assert.deepEqual(['Backup', 'CloudDirectorBackup', 'VSphereReplica', 'BackupCopy', 'WindowsAgentBackup'].map(kindOf), ['Backup', 'vCD', 'Replica', 'Copy', 'WindowsAgentBackup']);
});

test('a server is read for its machines: configurations filled in one by one, the newest run, what was due', async () => {
  const asked = [];
  const reader = {
    jobStates: async () => [
      { id: 'j1', name: 'WEB_daily', type: 'Backup', status: 'active', result: 'success' },
      { id: 'j2', name: 'OFF', type: 'Backup', status: 'disabled', result: 'success', lastRun: '2026-10-01T22:00:00+05:00' },
    ],
    jobConfigurations: async () => [
      { id: 'j1', name: 'WEB_daily', type: 'Backup', schedule: { runAutomatically: true, daily: { isEnabled: true, dailyKind: 'Everyday', localTime: '22:00' } }, storage: { backupRepositoryId: 'rA', retentionPolicy: { type: 'Days', quantity: 7 } } },
      { id: 'j2', name: 'OFF', type: 'Backup', isDisabled: true },
    ],
    jobConfiguration: async (id) => {
      asked.push(`config:${id}`);
      return id === 'j1'
        ? { id, name: 'WEB_daily', type: 'Backup', schedule: { runAutomatically: true, daily: { isEnabled: true, dailyKind: 'Everyday', localTime: '22:00' } }, storage: { backupRepositoryId: 'rA', retentionPolicy: { type: 'Days', quantity: 7 } }, virtualMachines: { includes: [{ name: 'web01', hostName: 'vc01', type: 'VirtualMachine', size: '62 GB' }] } }
        : { id, name: 'OFF', type: 'Backup', isDisabled: true, description: 'Created by MGMT\\svc at 1/1/2020', virtualMachines: { includes: [{ name: 'gone01', hostName: 'vc01', type: 'VirtualMachine', size: '40 GB' }] } };
    },
    repositoryStates: async () => [{ id: 'rA', name: 'BKP01', type: 'Smb', path: '\\\\10.0.0.1\\BKP01', capacityGB: 102400 }],
    backups: async () => [{ id: 'b1', name: 'WEB_daily', jobId: 'j1', repositoryId: 'rA' }],
    restorePoints: async () => [{ backupId: 'b1', name: 'web01', creationTime: '2026-12-02T22:10:00+05:00' }],
    sessionsCreatedAfter: async () => [
      { id: 's2', jobId: 'j1', sessionType: 'BackupJob', creationTime: '2026-12-02T22:00:00+05:00', endTime: '2026-12-02T22:30:00+05:00', result: { result: 'Success' } },
      { id: 's1', jobId: 'j1', sessionType: 'BackupJob', creationTime: '2026-12-01T22:00:00+05:00', endTime: '2026-12-01T22:30:00+05:00', result: { result: 'Failed' } },
      // Still going: not the newest finished one.
      { id: 's3', jobId: 'j1', sessionType: 'BackupJob', creationTime: '2026-12-03T09:00:00+05:00' },
    ],
    machineResults: async (id) => {
      asked.push(`tasks:${id}`);
      return [{ name: 'web01', result: 'success', reason: '' }];
    },
  };
  // A scale-out repository the states leave out: named from the list a job card reads.
  reader.inventoryNames = async () => ({ repositories: new Map([['rA', 'BKP01'], ['sobr', 'SOBR_AST']]), proxies: new Map() });
  const server = await readMachinesServer('veeam01', reader, 'machines', AT, TZ);
  assert.deepEqual(server.repositories.map((repository) => repository.name), ['BKP01', 'SOBR_AST']);
  assert.deepEqual(asked, ['config:j1', 'config:j2', 'tasks:s2']);
  const [web, off] = server.jobs;
  assert.deepEqual(web.lastRun, { at: Date.parse('2026-12-02T22:00:00+05:00'), result: 'success' });
  assert.deepEqual(web.tasks, [{ name: 'web01', result: 'success' }]);
  assert.equal(web.retention, '7 дней');
  assert.equal(web.dueSince, Date.parse('2026-12-02T22:00:00+05:00'));
  assert.equal(off.disabled, true);
  assert.deepEqual(off.includes, [{ name: 'gone01', host: 'vc01', type: 'VirtualMachine', size: 40 * GB }]);
  // Older than the sessions read: when it last ran comes from its state.
  assert.equal(off.lastRun.at, Date.parse('2026-10-01T22:00:00+05:00'));
  assert.deepEqual(server.repositories[0], { id: 'rA', name: 'BKP01', key: 'smb:bkp01:100' });
  assert.deepEqual(server.backups[0].points, [{ name: 'web01', at: Date.parse('2026-12-02T22:10:00+05:00') }]);
  assert.equal(server.error, undefined);
});

test('a run is its session and Veeam\'s retries of it: a machine the first session saved is not late after the retry', async () => {
  // TTC_KTZ_Telegram on 01.12: the run at 23:05 saved most machines by 23:15 and failed one; Veeam retried it at 00:31.
  let retryEnd = '2026-12-02T00:21:00+05:00';
  const reader = {
    jobStates: async () => [{ id: 'j1', name: 'TTC_KTZ_Telegram', type: 'Backup', status: 'active', result: 'success' }],
    jobConfigurations: async () => [{
      id: 'j1', name: 'TTC_KTZ_Telegram', type: 'Backup',
      schedule: { runAutomatically: true, daily: { isEnabled: true, dailyKind: 'SelectedDays', days: ['tuesday', 'thursday', 'saturday'], localTime: '23:05' }, retry: { isEnabled: true, retryCount: 3, awaitMinutes: 10 } },
      virtualMachines: { includes: [{ name: 'tg01', hostName: 'vc01', type: 'VirtualMachine' }, { name: 'tg02', hostName: 'vc01', type: 'VirtualMachine' }] },
    }],
    jobConfiguration: async () => ({}),
    repositoryStates: async () => [],
    backups: async () => [{ id: 'b1', name: 'TTC_KTZ_Telegram', jobId: 'j1' }],
    restorePoints: async () => [
      { backupId: 'b1', name: 'tg01', creationTime: '2026-12-01T23:15:00+05:00' },
      { backupId: 'b1', name: 'tg02', creationTime: '2026-12-02T00:35:00+05:00' },
    ],
    sessionsCreatedAfter: async () => [
      { id: 's2', jobId: 'j1', sessionType: 'BackupJob', creationTime: '2026-12-02T00:31:00+05:00', endTime: '2026-12-02T00:40:00+05:00', result: { result: 'Success' } },
      { id: 's1', jobId: 'j1', sessionType: 'BackupJob', creationTime: '2026-12-01T23:05:00+05:00', endTime: retryEnd, result: { result: 'Failed' } },
    ],
    machineResults: async (id) =>
      id === 's1' ? [{ name: 'tg01', result: 'success' }, { name: 'tg02', result: 'failed', reason: 'Snapshot failed' }] : [{ name: 'tg02', result: 'success' }],
  };
  const server = await readMachinesServer('veeam01', reader, 'machines', AT, TZ);
  const [job] = server.jobs;
  assert.deepEqual(job.lastRun, { at: Date.parse('2026-12-01T23:05:00+05:00'), result: 'success' });
  assert.deepEqual(job.tasks.map(({ name, result }) => `${name}:${result}`), ['tg01:success', 'tg02:success']);
  const report = machinesReportOf({ at: AT, servers: [server], scope: ['veeam01'] });
  assert.deepEqual(report.rows.map((row) => `${row.vm}:${row.stateText}`), ['tg01:свежая', 'tg02:свежая']);

  // A retry Veeam started later than the job's retry window says is not folded in; the schedule still owes tg01 nothing newer.
  retryEnd = '2026-12-01T23:50:00+05:00';
  const apart = await readMachinesServer('veeam01', reader, 'machines', AT, TZ);
  assert.equal(apart.jobs[0].lastRun.at, Date.parse('2026-12-02T00:31:00+05:00'));
  assert.deepEqual(machinesReportOf({ at: AT, servers: [apart], scope: ['veeam01'] }).rows.map((row) => `${row.vm}:${row.stateText}`), ['tg01:свежая', 'tg02:свежая']);
});

test('a server that will not give its points is read for the rest, and says what it did not give', async () => {
  const reader = {
    jobStates: async () => [],
    jobConfigurations: async () => [],
    jobConfiguration: async () => ({}),
    repositoryStates: async () => [],
    backups: async () => [{ id: 'b1', name: 'X' }],
    restorePoints: async () => { throw new Error('timeout of 30000ms exceeded'); },
    sessionsCreatedAfter: async () => [],
    machineResults: async () => [],
  };
  const server = await readMachinesServer('veeam01', reader, 'chains', AT, TZ);
  assert.equal(server.backups.length, 1);
  assert.equal(server.error, 'точки: timeout of 30000ms exceeded');
});

test('a server\'s address is what its name resolves to, or its address as written', async () => {
  assert.equal(await addressOf('https://10.1.2.3:9419'), '10.1.2.3');
  assert.match(await addressOf('https://localhost:9419'), /^(127\.0\.0\.1|::1)$/);
  assert.equal(await addressOf('not a url'), undefined);
});

test('/vms is about the Selected server, the one its name points at, or every server', () => {
  const servers = [
    { name: 'veeam01ast01', key: 'ast01' },
    { name: 'veeamtonit', key: 'tonit' },
  ];
  const store = { selectedServer: () => 'tonit' };
  const reports = { asked: (estate) => ({ text: `ВМ ${estate ? estate.name : 'все'}`, later: async () => ({ text: 'pdf' }) }) };
  const answers = new EstateAnswers(estatesOf(servers), store, undefined, undefined, undefined, undefined, reports);
  assert.equal(answers.machines('').text, 'ВМ veeamtonit');
  assert.equal(answers.machines('ast').text, 'ВМ veeam01ast01');
  assert.equal(answers.machines('Все').text, 'ВМ все');
  const none = answers.machines('baas');
  assert.match(none.text, /Сервера «baas» нет/);
  assert.equal(none.later, undefined);
});

/* ------------------------------------------------------------------ *
 * The menu: 📄 asks which report, then which server
 * ------------------------------------------------------------------ */

const FORUM = { id: Number(CHAT), type: 'supergroup', is_forum: true };
const typed = (w, text) => w.updates.handleUpdate({
  update_id: Math.floor(Math.random() * 1e6),
  message: { message_id: 50, message_thread_id: 1, is_topic_message: true, text, chat: FORUM },
});
const labels = (markup) => markup.keyboard.map((row) => row.map((key) => key.text));

test('the 📄 key asks which report; the VM key offers every server and all of them; a key sends a PDF and an Excel', async () => {
  const w = world();
  await typed(w, '📄 Отчёт');
  assert.deepEqual(labels(w.api.sent().at(-1).reply_markup), [['💻 ВМ под бэкапом'], ['🗃 Репозитории'], ['♻️ Восстановления'], ['⬅️ На главную']]);

  await typed(w, '💻 ВМ под бэкапом');
  const menu = w.api.sent().at(-1);
  assert.match(menu.text, /^💻 <b>ВМ под бэкапом<\/b>/);
  const keys = labels(menu.reply_markup).flat();
  assert.ok(keys.some((key) => /^💻 (?!Все|ВМ)/.test(key)), keys.join());
  assert.deepEqual(labels(menu.reply_markup).slice(-2), [['💻 Все серверы'], ['⬅️ На главную']]);
  assert.equal(menu.reply_markup.selective, true);

  w.api.reset();
  await typed(w, '💻 Все серверы');
  await w.commands.settled();
  const [coming] = w.api.sent();
  assert.equal(coming.text, ['⏳ <b>Готовлю ВМ все</b>', '⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜', '', '▫️ Серверы', '▫️ PDF и Excel'].join('\n'));
  // Telegram edits no message a keyboard came under: the menu comes with the files.
  assert.equal(coming.reply_markup, undefined);
  const files = w.api.of('sendDocument');
  assert.deepEqual(files.map((file) => file.document.filename), ['vms.pdf', 'vms.xlsx']);
  assert.deepEqual(labels(files[0].reply_markup)[0], ['🖥 Серверы', '📄 Отчёт'], 'и главное меню вернулось');
  assert.equal(files[1].caption, 'Excel');
  // And the message that said it was coming says it is done.
  const edits = w.api.of('editMessageText');
  assert.ok(edits.length && edits.every((edit) => edit.message_id === edits[0].message_id && String(edit.chat_id) === String(CHAT)), 'one message, edited');
  assert.match(edits.at(-1).text, /^✅ <b>Готово: ВМ все<\/b> — за \d+ с\. PDF и Excel ниже\.$/);
});

test('a report that fails says so in the message that said it was coming, and why below it', async () => {
  const w = world();
  await typed(w, '/vms сломан');
  await w.commands.settled();
  const [coming, failed] = w.api.sent();
  assert.match(coming.text, /^⏳ <b>Готовлю ВМ сломан<\/b>/);
  assert.match(failed.text, /Не удалось ответить[\s\S]*Veeam не ответил/);
  assert.deepEqual(w.api.of('sendDocument'), []);
  assert.match(w.api.of('editMessageText').at(-1).text, /^❌ <b>Не получилось: ВМ сломан<\/b> — через \d+ с\. Почему — ниже\.$/);
});

/* ------------------------------------------------------------------ *
 * Waiting for less: the message that shows how far it has got,
 * what a server never answered, and what was read a moment ago
 * ------------------------------------------------------------------ */

const { waitingText, endedText, durationWords, WaitingMessage } = require('../dist/updates/waiting');
const { MachinesReports, MachinesSteps } = require('../dist/estate/machines-reports');
const { VeeamApiError } = require('../dist/veeam/api.error');

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the message says the steps, how much of them is done, how long it has gone and took last time', () => {
  const waiting = { what: 'список ВМ под бэкапом veeam01', steps: [], before: 25_000, note: 'Придут PDF и Excel.' };
  const steps = [
    { text: 'veeam01: как прошли последние запуски — 40 из 80', state: 'now', part: 0.5 },
    { text: 'Остальные серверы — 4 из 4', state: 'done' },
    { text: 'Размеры старых цепочек', state: 'next' },
    { text: 'PDF и Excel', state: 'next' },
  ];
  assert.equal(
    waitingText(waiting, steps, 14_200),
    [
      '⏳ <b>Готовлю список ВМ под бэкапом veeam01</b>',
      '🟩🟩🟩⬜⬜⬜⬜⬜⬜⬜',
      '',
      '⏳ veeam01: как прошли последние запуски — 40 из 80',
      '✅ Остальные серверы — 4 из 4',
      '▫️ Размеры старых цепочек',
      '▫️ PDF и Excel',
      '',
      'Прошло 14 с · в прошлый раз 25 с',
      'Придут PDF и Excel.',
    ].join('\n'),
  );
  // Said at once: nothing gone yet, only how long it took last time.
  assert.match(waitingText(waiting, steps, 0), /\nВ прошлый раз заняло 25 с\.\n/);
  assert.equal(durationWords(75_000), '1 мин 15 с');
  assert.equal(durationWords(120_000), '2 мин');
  assert.equal(endedText({ ...waiting, sent: 'PDF и Excel ниже.' }, 'sent', 18_000), '✅ <b>Готово: список ВМ под бэкапом veeam01</b> — за 18 с. PDF и Excel ниже.');
  assert.match(endedText(waiting, 'unsent', 1_000), /^❌ <b>Не отправил/);
});

test('the message is edited as the steps move, not more often than the pace, and says once it is done', async () => {
  const edits = [];
  const took = [];
  const waiting = { what: 'ВМ', steps: [{ text: 'Серверы', state: 'next' }], took: (ms) => took.push(ms) };
  const shown = new WaitingMessage(waiting, async (text) => (edits.push(text), true), Date.now(), { gap: 30, tick: 1_000 });
  // Moves faster than the pace are said as one edit: the last.
  shown.moved([{ text: 'Серверы — 1 из 3', state: 'now', part: 1 / 3 }]);
  shown.moved([{ text: 'Серверы — 2 из 3', state: 'now', part: 2 / 3 }]);
  await pause(60);
  assert.equal(edits.length, 1, edits.join('\n---\n'));
  assert.match(edits[0], /⏳ Серверы — 2 из 3/);
  assert.match(edits[0], /^⏳ <b>Готовлю ВМ<\/b>\n🟩🟩🟩🟩🟩🟩⬜⬜⬜⬜\n/);
  shown.moved([{ text: 'Серверы — 3 из 3', state: 'done' }]);
  await pause(60);
  assert.equal(edits.length, 2);
  await shown.ended('sent');
  assert.match(edits.at(-1), /^✅ <b>Готово: ВМ<\/b> — за \d+ с\.$/);
  assert.equal(took.length, 1);
  // Ended: what moves after is not said.
  shown.moved([{ text: 'поздно', state: 'now' }]);
  await pause(60);
  assert.equal(edits.length, 3);
});

/** A reader of a server whose job list never answers, nor one job's settings: 66 and its switched-off replicas. */
const silentServer = (asked) => {
  const timedOut = () => new VeeamApiError('The Veeam server did not respond within 20000 ms', null, true);
  return {
    jobStates: async () => [
      { id: 'j1', name: 'ALM_DC', type: 'Backup', status: 'active', result: 'success' },
      { id: 'r1', name: 'OFD-VDC (reserv)', type: 'VSphereReplica', status: 'disabled', result: 'none' },
    ],
    jobConfigurations: async (timeoutMs) => {
      asked.push(`list:${timeoutMs}`);
      throw timedOut();
    },
    jobConfiguration: async (id, timeoutMs) => {
      asked.push(`config:${id}:${timeoutMs}`);
      if (id === 'r1') throw timedOut();
      return { id, name: 'ALM_DC', type: 'Backup', schedule: { runAutomatically: true, daily: { isEnabled: true, dailyKind: 'Everyday', localTime: '22:00' } }, virtualMachines: { includes: [{ name: 'dc01', hostName: 'vc01', type: 'VirtualMachine' }] } };
    },
    repositoryStates: async () => [],
    backups: async () => [],
    restorePoints: async () => [],
    sessionsCreatedAfter: async () => [{ id: 's1', jobId: 'j1', sessionType: 'BackupJob', creationTime: '2026-12-02T22:00:00+05:00', endTime: '2026-12-02T22:20:00+05:00', result: { result: 'Success' } }],
    machineResults: async () => [{ name: 'dc01', result: 'success' }],
  };
};

test('a job list or a job\'s settings a server never answered are not waited for again for a while', async () => {
  const asked = [];
  const stages = [];
  const habits = { silentJobs: new Map() };
  const first = await readMachinesServer('srv-vbr-alm-dc', silentServer(asked), 'machines', AT, TZ, { habits, told: (stage) => stages.push(stage) });
  // The list waits twenty seconds, not thirty; a job's settings ten.
  assert.deepEqual(asked, ['list:20000', 'config:j1:10000', 'config:r1:10000']);
  assert.equal(first.jobs[0].includes[0].name, 'dc01');
  assert.match(first.error, /настройки 1 заданий не прочитаны/);
  assert.equal(habits.listSilentUntil, AT + 6 * HOUR);
  assert.deepEqual([...habits.silentJobs], [['r1', AT + 6 * HOUR]]);
  assert.deepEqual(stages.at(-1), { stage: 'runs', done: 1, of: 1 });
  assert.ok(stages.some((stage) => stage.stage === 'configurations' && stage.done === 2 && stage.of === 2));

  // An hour later: each job's settings, without the list and without the job that hung.
  asked.length = 0;
  const again = await readMachinesServer('srv-vbr-alm-dc', silentServer(asked), 'machines', AT + HOUR, TZ, { habits });
  assert.deepEqual(asked, ['config:j1:10000']);
  assert.equal(again.error, 'настройки 1 заданий не прочитаны', 'the job skipped is still said not read');
  assert.equal(again.chainsIncomplete, undefined);

  // Six hours on, both are asked again.
  asked.length = 0;
  await readMachinesServer('srv-vbr-alm-dc', silentServer(asked), 'machines', AT + 7 * HOUR, TZ, { habits });
  assert.deepEqual(asked, ['list:20000', 'config:j1:10000', 'config:r1:10000']);
});

test('a list that failed but answered is asked again next time: only one that never answered is not', async () => {
  const asked = [];
  const reader = { ...silentServer(asked), jobConfigurations: async () => { asked.push('list'); throw new VeeamApiError('HTTP 500', 500); } };
  const habits = { silentJobs: new Map() };
  await readMachinesServer('veeam01', reader, 'machines', AT, TZ, { habits });
  assert.equal(habits.listSilentUntil, undefined);
});

test('an old chain\'s size read once is taken for a day, and the count says how many were', async () => {
  const reading = twoServers();
  reading.servers[1].backups.push({ id: 'c2', name: 'OLD_JOB', repositoryId: 'rB', points: [...points('o1', 400 * 24, 410 * 24)] });
  let asked = 0;
  const readers = new Map(['veeam01', 'veeam02'].map((name) => [name, { backupFiles: async () => (asked++, [{ backupSize: 2 * GB }]) }]));
  const known = new Map();
  const counts = [];
  await readChainSizes(reading, readers, { known, told: (...count) => counts.push(count) });
  const chains = oldChainViews(reading).length;
  assert.equal(asked, chains);
  assert.deepEqual(counts.at(-1), [chains, chains, 0]);

  // The next report: every size from memory, nothing asked.
  const next = twoServers();
  next.servers[1].backups.push({ id: 'c2', name: 'OLD_JOB', repositoryId: 'rB', points: [...points('o1', 400 * 24, 410 * 24)] });
  counts.length = 0;
  await readChainSizes(next, readers, { known, told: (...count) => counts.push(count) });
  assert.equal(asked, chains);
  assert.deepEqual(counts, [[chains, chains, chains]]);
  assert.equal(chainsOf(next).chains.find((chain) => chain.name === 'OLD_JOB').size, 2 * GB);

  // A day on, read again.
  const later = { ...twoServers(), at: AT + DAY };
  await readChainSizes(later, readers, { known });
  assert.equal(asked, 2 * chains);
});

test('the steps of the VM report: one server\'s reads counted, the others, the sizes, the files', () => {
  const told = [];
  const steps = new MachinesSteps(['veeam01'], ['veeam02', 'veeam03'], (now) => told.push(now));
  assert.deepEqual(steps.steps().map((step) => step.state), ['next', 'next', 'next', 'next'], 'none begun when said');
  steps.begin();
  steps.reading({ stage: 'runs', done: 40, of: 80 });
  steps.other(true);
  assert.deepEqual(told.at(-1).slice(0, 2), [
    { text: 'veeam01: как прошли последние запуски — 40 из 80', state: 'now', part: 0.5, weight: 3 },
    { text: 'Остальные серверы, для старых цепочек — 1 из 2 (1 из памяти)', state: 'now', part: 0.5 },
  ]);
  steps.read('veeam01');
  steps.other(false);
  steps.sized(120, 169, 100);
  assert.deepEqual(told.at(-1).map((step) => [step.state, step.text]), [
    ['done', 'veeam01: задания, запуски и точки'],
    ['done', 'Остальные серверы, для старых цепочек — 2 из 2 (1 из памяти)'],
    ['now', 'Размеры старых цепочек — 120 из 169 (100 из памяти)'],
    ['next', 'PDF и Excel'],
  ]);
  steps.print();
  assert.equal(told.at(-1).at(-1).state, 'now');

  // Every server: which are still awaited.
  const every = new MachinesSteps(['veeam01', 'srv-vbr-alm-dc'], []);
  every.begin();
  every.read('veeam01');
  assert.deepEqual(every.steps()[0], { text: 'Серверы: задания, запуски и точки — 1 из 2 · жду srv-vbr-alm-dc', state: 'now', part: 0.5, weight: 3 });
  // The bar by weight: the server, three of seven, half done; the others, one, done; the sizes, two, and the files, one, to come.
  const weighed = [
    { text: 'veeam01', state: 'now', part: 0.5, weight: 3 },
    { text: 'другие', state: 'done' },
    { text: 'размеры', state: 'next', weight: 2 },
    { text: 'PDF', state: 'next' },
  ];
  assert.match(waitingText({ what: 'ВМ', steps: [] }, weighed, 2000), /\n🟩🟩🟩⬜⬜⬜⬜⬜⬜⬜\n/);
});

test('the next report within ten minutes takes the other servers as read, and reads its own server afresh', async () => {
  const reads = { veeam01: 0, veeam02: 0 };
  const readerOf = (name) => ({
    jobStates: async () => (reads[name]++, []),
    jobConfigurations: async () => [],
    jobConfiguration: async () => ({}),
    repositoryStates: async () => [],
    backups: async () => [],
    restorePoints: async () => [],
    sessionsCreatedAfter: async () => [],
    machineResults: async () => [],
    backupFiles: async () => [],
  });
  const estates = { all: ['veeam01', 'veeam02'].map((name) => ({ name, key: name, baseUrl: 'https://10.0.0.1:9419', reader: readerOf(name) })) };
  const config = { getOrThrow: () => ({ timezone: TZ }) };
  const printer = { print: async () => Buffer.from('%PDF') };
  const reports = new MachinesReports(config, estates, printer);

  const asked = reports.asked(estates.all[0]);
  assert.equal(asked.waiting.what, 'список ВМ под бэкапом veeam01');
  assert.equal(asked.waiting.before, undefined);
  const told = [];
  const answer = await asked.later((steps) => told.push(steps));
  assert.match(answer.document.filename, /\.pdf$/);
  assert.deepEqual(reads, { veeam01: 1, veeam02: 1 });
  assert.equal(told.at(-1).at(-1).state, 'now', 'the files under way last');
  asked.waiting.took(14_000);
  assert.equal(reports.asked(estates.all[0]).waiting.before, 14_000, 'how long it took is said next time');

  // About veeam02 now: veeam01 was read a moment ago, veeam02 is read afresh.
  await reports.answer(estates.all[1]);
  assert.deepEqual(reads, { veeam01: 1, veeam02: 2 });
  // About veeam01 again: its own read afresh, veeam02 taken.
  await reports.answer(estates.all[0]);
  assert.deepEqual(reads, { veeam01: 2, veeam02: 2 });
  // Every server: all of them afresh.
  await reports.answer(undefined);
  assert.deepEqual(reads, { veeam01: 3, veeam02: 3 });
});

test('a report\'s steps: begun, counted as reads come back — failed ones too — and done', async () => {
  const { Steps, countedReads } = require('../dist/estate/steps');
  const told = [];
  const steps = new Steps({ read: 'BAAS: задания, запуски, точки и прокси', pdf: 'PDF' }, (now) => told.push(now));
  assert.deepEqual(steps.steps.map((step) => step.state), ['next', 'next']);
  steps.begin('read');
  const counted = countedReads(3, (done, of) => steps.count('read', done, of));
  await Promise.allSettled([counted(Promise.resolve(1)), counted(Promise.reject(new Error('no'))), counted(pause(5))]);
  await pause(1);
  assert.deepEqual(told.at(-1)[0], { text: 'BAAS: задания, запуски, точки и прокси — 3 из 3', state: 'done', part: 1 });
  assert.ok(told.some((now) => now[0].text.endsWith('— 2 из 3') && now[0].state === 'now'));
  steps.begin('pdf');
  assert.deepEqual(steps.steps.map((step) => step.state), ['done', 'now']);
});
