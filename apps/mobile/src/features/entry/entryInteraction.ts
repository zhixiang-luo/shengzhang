export function shouldAutoOpenAmountKeypad(editingId: string | null): boolean {
  return editingId === null;
}

export function subcategoryAfterRootChange(currentId: string | null, nextId: string, currentChild: string | null) {
  return currentId === nextId ? currentChild : null;
}

export function savedOutsideMonth(viewMonth: string | undefined, day: string): boolean {
  return !!viewMonth && viewMonth !== day.slice(0, 7);
}

// Navigation may leave the old button live for another frame. A successful
// synchronous ledger write seals this form, while a failed one can be retried.
export function createEntrySubmitter() {
  let submitted = false;
  return (write: () => void) => {
    if (submitted) return false;
    submitted = true;
    try {
      write();
      return true;
    } catch (error) {
      submitted = false;
      throw error;
    }
  };
}
