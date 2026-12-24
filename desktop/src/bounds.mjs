// Where the window goes: where it was, unless that is no longer on a screen.
export const MIN = { width: 420, height: 560 };
const PREFERRED = { width: 1180, height: 820 };
// How much of the title strip must be on a screen to be able to drag the window back.
const GRIP = { width: 120, height: 36 };

const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
const overlap = (a, aSize, b, bSize) => Math.max(0, Math.min(a + aSize, b + bSize) - Math.max(a, b));
const finite = (box) => box && ["x", "y", "width", "height"].every((name) => Number.isFinite(box[name]));

/**
 * `areas` are the work areas of the screens, the main one first. Without x and y the
 * window is centred by the system.
 */
export function restoreBounds(saved, areas) {
  const home = finite(saved)
    ? areas.find(
        (area) =>
          overlap(saved.x, saved.width, area.x, area.width) >= GRIP.width &&
          saved.y >= area.y - 8 &&
          saved.y <= area.y + area.height - GRIP.height,
      )
    : null;
  const area = home ?? areas[0];
  const wanted = finite(saved) ? saved : PREFERRED;
  const width = Math.round(clamp(wanted.width, MIN.width, area?.width ?? wanted.width));
  const height = Math.round(clamp(wanted.height, MIN.height, area?.height ?? wanted.height));
  if (!home) return { width, height };
  return { x: Math.round(saved.x), y: Math.round(saved.y), width, height };
}
