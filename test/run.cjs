// One file per folder of src/, plus the two live renderers that already had
// their own. Running a single file no longer means running a quarter of the
// suite without noticing — use `npm test`.
require('./telegram.test.cjs');
require('./commands.test.cjs');
require('./monitor.test.cjs');
require('./estate.test.cjs');
require('./live.test.cjs');
require('./remembered-lookup.test.cjs');
require('./live-performance.test.cjs');
require('./live-repositories.test.cjs');
require('./veeam.test.cjs');
require('./reader.test.cjs');
require('./runs.test.cjs');
require('./repository-report.test.cjs');
require('./job-report.test.cjs');
require('./calendar.test.cjs');
require('./machines.test.cjs');
require('./topics.test.cjs');
require('./alerts.test.cjs');
require('./rich.test.cjs');
require('./restores.test.cjs');
require('./config.test.cjs');
require('./logging.test.cjs');
require('./servers.test.cjs');
require('./architecture.test.cjs');
