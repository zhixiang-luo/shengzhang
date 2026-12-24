import { importMappingSchema, type ImportMapping } from '@shengzhang/contracts';
import { parseAmountInput } from '@shengzhang/domain';
import { MAX_IMPORT_FILE_BYTES, MAX_IMPORT_ROWS, MAX_IMPORT_COLUMNS, MAX_IMPORT_CELL } from './limits';
import { readWorkbook } from './xlsx';

export type ImportSheet = { name: string; rows: string[][]; csv?: true };
export type ImportRow = {
  row: number;
  type: 'expense' | 'income';
  amountMinor: number;
  occurredAt: string;
  note: string;
  category: string;
  subcategory: string;
  externalId: string;
};
export { MAX_IMPORT_FILE_BYTES } from './limits';

function decodeCsv(bytes: Uint8Array): string {
  // Some native TextDecoder implementations support only UTF-8. Reject a lossy decode.
  for (const encoding of ['utf-8', 'gb18030']) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      if (!/[\u0000\ufffd]/u.test(text)) return text.replace(/^\uFEFF/, '');
    } catch {
      /* Try the next available decoder. */
    }
  }
  throw new Error('文件编码无法识别，请另存为 UTF-8 CSV');
}

function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false,
    closed = false;
  function finishCell() {
    if (row.length >= MAX_IMPORT_COLUMNS) throw new Error('每行最多支持 64 列');
    row.push(cell);
    cell = '';
    closed = false;
  }
  function finishRow() {
    finishCell();
    if (rows.length >= MAX_IMPORT_ROWS) throw new Error('文件行数过多，请拆分后导入');
    rows.push(row);
    row = [];
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === ',') finishCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      finishRow();
    } else if (ch === '"' && !cell && !closed) quoted = true;
    else if (closed || ch === '"') throw new Error('CSV 引号格式有误');
    else cell += ch;
    if (cell.length > MAX_IMPORT_CELL) throw new Error('单元格文本过长');
  }
  if (quoted) throw new Error('CSV 引号未闭合');
  if (row.length || cell || closed) finishRow();
  return rows;
}

function readJson(text: string): string[][] {
  let records: unknown;
  try {
    records = JSON.parse(text);
  } catch {
    throw new Error('JSON 格式有误');
  }
  if (!Array.isArray(records) || !records.length || records.length >= MAX_IMPORT_ROWS) {
    throw new Error('JSON 须为最多 10000 条的账单对象数组。声账备份请使用恢复入口');
  }
  const headers = new Set<string>();
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('JSON 账单格式有误');
    for (const [key, value] of Object.entries(record)) {
      headers.add(key);
      if (headers.size > MAX_IMPORT_COLUMNS || key.length > MAX_IMPORT_CELL) throw new Error('JSON 表头过大');
      if (
        value !== null &&
        (typeof value === 'object' ||
          String(value).length > MAX_IMPORT_CELL ||
          (typeof value === 'number' &&
            (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)))
      ) {
        throw new Error('请使用扁平的 JSON 账单，长订单号请保存为文本');
      }
    }
  }
  const keys = [...headers];
  return [
    keys,
    ...records.map((record) =>
      keys.map((key) => (Object.hasOwn(record, key) ? String(record[key] ?? '') : '')),
    ),
  ];
}

export function parseImportFile(name: string, bytes: Uint8Array): ImportSheet[] {
  if (!bytes.byteLength || bytes.byteLength > MAX_IMPORT_FILE_BYTES)
    throw new Error('请选择 5 MB 以内的非空文件');
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'xlsx') return readWorkbook(bytes);
  if (ext !== 'csv' && ext !== 'json') throw new Error('支持 CSV、XLSX 或扁平 JSON 账单');
  const text = decodeCsv(bytes);
  const rows = ext === 'json' ? readJson(text) : readCsv(text);
  if (!rows.some((row) => row.some((cell) => cell.trim()))) throw new Error('文件中没有数据');
  return [{ name, rows, ...(ext === 'csv' ? { csv: true as const } : {}) }];
}

function occurrence(date: string, time: string): string {
  const normalized = date
    .replace(/年|月/g, '-')
    .replace(/日/g, '')
    .replace(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})/, '$1-$2-$3');
  const value = time ? `${normalized} ${time}` : normalized;
  const match =
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(
      value,
    );
  if (!match) throw new Error('日期或时间格式无法识别');
  const [, y, m, d, h = '0', min = '0', s = '0', ms = '', zone] = match;
  const wall = new Date(Date.UTC(+y, +m - 1, +d, +h, +min, +s, Number(ms.padEnd(3, '0'))));
  if (
    wall.getUTCFullYear() !== +y ||
    wall.getUTCMonth() !== +m - 1 ||
    wall.getUTCDate() !== +d ||
    +h > 23 ||
    +min > 59 ||
    +s > 59
  )
    throw new Error('日期或时间无效');
  if (!zone) {
    const local = new Date(+y, +m - 1, +d, +h, +min, +s, wall.getUTCMilliseconds());
    if (local.getHours() !== +h) throw new Error('该本地时间不存在');
    return local.toISOString();
  }
  if (zone === 'Z') return wall.toISOString();
  const hours = Number(zone.slice(1, 3)),
    minutes = Number(zone.slice(4));
  if (hours > 23 || minutes > 59) throw new Error('时区无效');
  const offset = (hours * 60 + minutes) * (zone[0] === '+' ? 1 : -1);
  return new Date(+wall - offset * 60000).toISOString();
}

function signedAmount(raw: string): number {
  const text = raw.normalize('NFKC').replace(/^([¥￥])([+-])/, '$2$1');
  const unsigned = text.replace(/^[+-]/, '');
  if (unsigned.includes(',') && !/^[¥￥]?\s*\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\s*元?$/.test(unsigned))
    throw new Error('金额分隔符有误');
  const result = parseAmountInput(unsigned.replace(/,/g, ''));
  if (result.ok) return text.startsWith('-') ? -result.cents : result.cents;
  if (result.issue === 'zero') return 0;
  throw new Error('金额无效，请使用元并最多保留两位小数');
}
const directionNames: Record<string, ImportRow['type']> = {
  收入: 'income',
  入账: 'income',
  收款: 'income',
  income: 'income',
  credit: 'income',
  支出: 'expense',
  出账: 'expense',
  付款: 'expense',
  expense: 'expense',
  debit: 'expense',
};
const completed = new Set([
  '交易成功',
  '支付成功',
  '已支付',
  '已付款',
  '已收款',
  '已到账',
  '已完成',
  '成功',
  '完成',
  '收入',
  '支出',
  'success',
  'completed',
  'paid',
  'settled',
]);

export function normalizeImportRows(
  sheet: ImportSheet,
  headerIndex: number,
  mapping: ImportMapping,
  positiveIs: ImportRow['type'],
) {
  if (
    !Number.isInteger(headerIndex) ||
    headerIndex < 0 ||
    headerIndex >= sheet.rows.length ||
    !importMappingSchema.safeParse(mapping).success ||
    Object.values(mapping).some((index) => index !== undefined && index >= sheet.rows[headerIndex].length)
  ) {
    throw new Error('请检查表头行和列映射');
  }
  const valid: ImportRow[] = [],
    invalid: { row: number; reason: string }[] = [];
  for (let i = headerIndex + 1; i < sheet.rows.length; i++) {
    const cells = sheet.rows[i];
    if (!cells.some((cell) => cell.trim())) continue;
    // A stray comma can split the amount and shift every later field, including
    // the external ID. Sparse XLSX rows legitimately omit trailing blank cells.
    if (sheet.csv && cells.length !== sheet.rows[headerIndex].length) {
      invalid.push({ row: i + 1, reason: '列数与表头不一致。请检查金额或备注中的逗号，用英文双引号包住含逗号的内容。' });
      continue;
    }
    const get = (field: keyof ImportMapping) => (cells[mapping[field] ?? -1] ?? '').trim();
    try {
      const currency = get('currency').toUpperCase();
      if (
        mapping.currency !== undefined &&
        !['CNY', 'RMB', '人民币', '人民币元', '元', '¥', '￥'].includes(currency)
      )
        throw new Error('仅支持已确认的人民币交易');
      if (mapping.status !== undefined && !completed.has(get('status').toLowerCase()))
        throw new Error('交易状态未确认完成');
      const direction = get('direction').toLowerCase();
      const explicit = Object.hasOwn(directionNames, direction) ? directionNames[direction] : undefined;
      if (mapping.direction !== undefined && !explicit)
        throw new Error('未识别收支方向，或属于转账、不计收支');
      if (/^(?:转账|账户互转|内部转账|transfer)$/i.test(get('category'))) throw new Error('暂不支持转账');
      let type: ImportRow['type'], amountMinor: number;
      if (mapping.amount !== undefined) {
        const amount = signedAmount(get('amount'));
        type = explicit ?? (amount >= 0 ? positiveIs : positiveIs === 'income' ? 'expense' : 'income');
        amountMinor = Math.abs(amount);
      } else {
        const income = get('income') ? signedAmount(get('income')) : 0;
        const expense = get('expense') ? signedAmount(get('expense')) : 0;
        if (income < 0 || expense < 0 || (income > 0 && expense > 0)) throw new Error('收入、支出列存在冲突');
        type = income > 0 ? 'income' : 'expense';
        if (explicit && explicit !== type) throw new Error('收支方向与金额列冲突');
        amountMinor = income + expense;
      }
      if (!amountMinor) throw new Error('金额必须大于零');
      valid.push({
        row: i + 1,
        type,
        amountMinor,
        occurredAt: occurrence(get('date'), get('time')),
        note: get('note'),
        category: get('category'),
        subcategory: get('subcategory'),
        externalId: get('externalId'),
      });
    } catch (error) {
      invalid.push({ row: i + 1, reason: error instanceof Error ? error.message : '无法解析此行' });
    }
  }
  return { valid, invalid };
}
