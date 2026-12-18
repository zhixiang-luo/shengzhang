import {
  importRecognitionRequestSchema,
  importRecognitionResultSchema,
  type ImportMapping,
} from '@shengzhang/contracts';
import { API_BASE_URL } from '../../config/env';

const labels: Record<keyof ImportMapping, string[]> = {
  date: ['日期', '交易日期', '交易时间', '记账日期'],
  time: ['时间', '时刻'],
  direction: ['收支类型', '收支', '类型'],
  amount: ['金额', '金额(元)', '金额（元）'],
  income: ['收入', '收入金额'],
  expense: ['支出', '支出金额'],
  note: ['备注', '摘要'],
  category: ['分类', '一级分类'],
  subcategory: ['二级分类'],
  externalId: ['交易编号', '流水号'],
  status: ['交易状态', '状态'],
  currency: ['币种', '货币'],
};

// Local recognition only accepts a completely understood layout. Unknown columns can
// change semantics (e.g. settlement status or currency), so keep those for AI review.
export function standardHeaderMapping(headers: string[]): ImportMapping | null {
  const result: Partial<ImportMapping> = {};
  for (const [index, header] of headers.entries()) {
    const key = (Object.keys(labels) as (keyof ImportMapping)[]).find((k) =>
      labels[k].includes(header.trim()),
    );
    if (!key || result[key] !== undefined) return null;
    result[key] = index;
  }
  if (
    result.date === undefined ||
    (result.amount === undefined && result.expense === undefined && result.income === undefined)
  )
    return null;
  if (result.amount !== undefined && (result.income !== undefined || result.expense !== undefined))
    return null;
  return result as ImportMapping;
}

export async function recognizeHeaders(headers: string[]) {
  if (!importRecognitionRequestSchema.safeParse({ headers }).success) {
    throw new Error('这一行不像列名，或超过 64 列。请检查表头行号，只发送列名。');
  }
  const mapping = standardHeaderMapping(headers);
  if (mapping) {
    return {
      status: mapping.amount !== undefined && mapping.direction === undefined
        ? ('needs_confirmation' as const)
        : ('ready' as const),
      mapping,
      local: true,
    };
  }
  const base = process.env.EXPO_PUBLIC_IMPORT_API_URL || API_BASE_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(`${base}/v1/import/recognize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ headers }),
      signal: controller.signal,
    });
    if (response.ok) {
      const result = importRecognitionResultSchema.parse(await response.json());
      if (result.status !== 'recognition_failed') return { ...result, local: false };
    }
  } catch {
    // Never guess the meaning of unrecognized columns on network or schema errors.
  } finally {
    clearTimeout(timer);
  }
  throw new Error('表头识别服务暂时无法使用。请保留文件，连接服务后重试。');
}

export const mappingLabels: Record<keyof ImportMapping, string> = {
  date: '日期',
  time: '时间',
  direction: '收支方向',
  amount: '金额',
  income: '收入金额',
  expense: '支出金额',
  note: '备注',
  category: '分类',
  subcategory: '子分类',
  externalId: '交易编号',
  status: '交易状态',
  currency: '币种',
};
