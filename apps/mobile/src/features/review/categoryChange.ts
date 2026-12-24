type Row = { categoryId: string; type: 'expense' | 'income'; amountMinor: number; occurredAt: string };

/** Only compare categories observed in both periods. Absence is not evidence of zero spending. */
export function categoryChange(current: readonly Row[], previous: readonly Row[], through: number | null) {
  function byCategory(rows: readonly Row[]) {
    const map = new Map<string, { count: number; amount: number }>();
    for (const row of rows) {
      if (row.type !== 'expense' || (through !== null && new Date(row.occurredAt).getDate() > through)) continue;
      const sum = map.get(row.categoryId) ?? { count: 0, amount: 0 };
      sum.count++;
      sum.amount += row.amountMinor;
      map.set(row.categoryId, sum);
    }
    return map;
  }
  const before = byCategory(previous);
  let best: { id: string; change: number; previous: number; current: number; oldMean: number; newMean: number } | null = null;
  for (const [id, group] of byCategory(current)) {
    const prior = before.get(id);
    if (!prior) continue;
    const change = group.amount - prior.amount;
    if (Math.abs(change) <= Math.abs(best?.change ?? 0)) continue;
    best = { id, change, previous: prior.count, current: group.count,
      oldMean: Math.round(prior.amount / prior.count), newMean: Math.round(group.amount / group.count) };
  }
  return best;
}
