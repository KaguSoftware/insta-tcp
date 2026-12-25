// Which entries are selected. Each change makes a new set; `order` is what the list shows, top to bottom.

/** As many as the server takes in one go (CONTRACT.md). */
export const MOST = 1000;

export function toggled(picked: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(picked);
  if (!next.delete(id) && next.size < MOST) next.add(id);
  return next;
}

/** Shift click: everything from the one last picked to this one joins the selection. */
export function withRange(picked: ReadonlySet<string>, order: readonly string[], from: string | null, to: string): ReadonlySet<string> {
  const end = order.indexOf(to);
  if (end < 0) return picked;
  const at = from === null ? -1 : order.indexOf(from);
  const start = at < 0 ? end : at;
  const next = new Set(picked);
  // Walked from where it started, so that is what stays when there are too many.
  const step = end < start ? -1 : 1;
  for (let i = start; next.size < MOST; i += step) {
    next.add(order[i]);
    if (i === end) break;
  }
  return next;
}

export const allOf = (order: readonly string[]): ReadonlySet<string> => new Set(order.slice(0, MOST));

/** Without what is no longer shown. The same set when nothing was lost. */
export function kept(picked: ReadonlySet<string>, order: readonly string[]): ReadonlySet<string> {
  const shown = new Set(order);
  const next = [...picked].filter((id) => shown.has(id));
  return next.length === picked.size ? picked : new Set(next);
}
