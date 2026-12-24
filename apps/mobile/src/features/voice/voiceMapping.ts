import type { VoiceParseResponse } from '@shengzhang/contracts';
import { inspectVoiceEvidence, type ResolvedVoiceDraftEntry } from '@shengzhang/domain';

import type { CategoryRow } from '../../db/categoryRepository';

// Only use the full transcript for a single entry, where the named category
// can be tied to that entry without guessing which purchase it describes.
function spokenChild(transcript: string, root: CategoryRow, categories: CategoryRow[]) {
  if (/别|不要|不记|不是|只记|只归|不分|改成|改为|改记/.test(transcript)) return null;
  const clauses = transcript.replace(/\s+/g, '').split(/[，,。；;！!？?]/);
  const targets = clauses.map(clause => clause.replace(/^(?:记到|记在|归到|归入|分类为|分类是)/, ''));
  const amount = /^(?:花了?|用了?|支出)?[0-9零〇一二两三四五六七八九十百千万点.]+(?:元钱?|块钱?)?$/;
  const candidates = categories.filter(category => {
    if (category.parentId !== root.id || category.isArchived) return false;
    const names = [category.name, `${root.name}的${category.name}`];
    return targets.some(target => names.some(name =>
      target === name || (target.startsWith(name) && amount.test(target.slice(name.length)))));
  });
  return candidates.length === 1 ? candidates[0] : null;
}

export class IncompleteVoiceBatch extends Error {}

export function resolveVoiceDraftEntries(
  response: VoiceParseResponse,
  categories: CategoryRow[],
): ResolvedVoiceDraftEntry[] {
  const evidence = inspectVoiceEvidence(response.transcript, response.entries);
  if (evidence.overflow) throw new IncompleteVoiceBatch('一次最多记 5 笔，这次还没入账。请分开说。');
  if (evidence.extra) throw new IncompleteVoiceBatch('听到的金额比账单多，这次还没入账。请分开说或手动记录。');
  return response.entries.map((entry, index) => {
    const { checkAmount, checkType } = evidence.rows[index]!;
    const type = entry.type ?? 'expense';
    const path = entry.categoryPath;
    const rootName = path?.[0];
    const root =
      categories.find(
        (category) =>
          category.type === type &&
          category.parentId === null &&
          category.name === rootName &&
          !category.isArchived,
      ) ??
      categories.find(
        (category) => category.id === `${type}-other` && category.type === type &&
          category.parentId === null && !category.isArchived,
      ) ??
      categories.find(
        (category) =>
          category.type === type &&
          category.parentId === null &&
          category.name === '其他' &&
          !category.isArchived,
      );
    if (!root) throw new Error('没有找到可用分类，请先检查分类设置');

    const childName = path?.[1];
    const child = childName
      ? categories.find(
          (category) =>
            category.parentId === root.id &&
            category.name === childName &&
            !category.isArchived,
        )
      : null;
    const resolvedChild = child ?? (response.entries.length === 1 && root.name === path?.[0]
      ? spokenChild(response.transcript, root, categories)
      : null);

    return {
      type,
      // A missing amount stays null: it is never guessed, the user fills it in.
      amountMinor: !checkAmount && entry.amountMinor && entry.amountMinor > 0 ? entry.amountMinor : null,
      ...(checkAmount || response.unresolvedFields?.includes('entries[' + index + '].amountConflict') ? { verifyAmount: true } : {}),
      ...(checkType ? { verifyType: true } : {}),
      categoryId: root.id,
      subcategoryId: resolvedChild?.id ?? null,
      occurredAt: entry.occurredAt ?? new Date().toISOString(),
      note: entry.note ?? '',
      categoryName: root.name,
      subcategoryName: resolvedChild?.name ?? null,
    };
  });
}

/** Changing direction also changes the allowed category tree. Never reuse the opposite type's ID. */
export function confirmVoiceTypes(
  entries: readonly ResolvedVoiceDraftEntry[],
  choices: Readonly<Record<number, 'expense' | 'income'>>,
  categories: readonly CategoryRow[],
): ResolvedVoiceDraftEntry[] {
  return entries.map((entry, i) => {
    const type = choices[i];
    if (!entry.verifyType || !type) return entry;
    if (entry.type === type) return { ...entry, verifyType: false };
    const roots = categories.filter(c => !c.isArchived && !c.parentId && c.type === type);
    const root = roots.find(c => c.id === type + '-other') ?? roots.find(c => c.name === '其他') ?? roots[0];
    if (!root) return entry;
    return { ...entry, type, categoryId: root.id, categoryName: root.name, subcategoryId: null,
      subcategoryName: null, verifyType: false };
  });
}
