import type { Transition } from "motion/react";

/** Critically damped. `quick` for small indicators, `settle` for large surfaces. */
export const spring = {
  quick: { type: "spring", bounce: 0, duration: 0.3 },
  settle: { type: "spring", bounce: 0, duration: 0.4 },
} satisfies Record<string, Transition>;
