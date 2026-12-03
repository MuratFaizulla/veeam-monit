import { deflateRawSync } from 'zlib';

/**
 * An Excel workbook (.xlsx), written here rather than with a library.
 *
 * What the reports need of one is small: a few sheets of rows, a grey head
 * that stays put while the rows scroll, a filter on every column, widths, a
 * fill for a row that needs looking at, dates and numbers Excel sorts as
 * dates and numbers. A library for that brings dozens of packages to keep
 * free of advisories, for a bot whose dependencies are kept to a handful.
 *
 * An .xlsx is a zip of a few XML files. Strings go in the cells themselves
 * (inline), so there is no shared-string table to keep in step; styles are
 * collected as the cells name them.
 */

/** How a cell looks. Colours are RGB hex without `#`. */
export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  /** Font size in points; 11 when absent. */
  size?: number;
  color?: string;
  fill?: string;
  /** `date`, `datetime`, `integer` (with a thousands separator) or `decimal` (one place). */
  format?: 'date' | 'datetime' | 'integer' | 'decimal';
  wrap?: boolean;
}

export type CellValue = string | number | Date | null | undefined;

/** A cell: a bare value, or a value with how it looks. */
export type Cell = CellValue | { value: CellValue; style?: CellStyle };

export interface Sheet {
  /** Shown on its tab. Cut to 31 characters and cleared of what Excel refuses there. */
  name: string;
  /** Width of each column, in characters. */
  widths?: number[];
  rows: Cell[][];
  /** The first row as a head: it stays put while the rest scroll, and filters every column. */
  head?: boolean;
}

const FORMATS: Record<NonNullable<CellStyle['format']>, number> = { datetime: 164, date: 165, integer: 3, decimal: 166 };
const CUSTOM_FORMATS = [
  [164, 'dd.mm.yyyy hh:mm'],
  [165, 'dd.mm.yyyy'],
  [166, '#,##0.0'],
] as const;

/** The workbook's file. */
export const workbook = (sheets: Sheet[]): Buffer => {
  const styles = new Styles();
  const names = uniqueNames(sheets.map((sheet) => sheet.name));
  const sheetXml = sheets.map((sheet) => worksheet(sheet, styles));
  const files: Array<[string, string]> = [
    ['[Content_Types].xml', contentTypes(sheets.length)],
    ['_rels/.rels', ROOT_RELS],
    ['xl/workbook.xml', workbookXml(sheets, names)],
    ['xl/_rels/workbook.xml.rels', workbookRels(sheets.length)],
    ['xl/styles.xml', styles.xml()],
    ...sheetXml.map((xml, index): [string, string] => [`xl/worksheets/sheet${index + 1}.xml`, xml]),
  ];
  return zip(files.map(([name, xml]) => ({ name, data: Buffer.from(xml, 'utf8') })));
};

/* ------------------------------------------------------------------ *
 * Sheets
 * ------------------------------------------------------------------ */

/** The column letters of a 0-based index: 0 → A, 26 → AA. */
export const columnName = (index: number): string => {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

const worksheet = (sheet: Sheet, styles: Styles): string => {
  const width = Math.max(1, ...sheet.rows.map((row) => row.length));
  const last = `${columnName(width - 1)}${Math.max(1, sheet.rows.length)}`;
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => cellXml(`${columnName(c)}${r + 1}`, cell, styles))
        .join('');
      const tall = sheet.head && r === 0 ? ' ht="30" customHeight="1"' : '';
      return `<row r="${r + 1}"${tall}>${cells}</row>`;
    })
    .join('');
  const views = sheet.head
    ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    : '<sheetViews><sheetView workbookViewId="0"/></sheetViews>';
  const cols = sheet.widths?.length
    ? `<cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';
  const filter = sheet.head && sheet.rows.length ? `<autoFilter ref="A1:${last}"/>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${MAIN}" xmlns:r="${REL}"><dimension ref="A1:${last}"/>${views}${cols}<sheetData>${rows}</sheetData>${filter}</worksheet>`;
};

/** Days from Excel's epoch, which counts 1900 as a leap year, to 1970. */
const EPOCH_DAYS = 25569;

const cellXml = (ref: string, cell: Cell, styles: Styles): string => {
  const { value, style } = cell !== null && typeof cell === 'object' && !(cell instanceof Date) ? cell : { value: cell, style: undefined };
  const looks = value instanceof Date && !style?.format ? { ...style, format: 'datetime' as const } : style;
  const s = looks ? ` s="${styles.index(looks)}"` : '';
  if (value === null || value === undefined || value === '') return s ? `<c r="${ref}"${s}/>` : '';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return s ? `<c r="${ref}"${s}/>` : '';
    return `<c r="${ref}"${s}><v>${value.getTime() / 86_400_000 + EPOCH_DAYS}</v></c>`;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? `<c r="${ref}"${s}><v>${value}</v></c>` : `<c r="${ref}"${s}/>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
};

/** Text as XML holds it, without the control characters XML cannot hold at all. */
const xmlText = (text: string): string =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Sheet names Excel accepts: 31 characters, none of `[]:*?/\`, and no two alike. */
const uniqueNames = (wanted: string[]): string[] => {
  const taken = new Set<string>();
  return wanted.map((name, index) => {
    const base = (name.replace(/[[\]:*?/\\]/g, ' ').trim() || `Лист${index + 1}`).slice(0, 31);
    let candidate = base;
    for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${base.slice(0, 31 - String(n).length - 1)} ${n}`;
    taken.add(candidate.toLowerCase());
    return candidate;
  });
};

/* ------------------------------------------------------------------ *
 * Styles
 * ------------------------------------------------------------------ */

/** The styles the cells named, each once, in the order they were first named. */
class Styles {
  private readonly fonts: string[] = ['<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'];
  // The first two fills are Excel's own and must be there.
  private readonly fills: string[] = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  private readonly xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];

  index(style: CellStyle): number {
    const font = this.add(
      this.fonts,
      `<font>${style.bold ? '<b/>' : ''}${style.italic ? '<i/>' : ''}<sz val="${style.size ?? 11}"/>${style.color ? `<color rgb="FF${style.color.toUpperCase()}"/>` : ''}<name val="Calibri"/><family val="2"/></font>`,
    );
    const fill = style.fill
      ? this.add(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${style.fill.toUpperCase()}"/><bgColor indexed="64"/></patternFill></fill>`)
      : 0;
    const format = style.format ? FORMATS[style.format] : 0;
    const align = style.wrap ? '<alignment vertical="top" wrapText="1"/>' : '';
    return this.add(
      this.xfs,
      `<xf numFmtId="${format}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0"${format ? ' applyNumberFormat="1"' : ''}${font ? ' applyFont="1"' : ''}${fill ? ' applyFill="1"' : ''}${align ? ' applyAlignment="1">' + align + '</xf>' : '/>'}`,
    );
  }

  private add(list: string[], xml: string): number {
    const at = list.indexOf(xml);
    if (at !== -1) return at;
    list.push(xml);
    return list.length - 1;
  }

  xml(): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="${MAIN}"><numFmts count="${CUSTOM_FORMATS.length}">${CUSTOM_FORMATS.map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${xmlText(code)}"/>`).join('')}</numFmts><fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts><fills count="${this.fills.length}">${this.fills.join('')}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }
}

/* ------------------------------------------------------------------ *
 * The package around them
 * ------------------------------------------------------------------ */

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const contentTypes = (sheets: number): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${Array.from(
    { length: sheets },
    (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
  ).join('')}</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

const workbookXml = (sheets: Sheet[], names: string[]): string => {
  const filters = sheets
    .map((sheet, i) => {
      if (!sheet.head || !sheet.rows.length) return '';
      const width = Math.max(1, ...sheet.rows.map((row) => row.length));
      return `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xmlText(names[i].replace(/'/g, "''"))}'!$A$1:$${columnName(width - 1)}$${sheet.rows.length}</definedName>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="${MAIN}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${names
    .map((name, i) => `<sheet name="${xmlText(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('')}</sheets>${filters ? `<definedNames>${filters}</definedNames>` : ''}</workbook>`;
};

const workbookRels = (sheets: number): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PACKAGE_REL}">${Array.from(
    { length: sheets },
    (_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
  ).join('')}<Relationship Id="rId${sheets + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`;

/* ------------------------------------------------------------------ *
 * Zip
 * ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export const crc32 = (data: Buffer): number => {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** A zip of `files`, each deflated, as Excel reads one. Names are ASCII here. */
export const zip = (files: Array<{ name: string; data: Buffer }>): Buffer => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  // 1 January 2020, 00:00: a fixed date keeps two prints of one report byte for byte alike.
  const time = 0;
  const date = ((2020 - 1980) << 9) | (1 << 5) | 1;
  for (const { name, data } of files) {
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const fileName = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, fileName, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(fileName.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, fileName);
    offset += local.length + fileName.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
};
