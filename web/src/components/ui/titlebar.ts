/**
 * Room to leave at the top for the desktop window's strip, for popups that place
 * themselves: they must not end up under the system's window buttons.
 */
export function clearOfTitlebar(gap: number) {
  const strip = typeof document !== "undefined" && document.documentElement.dataset.desktop ? 36 : 0;
  return { top: gap + strip, right: gap, bottom: gap, left: gap };
}
