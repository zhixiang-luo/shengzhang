import { describe, expect, it, vi } from 'vitest';

import { createEntrySubmitter, savedOutsideMonth, shouldAutoOpenAmountKeypad, subcategoryAfterRootChange } from './entryInteraction';

it('permits retry after a failed write and rejects reentrant and repeated taps after success', () => {
  const submit = createEntrySubmitter();
  const duplicate = vi.fn();
  expect(() => submit(() => { throw new Error('busy'); })).toThrow('busy');
  const write = vi.fn(() => { expect(submit(duplicate)).toBe(false); });
  expect(submit(write)).toBe(true);
  expect(submit(write)).toBe(false);
  expect(write).toHaveBeenCalledOnce();
  expect(duplicate).not.toHaveBeenCalled();
});

it('never invents a child when selecting a different category', () => {
  expect(subcategoryAfterRootChange('food', 'food', 'lunch')).toBe('lunch');
  expect(subcategoryAfterRootChange('food', 'food', null)).toBeNull();
  expect(subcategoryAfterRootChange('car', 'food', 'ride')).toBeNull();
});

it('only points out a different destination on a cross-month save', () => {
  expect(savedOutsideMonth('2026-12', '2026-12-31')).toBe(false);
  expect(savedOutsideMonth('2026-12', '2027-01-01')).toBe(true);
  expect(savedOutsideMonth(undefined, '2026-12-01')).toBe(false);
});

describe('shouldAutoOpenAmountKeypad', () => {
  it('opens the amount keypad for a new transaction', () => {
    expect(shouldAutoOpenAmountKeypad(null)).toBe(true);
  });

  it('keeps the keypad closed when editing an existing transaction', () => {
    expect(shouldAutoOpenAmountKeypad('transaction-id')).toBe(false);
  });
});
