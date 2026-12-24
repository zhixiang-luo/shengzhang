import { expect, it } from 'vitest';
import { askLedger } from './askLedger';
const categories = [
  { id: 'taxi', name: '打车', parentId: 'transport', type: 'expense' },
  { id: 'coffee', name: '咖啡奶茶', parentId: 'food', type: 'expense' },
  { id: 'food', name: '餐饮', parentId: null, type: 'expense' },
  { id: 'pay', name: '工资', parentId: null, type: 'income' },
] as const;
const ask = (text: string) => askLedger(text, categories, new Date(2026, 0, 3));
it('maps relative periods to local, inclusive dates across years', () => {
  expect(ask('我上个月打车一共花了多少钱？')).toEqual({ type: 'expense', query: '', categoryId:'taxi', startDate: '2025-12-01', endDate: '2025-12-31' });
  expect(ask('本月咖啡')).toMatchObject({ categoryId: 'coffee', endDate: '2026-01-31' });
  expect(ask('最近七天吃饭花了多少')).toMatchObject({ categoryId: 'food', startDate: '2025-12-28', endDate:'2026-01-03' });
  expect(ask('今年工资收入多少')).toMatchObject({ categoryId: 'pay', type: 'income' });
  expect(ask('本周瑞幸花了多少')).toMatchObject({ query: '瑞幸', categoryId: null });
  expect(ask('昨天支出')).toMatchObject({ query: '', startDate: '2026-01-02', endDate: '2026-01-02' });
});
it.each(['删除上个月全部账单','昨天记一笔12','上月和本月比较','最近三个月最多','午餐'])('keeps unsupported requests out of structured search: %s', text => {
  expect(ask(text)).toBeNull();
});
