import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { normalizeImportRows, parseImportFile } from './files';

const asFile = (name: string, text: string) => parseImportFile(name, strToU8(text));
function xlsx(sheet: string, extra: Record<string, Uint8Array> = {}) {
  return zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="账本" r:id="r1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships><Relationship Id="r1" Target="/xl/worksheets/sheet1.xml"/></Relationships>',
    ),
    'xl/sharedStrings.xml': strToU8('<sst><si><r><t>日</t></r><r><t>期</t></r></si></sst>'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${sheet}</sheetData></worksheet>`),
    ...extra,
  });
}

describe('本地解析账单文件', () => {
  it('保留 CSV 引号、逗号、换行、空列和前置说明', async () => {
    const [sheet] = await asFile(
      '导出.CSV',
      '\uFEFF账单导出\r\n日期,金额,备注,单号\r\n2026/11/19,-0.10,"早餐,\n""豆浆""",00123\r\n',
    );
    expect(sheet.rows).toEqual([
      ['账单导出'],
      ['日期', '金额', '备注', '单号'],
      ['2026/11/19', '-0.10', '早餐,\n"豆浆"', '00123'],
    ]);
  });
  it('拒绝未闭合 CSV、旧格式、超限文件和嵌套 JSON', async () => {
    await expect(async () => asFile('a.csv', 'a,b\n"a,b')).rejects.toThrow();
    await expect(async () => asFile('a.xls', 'a,b')).rejects.toThrow();
    await expect(async () => parseImportFile('a.csv', new Uint8Array(11 * 1024 * 1024))).rejects.toThrow();
    await expect(async () => asFile('a.json', '[{"a":{"b":1}}]')).rejects.toThrow();
  });
  it('按键名对齐扁平 JSON 对象数组', async () => {
    const [sheet] = await asFile('账本.json', '[{"日期":"2026-11-19","金额":12},{"金额":8,"备注":"午饭"}]');
    expect(sheet.rows).toEqual([
      ['日期', '金额', '备注'],
      ['2026-11-19', '12', ''],
      ['', '8', '午饭'],
    ]);
  });
  it('读取 XLSX 工作表名、共享及内联文本、稀疏行列和日期样式', async () => {
    const data = xlsx(
      '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2" t="inlineStr"><is><t>金&amp;额</t></is></c></row><row r="3"><c r="A3" s="1"><v>46023.5</v></c><c r="C3"><v>0.10</v></c></row>',
      {
        'xl/styles.xml': strToU8(
          '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="22"/></cellXfs></styleSheet>',
        ),
      },
    );
    expect(await parseImportFile('a.xlsx', data)).toEqual([
      { name: '账本', rows: [[], ['日期', '', '金&额'], ['2026-01-01 12:00:00', '', '0.10']] },
    ]);
  });
  it('拒绝缺少 ZIP 结束记录的残缺工作簿', () => {
    const valid = xlsx('<row><c r="A1" t="inlineStr"><is><t>日期</t></is></c></row>');
    expect(() => parseImportFile('a.xlsx', valid.subarray(0, valid.length - 22))).toThrow();
  });
  it('拒绝超大坐标、公式或声明实体的工作表', async () => {
    for (const data of [
      xlsx('<row r="1000000"><c r="A1000000"><v>1</v></c></row>'),
      xlsx('<row><c r="A1"><f>1+1</f><v>2</v></c></row>'),
      xlsx('', { 'xl/sharedStrings.xml': strToU8('<!DOCTYPE x><sst/>') }),
    ]) {
      await expect(async () => parseImportFile('a.xlsx', data)).rejects.toThrow();
    }
  });
});

describe('账单行校验', () => {
  it('按所选表头拒绝错位 CSV，正确处理引号、空备注和多行字段', () => {
    const [sheet] = asFile('导出.CSV',
      '账单明细\n日期,收支,金额,备注\n2026-12-20,支出,1,234.56,房租\n' +
      '2026-12-20,支出,"1,234.56","房租,\n水费"\n2026-12-20,支出,30\n2026-12-20,支出,15,');
    const result = normalizeImportRows(sheet, 1, { date: 0, direction: 1, amount: 2, note: 3 }, 'income');
    expect(result.invalid.map(item => item.row)).toEqual([3, 5]);
    expect(result.valid.map(item => [item.amountMinor, item.note])).toEqual([[123456, '房租,\n水费'], [1500, '']]);
  });

  const normalize = (
    rows: string[][],
    mapping: Parameters<typeof normalizeImportRows>[2],
    positiveIs: 'income' | 'expense' = 'income',
  ) =>
    normalizeImportRows(
      { name: '账本', rows: [Array<string>(5).fill('表头'), ...rows] },
      0,
      mapping,
      positiveIs,
    );
  it('按明确收支解析分和当地时间，保留 ID 前导零，跳过空行', () => {
    const result = normalize([[], ['2024/2/29', '09:05', '￥1,234.50', '支出', '001']], {
      date: 0,
      time: 1,
      amount: 2,
      direction: 3,
      externalId: 4,
    });
    expect(result).toEqual({
      invalid: [],
      valid: [
        {
          row: 3,
          type: 'expense',
          amountMinor: 123450,
          occurredAt: new Date(2024, 1, 29, 9, 5).toISOString(),
          note: '',
          category: '',
          subcategory: '',
          externalId: '001',
        },
      ],
    });
  });
  it('按选择的正负方向或独立收支列处理，保留来源行号', () => {
    expect(
      normalize(
        [
          ['2024-10-01', '-0.01'],
          ['2024-10-01', '2'],
        ],
        { date: 0, amount: 1 },
        'expense',
      ).valid.map((r) => r.type),
    ).toEqual(['income', 'expense']);
    const result = normalize(
      [
        ['2024-10-01', '0', '23.80'],
        ['2024-10-01', '1', '1'],
        ['2024-10-01', '', ''],
      ],
      { date: 0, income: 1, expense: 2 },
    );
    expect(result.valid.map((r) => [r.type, r.amountMinor])).toEqual([['expense', 2380]]);
    expect(result.invalid.map((r) => r.row)).toEqual([3, 4]);
  });
  it('保留显式时区和小数秒；规范化日期分隔符', () => {
    const utc = normalize(
      [
        ['2026-01-02T12:34:56.12', '1'],
        ['2026-01-02T12:34:56.12+08:00', '1'],
        ['2026.01.02', '1'],
      ],
      { date: 0, amount: 1 },
    );
    expect(utc.invalid).toEqual([]);
    expect(utc.valid[1].occurredAt).toBe('2026-01-02T04:34:56.120Z');
  });
  it('跳过不兼容的币种、交易状态、转账、金额、日期和未知方向', () => {
    for (const row of [
      ['2026-02-29', '10', '收入', 'CNY', '交易成功'],
      ['2026-02-28', '10', '转账', 'CNY', '交易成功'],
      ['2026-02-28', '10', '收入', 'USD', '交易成功'],
      ['2026-02-28', '10', '支出', 'CNY', '支付失败'],
      ['2026-02-28', '1,2', '支出', 'CNY', '交易成功'],
      ['2026-02-28', '0.001', '支出', 'CNY', '交易成功'],
      ['2026-02-28', '0', '支出', 'CNY', '交易成功'],
      ['2026-02-28', '1', '其他', 'CNY', '交易成功'],
    ]) {
      const result = normalize([row], { date: 0, amount: 1, direction: 2, currency: 3, status: 4 });
      expect(result.valid).toEqual([]);
      expect(result.invalid[0]).toMatchObject({ row: 2, reason: expect.any(String) });
    }
  });
});
