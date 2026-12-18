import { z } from 'zod';

const maxColumns = 64;
// Catch common data rows accidentally selected as headers before any cloud request.
const looksLikeValue = /^(?:[￥¥$€£]?[+-]?[\d,]+(?:\.\d+)?(?:元)?|\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}(?:日|[ T].*)?|[^\s@]+@[^\s@]+\.[^\s@]+)$/u;
const headerSchema = z.string().max(80).regex(/^[^\p{Cc}\u2028\u2029]*$/u).trim()
  .refine((name) => !looksLikeValue.test(name), '请只发送表头');

export const importRecognitionRequestSchema = z.strictObject({
  // Empty placeholders preserve spreadsheet column positions.
  headers: z.array(headerSchema).min(1).max(maxColumns).refine((names) => names.some(Boolean)),
});

const column = z.number().int().min(0).max(maxColumns - 1);
export const importMappingSchema = z.strictObject({
  date: column,
  time: column.optional(),
  amount: column.optional(),
  income: column.optional(),
  expense: column.optional(),
  direction: column.optional(),
  note: column.optional(),
  category: column.optional(),
  subcategory: column.optional(),
  externalId: column.optional(),
  status: column.optional(),
  currency: column.optional(),
}).refine((mapping) => {
  const indices = Object.values(mapping).filter((index) => index !== undefined);
  return new Set(indices).size === indices.length;
}, '每列只能映射一个字段').refine((mapping) => {
  const hasSplitAmount = mapping.income !== undefined || mapping.expense !== undefined;
  return (mapping.amount !== undefined) !== hasSplitAmount;
}, '请选择交易金额或单独的收入、支出列');

export const importRecognitionResultSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('ready'), mapping: importMappingSchema }),
  z.strictObject({ status: z.literal('needs_confirmation'), mapping: importMappingSchema }),
  z.strictObject({ status: z.literal('not_a_ledger') }),
  z.strictObject({ status: z.literal('recognition_failed') }),
]);

export type ImportMapping = z.infer<typeof importMappingSchema>;
export type ImportRecognitionRequest = z.infer<typeof importRecognitionRequestSchema>;
export type ImportRecognitionResult = z.infer<typeof importRecognitionResultSchema>;
