import { CHAIN_KINDS, chainNote } from './machines-report-page';
import { MachinesReport, MachineState } from './machines-report';
import { stampOf } from './report-envelope';
import { Cell, CellStyle, workbook } from './xlsx';

/**
 * The VM report as an Excel workbook, beside its PDF: the same rows, to
 * filter and sort. Three sheets — what it comes to, every machine, the old
 * chains with where in Veeam each kind is deleted.
 */

const HEAD: CellStyle = { bold: true, color: 'FFFFFF', fill: '8C8C8C', wrap: true };
const FILL: Partial<Record<MachineState, string>> = { warn: 'FFF3E8', crit: 'FDECEB' };
const GB = 2 ** 30;

/** Whole gigabytes, which Excel sums and sorts. */
const gigabytes = (bytes: number | undefined): number | undefined => (bytes ? Math.max(1, Math.round(bytes / GB)) : undefined);
/**
 * How far the operator's clock is ahead of UTC at `at`: Excel keeps no zone,
 * so a date goes in as what that clock showed.
 */
const offsetOf = (at: number, timezone: string): number => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(at))
      .map((part) => [part.type, part.value]),
  );
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(at / 1000) * 1000;
};

export const machinesWorkbook = (report: MachinesReport, timezone: string): Buffer => {
  const date = (at: number | undefined, format: 'date' | 'datetime', fill?: string): Cell => ({
    value: at ? new Date(at + offsetOf(at, timezone)) : null,
    style: { format, ...(fill ? { fill } : {}) },
  });
  const stamp = stampOf(report.at, timezone);
  const rows = report.rows;
  const count = (state: MachineState) => rows.filter((row) => row.state === state).length;

  const summary: Cell[][] = [
    [{ value: `ВМ под бэкапом · ${report.every ? 'все серверы' : report.title}`, style: { bold: true, size: 14, color: '00B336' } }],
    [{ value: `Данные Veeam на ${stamp}`, style: { italic: true, color: '5F5F5F' } }],
    [],
    ...([
      ['ВМ под бэкапом', rows.length],
      ['Включённых заданий', report.jobs],
      ['Точка свежая', count('ok')],
      ['Точка старая или предупреждение', count('warn')],
      ['Ошибка или нет точки', count('crit')],
      ['Вручную, реплика или копия', count('neutral')],
      ['ВМ в двух заданиях по расписанию', report.twice.filter((one) => !one.manual).length],
      ['ВМ ещё и в ручном задании', report.twice.filter((one) => one.manual).length],
      ['Старых цепочек на диске', report.chains.filter((chain) => chain.kind !== 'removed').length],
      ['Их объём, ГБ (где известен)', gigabytes(report.chains.reduce((sum, chain) => sum + (chain.size ?? 0), 0)) ?? 0],
    ] as Array<[string, number]>).map(([key, value]): Cell[] => [key, { value, style: { format: 'integer' } }]),
    [],
    ['Сервер', 'Адрес', 'Заданий', 'ВМ', 'Прочитан'].map((value) => ({ value, style: HEAD })),
    ...report.servers.map((server): Cell[] => [server.name, server.address ?? '', server.jobs, server.machines, server.error ? `не полностью: ${server.error}` : 'да']),
    [],
    ['vCenter', 'ВМ', 'Объём, ГБ', 'Заданий'].map((value) => ({ value, style: HEAD })),
    ...report.vcenters.map((vcenter): Cell[] => [vcenter.name || 'не указан', vcenter.machines, gigabytes(vcenter.size), vcenter.jobs]),
  ];

  const machines: Cell[][] = [
    ['Сервер', 'vCenter', 'ВМ', 'Как взята', 'Задание', 'Тип', 'Репозиторий', 'Расписание', 'Хранит', 'Последняя точка', 'Точек', 'Объём, ГБ', 'Состояние', 'Почему', 'Запуск задания', 'Результат запуска'].map(
      (value) => ({ value, style: HEAD }),
    ),
    ...rows.map((row): Cell[] => {
      const fill = FILL[row.state];
      const cell = (value: Cell): Cell => (fill ? { value: value as string | number | null | undefined, style: { fill } } : value);
      return [
        cell(row.server),
        cell(row.vcenter),
        cell(row.vm),
        cell(row.via ?? ''),
        cell(row.job),
        cell(row.kind),
        cell(row.repository),
        cell(row.schedule),
        cell(row.retention),
        date(row.lastPoint, 'datetime', fill),
        cell(row.points || null),
        { value: gigabytes(row.size), style: { format: 'integer', ...(fill ? { fill } : {}) } },
        cell(row.stateText),
        cell(row.reason ?? ''),
        date(row.lastRun?.at, 'datetime', fill),
        cell(row.lastRun?.result ?? ''),
      ];
    }),
  ];

  const where = new Map(CHAIN_KINDS.map(({ kind, title, where }) => [kind, { title, where }]));
  const chains: Cell[][] = [
    ['Почему лежит', 'Цепочка или ВМ', 'Репозиторий', 'ВМ', 'Точек', 'Первая точка', 'Последняя точка', 'Не пополняется, дн.', 'Объём, ГБ', 'Числится на', 'Заметка', 'Как удалить'].map((value) => ({ value, style: HEAD })),
    ...report.chains.map((chain): Cell[] => {
      const idle = chain.last ? Math.floor((report.at - chain.last) / 86_400_000) : undefined;
      const fill = idle !== undefined && idle > 180 ? 'FDECEB' : undefined;
      const cell = (value: string | number | undefined): Cell => (fill ? { value, style: { fill } } : value);
      return [
        cell(where.get(chain.kind)?.title),
        cell(chain.name),
        cell(chain.repository),
        cell(chain.machines || undefined),
        cell(chain.points || undefined),
        date(chain.first, 'date', fill),
        date(chain.last, 'date', fill),
        cell(idle),
        { value: gigabytes(chain.size), style: { format: 'integer', ...(fill ? { fill } : {}) } },
        cell(chain.servers.join(', ')),
        cell(chainNote(chain, report.every)),
        cell(where.get(chain.kind)?.where),
      ];
    }),
  ];

  return workbook([
    { name: 'Сводка', widths: [36, 18, 14, 10, 40], rows: summary },
    { name: 'ВМ', head: true, widths: [16, 30, 34, 18, 30, 9, 26, 26, 11, 17, 8, 10, 20, 50, 17, 12], rows: machines },
    { name: 'Старые цепочки', head: true, widths: [28, 36, 26, 7, 8, 13, 13, 12, 11, 28, 40, 70], rows: chains },
  ]);
};
