/** Where the reader is: the sentence at the top of the screen, by its moment in the recording. */
export interface Place {
  time: number;
  top: number;
}

const lines = () => document.querySelectorAll<HTMLElement>("[data-s]");

export function topPlace(): Place | null {
  if (scrollY < 40) return null;
  const all = lines();
  // Below the sticky strip, where reading actually starts.
  const edge = Math.max(60, document.querySelector("[data-strip]")?.getBoundingClientRect().bottom ?? 0);
  // Sentences are in page order, so a long transcript needs only a few measurements.
  let low = 0;
  let high = all.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (all[mid].getBoundingClientRect().bottom > edge) high = mid;
    else low = mid + 1;
  }
  const line = all[low];
  return line ? { time: Number(line.dataset.t), top: line.getBoundingClientRect().top } : null;
}

export function restorePlace(place: Place) {
  const settle = () => {
    const all = [...lines()];
    const line = all.findLast((l) => Number(l.dataset.t) <= place.time + 0.05) ?? all[0];
    if (line) scrollBy({ top: line.getBoundingClientRect().top - place.top, behavior: "instant" });
  };
  settle();
  // Paragraphs far off screen are only estimated until they come near, so correct once more.
  requestAnimationFrame(settle);
}
