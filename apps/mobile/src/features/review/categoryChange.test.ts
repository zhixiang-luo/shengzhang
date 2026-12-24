import { expect, it } from 'vitest';
import { categoryChange } from './categoryChange';

const row = (amountMinor: number, day = 1, categoryId = 'taxi') => ({
  categoryId, type: 'expense' as const, amountMinor, occurredAt: new Date(2026, 11, day, 12).toISOString(),
});
it('uses actual amounts on the same days and never attributes cause', () => {
  const previous = [row(1600), row(9000, 15), row(7500, 1, 'bus')];
  const now = [row(1600), row(2000), row(8000, 1, 'bus'), { ...row(9999), type: 'income' as const }];
  expect(categoryChange(now, previous, 10)).toEqual({ id: 'taxi', change: 2000, previous: 1, current: 2, oldMean: 1600, newMean: 1800 });
  expect(categoryChange(now, previous, null)?.change).toBe(-7000);
  expect(categoryChange([row(100)], [], null)).toBeNull();
  expect(categoryChange([row(100)], [row(100)], null)).toBeNull();
});
