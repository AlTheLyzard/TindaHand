export type ToastOverlayEntry<T> = { content: T; exiting: boolean };

/** Retain a toast in the overlay until its shared exit animation has finished. */
export function startToastExit<T>(entries: ReadonlyMap<string, ToastOverlayEntry<T>>, id: string) {
  const entry = entries.get(id);
  if (!entry || entry.exiting) return entries;
  const next = new Map(entries);
  next.set(id, { ...entry, exiting: true });
  return next;
}

export function finishToastExit<T>(entries: ReadonlyMap<string, ToastOverlayEntry<T>>, id: string) {
  const entry = entries.get(id);
  if (!entry?.exiting) return entries;
  const next = new Map(entries);
  next.delete(id);
  return next;
}
