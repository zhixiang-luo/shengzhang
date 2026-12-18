import { Unzip, UnzipInflate } from 'fflate/browser';
import { SaxesParser } from 'saxes';
import type { ImportSheet } from './files';
import { MAX_IMPORT_CELL, MAX_IMPORT_COLUMNS, MAX_IMPORT_ROWS } from './limits';

const maxInflatedBytes = 16 * 1024 * 1024;
const invalidWorkbook = () => new Error('XLSX 格式无效，请另存为标准 XLSX 或 UTF-8 CSV');

// XLSX files inside the mobile size limit use an ordinary single-disk ZIP directory.
function directoryEntryCount(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimum = Math.max(0, bytes.length - 22 - 65535);
  for (let at = bytes.length - 22; at >= minimum; at--) {
    if (view.getUint32(at, true) !== 0x06054b50 || at + 22 + view.getUint16(at + 20, true) !== bytes.length)
      continue;
    const count = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 12, true);
    const start = view.getUint32(at + 16, true);
    if (
      !count ||
      count > 512 ||
      view.getUint32(at + 4, true) !== 0 ||
      view.getUint16(at + 8, true) !== count ||
      start + size !== at
    )
      throw invalidWorkbook();
    if (size < count * 46 || view.getUint32(start, true) !== 0x02014b50) throw invalidWorkbook();
    return count;
  }
  throw invalidWorkbook();
}

/** Inflate only table parts, in small input slices. Count actual output independently of ZIP metadata. */
function extractXml(bytes: Uint8Array) {
  const expectedEntries = directoryEntryCount(bytes);
  const files = new Map<string, Uint8Array>();
  const seen = new Set<string>();
  let total = 0;
  const zip = new Unzip((entry) => {
    if (seen.has(entry.name) || seen.size >= 512) throw invalidWorkbook();
    seen.add(entry.name);
    if (
      !/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(
        entry.name,
      )
    )
      return;
    if ((entry.originalSize ?? 0) > maxInflatedBytes) throw new Error('XLSX 解压后过大');
    const chunks: Uint8Array[] = [];
    let size = 0;
    entry.ondata = (error, data, final) => {
      if (error) throw invalidWorkbook();
      size += data.length;
      total += data.length;
      if (total > maxInflatedBytes) throw new Error('XLSX 解压后过大');
      if (data.length) chunks.push(data);
      if (final) {
        if (entry.originalSize !== undefined && entry.originalSize !== size) throw invalidWorkbook();
        const joined = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          joined.set(chunk, offset);
          offset += chunk.length;
        }
        files.set(entry.name, joined);
      }
    };
    entry.start();
  });
  zip.register(UnzipInflate);
  for (let at = 0; at < bytes.length; at += 1024)
    zip.push(bytes.subarray(at, at + 1024), at + 1024 >= bytes.length);
  if (seen.size !== expectedEntries) throw invalidWorkbook();
  return files;
}

type XmlHandlers = {
  open?: (name: string, attrs: Record<string, string>, parent: string | undefined) => void;
  close?: (name: string, parent: string | undefined) => void;
  text?: (name: string, value: string) => void;
};
function walkXml(file: Uint8Array | undefined, handlers: XmlHandlers) {
  if (!file) throw invalidWorkbook();
  const parser = new SaxesParser({ xmlns: false });
  const path: string[] = [];
  parser.on('doctype', () => {
    throw invalidWorkbook();
  });
  parser.on('error', () => {
    throw invalidWorkbook();
  });
  parser.on('opentag', (tag) => {
    const name = tag.name.split(':').pop()!;
    if (path.length > 64) throw invalidWorkbook();
    handlers.open?.(name, tag.attributes, path[path.length - 1]);
    path.push(name);
  });
  parser.on('closetag', () => {
    const name = path.pop()!;
    handlers.close?.(name, path[path.length - 1]);
  });
  const text = (value: string) => handlers.text?.(path[path.length - 1], value);
  parser.on('text', text);
  parser.on('cdata', text);
  const decoded = new TextDecoder('utf-8').decode(file);
  if (decoded.includes('\uFFFD')) throw invalidWorkbook();
  parser.write(decoded).close();
}

function sharedStrings(file?: Uint8Array) {
  const values: string[] = [];
  if (!file) return values;
  let item = '',
    phonetic = false;
  walkXml(file, {
    open(name) {
      if (name === 'si') item = '';
      if (name === 'rPh') phonetic = true;
    },
    text(name, text) {
      if (name === 't' && !phonetic) item += text;
      if (item.length > MAX_IMPORT_CELL) throw new Error('单元格文本过长');
    },
    close(name) {
      if (name === 'rPh') phonetic = false;
      if (name === 'si') {
        if (values.length >= 200000) throw invalidWorkbook();
        values.push(item);
      }
    },
  });
  return values;
}

type DateStyle = 'date' | 'time' | 'datetime';
function dateStyles(file?: Uint8Array) {
  const styles: (DateStyle | undefined)[] = [];
  if (!file) return styles;
  const custom = new Map<string, string>();
  walkXml(file, {
    open(name, attrs, parent) {
      if (name === 'numFmt') custom.set(attrs.numFmtId, attrs.formatCode);
      if (name !== 'xf' || parent !== 'cellXfs') return;
      const id = Number(attrs.numFmtId);
      const format = (custom.get(attrs.numFmtId) ?? '').toLowerCase().replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
      const day =
        (id >= 14 && id <= 17) ||
        id === 22 ||
        (id >= 27 && id <= 31) ||
        (id >= 34 && id <= 36) ||
        (id >= 50 && id <= 58) ||
        /[yd]/.test(format);
      const clock =
        (id >= 18 && id <= 22) || id === 32 || id === 33 || (id >= 45 && id <= 47) || /[hs]/.test(format);
      styles.push(day ? (clock ? 'datetime' : 'date') : clock ? 'time' : undefined);
    },
  });
  return styles;
}

function excelDate(raw: string, style: DateStyle, epoch1904: boolean) {
  const serial = Number(raw);
  if (
    !Number.isFinite(serial) ||
    serial < 0 ||
    serial >= 2958466 ||
    (!epoch1904 && Math.floor(serial) === 60)
  )
    throw invalidWorkbook();
  const epoch = epoch1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30);
  const iso = new Date(epoch + Math.round(serial * 86400) * 1000).toISOString();
  if (style === 'time') return iso.slice(11, 19);
  // Preserve time even when the source cell displays only the date.
  return iso.slice(11, 19) === '00:00:00' ? iso.slice(0, 10) : iso.slice(0, 19).replace('T', ' ');
}

function sheetRows(
  file: Uint8Array | undefined,
  shared: string[],
  styles: (DateStyle | undefined)[],
  epoch1904: boolean,
) {
  const rows: string[][] = [];
  let row: string[] | undefined,
    cell: Record<string, string> | undefined,
    value = '',
    phonetic = false;
  walkXml(file, {
    open(name, attrs, parent) {
      if (name === 'row' && parent === 'sheetData') {
        const index = Number(attrs.r ?? rows.length + 1);
        if (!Number.isInteger(index) || index <= rows.length || index > MAX_IMPORT_ROWS)
          throw new Error('工作表行号无效或行数过多');
        while (rows.length < index - 1) rows.push([]);
        row = [];
        rows.push(row);
      }
      if (name === 'c' && row && parent === 'row') {
        cell = attrs;
        value = '';
      }
      if (cell && name === 'f') throw new Error('工作表含公式，请粘贴为值后导入');
      if (name === 'rPh') phonetic = true;
    },
    text(name, text) {
      if (cell && !phonetic && (name === 'v' || name === 't')) value += text;
      if (value.length > MAX_IMPORT_CELL) throw new Error('单元格文本过长');
    },
    close(name) {
      if (name === 'rPh') phonetic = false;
      if (name === 'row') row = undefined;
      if (name !== 'c' || !cell || !row) return;
      let index = row.length;
      if (cell.r) {
        const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(cell.r);
        if (!ref || Number(ref[2]) !== rows.length) throw invalidWorkbook();
        index = 0;
        for (const char of ref[1]) index = index * 26 + char.charCodeAt(0) - 64;
        index--;
      }
      if (index < row.length || index >= MAX_IMPORT_COLUMNS) throw new Error('工作表列号无效或超出 64 列');
      while (row.length < index) row.push('');
      if (cell.t === 's') {
        if (!/^\d+$/.test(value) || shared[Number(value)] === undefined) throw invalidWorkbook();
        value = shared[Number(value)];
      } else if (value && (!cell.t || cell.t === 'n')) {
        const style = styles[Number(cell.s ?? 0)];
        if (style) value = excelDate(value, style, epoch1904);
      }
      row.push(value);
      cell = undefined;
    },
  });
  return rows;
}

export function readWorkbook(bytes: Uint8Array): ImportSheet[] {
  const files = extractXml(bytes);
  let epoch1904 = false;
  const references: { id: string; name: string }[] = [];
  walkXml(files.get('xl/workbook.xml'), {
    open(tag, attrs, parent) {
      if (tag === 'workbookPr') epoch1904 = ['true', '1'].includes(attrs.date1904);
      if (tag === 'sheet' && parent === 'sheets' && !['hidden', 'veryHidden'].includes(attrs.state)) {
        if (references.length >= 16) throw new Error('一次最多导入 16 个工作表');
        const id = Object.keys(attrs).find((key) => key.endsWith(':id'));
        if (!id || !attrs.name) throw invalidWorkbook();
        references.push({ id: attrs[id], name: attrs.name });
      }
    },
  });
  const paths = new Map<string, string>();
  walkXml(files.get('xl/_rels/workbook.xml.rels'), {
    open(tag, attrs) {
      if (tag !== 'Relationship' || attrs.TargetMode === 'External') return;
      const path = attrs.Target?.startsWith('/') ? attrs.Target.slice(1) : `xl/${attrs.Target}`;
      if (/^xl\/worksheets\/[^/]+\.xml$/.test(path)) paths.set(attrs.Id, path);
    },
  });
  const shared = sharedStrings(files.get('xl/sharedStrings.xml'));
  const styles = dateStyles(files.get('xl/styles.xml'));
  const sheets = references
    .filter((ref) => paths.has(ref.id))
    .map((ref) => ({
      name: ref.name,
      rows: sheetRows(files.get(paths.get(ref.id)!), shared, styles, epoch1904),
    }));
  if (!sheets.length || !sheets.some((sheet) => sheet.rows.some((row) => row.some(Boolean))))
    throw new Error('XLSX 中没有可读取的数据表');
  return sheets;
}
