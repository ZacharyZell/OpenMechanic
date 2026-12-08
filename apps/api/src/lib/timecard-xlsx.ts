import { crc32 as nodeZlibCrc32 } from 'node:zlib';
import type {
  CommitTimecardDayInput,
  TimecardOvertimeRule,
  TimecardRoundingMode,
} from '@openmechanic/contracts';
import { calculateTimecardWeek, formatMinutesDecimalHours } from '@openmechanic/finance';
import { serializeCsvRfc4180 } from './csv.js';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  if (typeof nodeZlibCrc32 === 'function') {
    return nodeZlibCrc32(buf) >>> 0;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function stripXmlInvalidControlChars(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function escapeXmlText(raw: unknown): string {
  const cleaned = stripXmlInvalidControlChars(raw === null || raw === undefined ? '' : String(raw));
  return cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function inlineStrCell(ref: string, styleIdx: number, text: string): string {
  return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t xml:space="preserve">${escapeXmlText(
    text,
  )}</t></is></c>`;
}

function numberCell(ref: string, styleIdx: number, value: number | string): string {
  return `<c r="${ref}" s="${styleIdx}"><v>${value}</v></c>`;
}

function formulaCell(
  ref: string,
  styleIdx: number,
  formula: string,
  cachedValue: number | string,
): string {
  return `<c r="${ref}" s="${styleIdx}"><f>${escapeXmlText(formula)}</f><v>${cachedValue}</v></c>`;
}

function minutesToExcelTimeSerial(minutes: number | null): string | null {
  if (minutes === null) return null;
  return (minutes / 1440).toFixed(10);
}

function minutesToHoursNumberStr(minutes: number): string {
  return formatMinutesDecimalHours(minutes);
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

function buildStoreZipBuffer(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = computeCrc32(entry.data);
    const size = entry.data.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, entry.data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += 30 + nameBuf.length + size;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

export interface TimecardExportInput {
  employeeName: string;
  weekStartDate: string;
  roundingMode: TimecardRoundingMode;
  overtimeRule: TimecardOvertimeRule;
  days: readonly CommitTimecardDayInput[];
}

/**
 * Generates a zero-dependency OOXML `.xlsx` workbook with Excel formulas and cached numeric values.
 */
export function buildTimecardXlsxBuffer(input: TimecardExportInput): Buffer {
  const calc = calculateTimecardWeek(input.days, input.roundingMode, input.overtimeRule);

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Timecard" sheetId="1" r:id="rId1"/>
  </sheets>
  <calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  // Styles:
  // 0: default text, 1: bold title, 2: bold meta, 3: table header (white on slate),
  // 4: body text w/ border, 5: time h:mm AM/PM w/ border, 6: integer minutes w/ border,
  // 7: decimal hours 0.00 w/ border, 8: totals text, 9: totals int, 10: totals decimal hours,
  // 11: meal warning highlight text
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="0.00"/>
    <numFmt numFmtId="165" formatCode="h:mm AM/PM"/>
  </numFmts>
  <fonts count="4">
    <font><sz val="11"/><name val="Calibri"/><color rgb="FF0F172A"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FF0F172A"/></font>
    <font><b/><sz val="13"/><name val="Calibri"/><color rgb="FF0F172A"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="thin"><color rgb="FFCBD5E1"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="12">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="1" fontId="1" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="164" fontId="1" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"><alignment horizontal="right"/></xf>
    <xf numFmtId="0" fontId="1" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
  </cellXfs>
</styleSheet>`;

  const sheetRows: string[] = [];

  sheetRows.push(`<row r="1">${inlineStrCell('A1', 1, 'OpenMechanic Weekly Timecard')}</row>`);
  sheetRows.push(
    `<row r="2">${inlineStrCell('A2', 2, `Employee: ${input.employeeName}`)}${inlineStrCell(
      'C2',
      2,
      `Week Starting: ${input.weekStartDate}`,
    )}${inlineStrCell('F2', 2, `Rounding: ${input.roundingMode}`)}${inlineStrCell(
      'H2',
      2,
      `OT Rule: ${input.overtimeRule}`,
    )}</row>`,
  );

  const headers = [
    'Day',
    'Date',
    'AM In',
    'Lunch Out',
    'Lunch In',
    'PM Out',
    'Lunch (min)',
    'Net Worked (hrs)',
    'Regular (hrs)',
    'OT 1.5x (hrs)',
    'DT 2.0x (hrs)',
    'Notes',
  ];
  const colsLetters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'] as const;

  sheetRows.push(
    `<row r="4" ht="22" customHeight="1">${headers
      .map((h, i) => inlineStrCell(`${colsLetters[i]!}4`, 3, h))
      .join('')}</row>`,
  );

  const firstDayRow = 5;
  calc.days.forEach((d, idx) => {
    const r = firstDayRow + idx;
    const rawNote = input.days[idx]?.notes?.trim() ?? '';
    const noteText = [rawNote, d.mealBreakWarningMessage].filter(Boolean).join(' · ');

    const amInSer = minutesToExcelTimeSerial(d.amInMinutes);
    const lOutSer = minutesToExcelTimeSerial(d.lunchOutMinutes);
    const lInSer = minutesToExcelTimeSerial(d.lunchInMinutes);
    const pmOutSer = minutesToExcelTimeSerial(d.pmOutMinutes);

    const netDec = minutesToHoursNumberStr(d.netWorkedMinutes);
    const regDec = minutesToHoursNumberStr(d.regularMinutes);
    const otDec = minutesToHoursNumberStr(d.overtimeMinutes);
    const dtDec = minutesToHoursNumberStr(d.doubleTimeMinutes);

    const lunchFormula = `IF(AND(ISNUMBER(D${r}),ISNUMBER(E${r})),ROUND((E${r}-D${r})*1440,0),0)`;
    const netFormula = `IF(AND(ISNUMBER(C${r}),ISNUMBER(F${r})),MAX(0,ROUND((F${r}-C${r})*24,4)-G${r}/60),0)`;
    const regFormula = input.overtimeRule === 'ca_daily_8h' ? `MIN(8,H${r})` : `H${r}`;
    const otFormula = input.overtimeRule === 'ca_daily_8h' ? `MAX(0,MIN(4,H${r}-8))` : '0';
    const dtFormula = input.overtimeRule === 'ca_daily_8h' ? `MAX(0,H${r}-12)` : '0';

    const cells = [
      inlineStrCell(`A${r}`, 4, d.dayLabel),
      inlineStrCell(`B${r}`, 4, d.date),
      amInSer !== null ? numberCell(`C${r}`, 5, amInSer) : inlineStrCell(`C${r}`, 4, ''),
      lOutSer !== null ? numberCell(`D${r}`, 5, lOutSer) : inlineStrCell(`D${r}`, 4, ''),
      lInSer !== null ? numberCell(`E${r}`, 5, lInSer) : inlineStrCell(`E${r}`, 4, ''),
      pmOutSer !== null ? numberCell(`F${r}`, 5, pmOutSer) : inlineStrCell(`F${r}`, 4, ''),
      formulaCell(`G${r}`, 6, lunchFormula, d.lunchMinutes),
      formulaCell(`H${r}`, 7, netFormula, netDec),
      formulaCell(`I${r}`, 7, regFormula, regDec),
      formulaCell(`J${r}`, 7, otFormula, otDec),
      formulaCell(`K${r}`, 7, dtFormula, dtDec),
      inlineStrCell(`L${r}`, d.mealBreakWarning ? 11 : 4, noteText),
    ];

    sheetRows.push(`<row r="${r}">${cells.join('')}</row>`);
  });

  const lastDayRow = firstDayRow + calc.days.length - 1;
  const totalRow = lastDayRow + 1;
  const totalRegFormula =
    input.overtimeRule === 'standard_weekly_40h'
      ? `MIN(40,H${totalRow})`
      : `MIN(40,SUM(I${firstDayRow}:I${lastDayRow}))`;
  const totalOtFormula =
    input.overtimeRule === 'standard_weekly_40h'
      ? `MAX(0,H${totalRow}-40)`
      : `SUM(J${firstDayRow}:J${lastDayRow})+MAX(0,SUM(I${firstDayRow}:I${lastDayRow})-40)`;
  const totalDtFormula =
    input.overtimeRule === 'standard_weekly_40h'
      ? '0'
      : `SUM(K${firstDayRow}:K${lastDayRow})`;

  const totalCells = [
    inlineStrCell(`A${totalRow}`, 8, 'Weekly Totals'),
    inlineStrCell(`B${totalRow}`, 8, `${calc.formattedTotalHm} (${calc.formattedTotalDecimal}h)`),
    inlineStrCell(`C${totalRow}`, 8, ''),
    inlineStrCell(`D${totalRow}`, 8, ''),
    inlineStrCell(`E${totalRow}`, 8, ''),
    inlineStrCell(`F${totalRow}`, 8, ''),
    formulaCell(`G${totalRow}`, 9, `SUM(G${firstDayRow}:G${lastDayRow})`, calc.totalLunchMinutes),
    formulaCell(
      `H${totalRow}`,
      10,
      `SUM(H${firstDayRow}:H${lastDayRow})`,
      calc.formattedTotalDecimal,
    ),
    formulaCell(`I${totalRow}`, 10, totalRegFormula, calc.formattedTotalRegularDecimal),
    formulaCell(`J${totalRow}`, 10, totalOtFormula, calc.formattedTotalOvertimeDecimal),
    formulaCell(`K${totalRow}`, 10, totalDtFormula, calc.formattedTotalDoubleTimeDecimal),
    inlineStrCell(
      `L${totalRow}`,
      calc.mealWarningCount > 0 ? 11 : 8,
      calc.mealWarningCount > 0 ? `${calc.mealWarningCount} meal break flag(s)` : 'OK',
    ),
  ];
  sheetRows.push(`<row r="${totalRow}">${totalCells.join('')}</row>`);

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="1" max="1" width="14" customWidth="1"/>
    <col min="2" max="2" width="16" customWidth="1"/>
    <col min="3" max="6" width="13" customWidth="1"/>
    <col min="7" max="11" width="15" customWidth="1"/>
    <col min="12" max="12" width="32" customWidth="1"/>
  </cols>
  <sheetData>
    ${sheetRows.join('\n    ')}
  </sheetData>
</worksheet>`;

  return buildStoreZipBuffer([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelsXml, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') },
  ]);
}

/**
 * Generates an RFC-4180 formula-injection-neutralized CSV matching the workbook totals.
 */
export function buildTimecardCsvString(input: TimecardExportInput): string {
  const calc = calculateTimecardWeek(input.days, input.roundingMode, input.overtimeRule);
  const headers = [
    'Employee',
    'Week Start',
    'Day',
    'Date',
    'AM In',
    'Lunch Out',
    'Lunch In',
    'PM Out',
    'Lunch (min)',
    'Net Worked (hm)',
    'Net Worked (hrs)',
    'Regular (hrs)',
    'OT 1.5x (hrs)',
    'DT 2.0x (hrs)',
    'Notes',
  ];

  const rows: Array<Array<string | number>> = calc.days.map((d, idx) => {
    const rawNote = input.days[idx]?.notes?.trim() ?? '';
    const noteText = [rawNote, d.mealBreakWarningMessage].filter(Boolean).join(' · ');
    return [
      input.employeeName,
      input.weekStartDate,
      d.dayLabel,
      d.date,
      d.amInFormatted,
      d.lunchOutFormatted,
      d.lunchInFormatted,
      d.pmOutFormatted,
      d.lunchMinutes,
      d.formattedNetHm,
      d.formattedNetDecimal,
      minutesToHoursNumberStr(d.regularMinutes),
      minutesToHoursNumberStr(d.overtimeMinutes),
      minutesToHoursNumberStr(d.doubleTimeMinutes),
      noteText,
    ];
  });

  rows.push([
    input.employeeName,
    input.weekStartDate,
    'Weekly Totals',
    '',
    '',
    '',
    '',
    '',
    calc.totalLunchMinutes,
    calc.formattedTotalHm,
    calc.formattedTotalDecimal,
    calc.formattedTotalRegularDecimal,
    calc.formattedTotalOvertimeDecimal,
    calc.formattedTotalDoubleTimeDecimal,
    calc.mealWarningCount > 0 ? `${calc.mealWarningCount} meal break flag(s)` : 'OK',
  ]);

  return serializeCsvRfc4180(headers, rows);
}
