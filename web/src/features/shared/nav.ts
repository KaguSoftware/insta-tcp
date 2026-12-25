import { animate } from "motion";
import { spring } from "@/components/ui/spring";
import { getState, set } from "@/lib/store";
import { restorePlace, topPlace } from "./place";

// The pages. A transcript is `/t/<id>`.
export const HOME = "/";
export const NEW = "/new";
export const HISTORY = "/history";
/** What is in no folder. */
export const UNSORTED = "/unsorted";
export const HIGHLIGHTS = "/highlights";

export const FIELD = "link-field";
export const SIDE_SEARCH = "side-search";
/** The search field on the History page, shown below 1024px. */
export const PAGE_SEARCH = "page-search";

const wide = () => matchMedia("(min-width: 64rem)").matches;

let wanted = false;
/** Whether New asked the home screen to take focus when it appears. */
export const takeWanted = () => {
  const was = wanted;
  wanted = false;
  return was;
};

/** New transcript: go to the New page, ready to paste. */
export function goNew(path: string, push: (href: string) => void) {
  set({ drawer: false, notice: null });
  if (path === NEW) document.getElementById(FIELD)?.focus();
  else {
    wanted = true;
    push(NEW);
  }
}

let glide: { stop: () => void } | null = null;

/**
 * The sidebar, full or as a narrow rail. Remembered. The two panels cross on CSS
 * transitions and the page glides to its new place, so a second press turns both
 * around from wherever they have got to.
 */
export function setRail(rail: boolean) {
  const root = document.documentElement;
  const column = document.getElementById("content");
  const hadFocus = Boolean(document.activeElement?.closest("[data-sidebar]"));
  const before = column?.querySelector("main")?.getBoundingClientRect().left;
  const place = topPlace();

  glide?.stop();
  glide = null;
  if (column) column.style.transform = "";
  root.dataset.sideMoved = "";
  if (rail) root.dataset.side = "rail";
  else delete root.dataset.side;
  try {
    localStorage.setItem("side", rail ? "rail" : "full");
  } catch {
    // Private mode: the choice lasts until reload.
  }
  // The line being read stays where it is, even if the text reflows.
  if (place) restorePlace(place);

  const after = column?.querySelector("main")?.getBoundingClientRect().left;
  if (column && before !== undefined && after !== undefined && before !== after && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const run = animate(column, { x: [before - after, 0] }, spring.settle);
    glide = run;
    void run.then(() => {
      // A transform left behind would trap anything fixed inside the page.
      if (glide === run) column.style.transform = "";
    });
  }
  // Focus was on something now hidden; the button that brings it back takes it.
  if (hadFocus) document.getElementById(rail ? "side-expand" : "side-collapse")?.focus({ preventScroll: true });
}

const railed = () => document.documentElement.dataset.side === "rail";

/** Ctrl B: the sidebar where there is one, the drawer where there is not. */
export function toggleSidebar() {
  if (wide()) setRail(!railed());
  else set({ drawer: !getState().drawer });
}

/** Focuses a field that may still be on its way, with the page that holds it. */
function focusWhenThere(id: string, tries = 40) {
  const field = document.getElementById(id);
  if (field) field.focus();
  else if (tries) setTimeout(() => focusWhenThere(id, tries - 1), 50);
}

/** Ctrl K: the sidebar's search where there is one, the History page's where there is not. */
export function goSearch(path: string, push: (href: string) => void) {
  if (wide()) {
    if (railed()) setRail(false);
    document.getElementById(SIDE_SEARCH)?.focus();
    return;
  }
  set({ drawer: false });
  if (path !== HISTORY) push(HISTORY);
  focusWhenThere(PAGE_SEARCH);
}
