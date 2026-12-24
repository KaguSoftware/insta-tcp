"use client";

import { useEffect, useState, type ReactElement } from "react";
import { Button, Popover, SegmentedControl, Stepper, Tooltip } from "@/components/ui";
import { restorePlace, topPlace } from "./place";
import { ariaKeys, keyLabel } from "./shortcuts";
import { Swap } from "./Swap";

const READ_SIZES = [18, 19.5, 21, 23, 25.5];
const SIZE_NAMES = ["Smallest", "Small", "Medium", "Large", "Largest"];
type Theme = "dark" | "light" | "system";
const THEMES: { value: Theme; label: string }[] = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "System" },
];

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode: the choice lasts until reload.
  }
}

function paint(theme: Theme) {
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#121211" : "#f7f7f5");
}

/**
 * Repaints when the system changes its theme and that is the choice, and keeps the
 * desktop window's own colours in step with the page. Mounted once, by the shell.
 */
export function useSystemTheme() {
  useEffect(() => {
    const root = document.documentElement;
    const tell = () => window.insa?.setTheme(root.dataset.theme === "light" ? "light" : "dark");
    tell();
    // Watches the page itself, so no way of changing the theme can be missed.
    const painted = new MutationObserver(tell);
    painted.observe(root, { attributeFilter: ["data-theme"] });
    const system = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => {
      if (read("theme") === "system") paint("system");
    };
    system.addEventListener("change", follow);
    return () => {
      painted.disconnect();
      system.removeEventListener("change", follow);
    };
  }, []);
}

/** Mounted only while open, so it reads what is saved each time. */
export function Panel({ times, onTimes }: { times?: boolean; onTimes?: (next: boolean) => void }) {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = read("theme");
    return saved === "light" || saved === "system" ? saved : "dark";
  });
  const [step, setStep] = useState(() => {
    const saved = Number(read("read-size") ?? 2);
    return READ_SIZES[saved] ? saved : 2;
  });

  const resize = (next: number) => {
    setStep(next);
    write("read-size", String(next));
    const place = topPlace();
    document.documentElement.style.setProperty("--read-size", `${READ_SIZES[next]}px`);
    if (place) restorePlace(place);
  };
  const recolour = (next: Theme) => {
    setTheme(next);
    write("theme", next);
    paint(next);
  };

  return (
    <div className="flex flex-col gap-3">
      <Stepper
        value={step}
        min={0}
        max={READ_SIZES.length - 1}
        onChange={resize}
        labels={{ name: "Text size", decrease: "Smaller text", increase: "Larger text", value: (i) => SIZE_NAMES[i] }}
      />
      {onTimes ? (
        <Tooltip content={times ? "Hide times" : "Show times"} shortcut={keyLabel("times")}>
          <Button icon="clock" aria-pressed={times} aria-keyshortcuts={ariaKeys("times")} onClick={() => onTimes(!times)}>
            <span className="grid">
              <Swap on={Boolean(times)} off="Show times" then="Hide times" />
            </span>
          </Button>
        </Tooltip>
      ) : null}
      <SegmentedControl label="Theme" options={THEMES} value={theme} onValueChange={recolour} className="w-full" />
    </div>
  );
}

/** The Aa menu on a transcript: how large the words are, their times, and how dark the page is. */
export function Reading({
  times,
  onTimes,
  open,
  onOpenChange,
  anchor,
}: {
  times?: boolean;
  /** Only a transcript has times to show. */
  onTimes?: (next: boolean) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Where the Aa button does not fit: the control the panel opens from instead. */
  anchor?: ReactElement;
}) {
  return (
    <Popover
      label="Text size and theme"
      className="w-72"
      open={open}
      onOpenChange={onOpenChange}
      anchor={anchor}
      trigger={
        anchor ? undefined : (
          <button
            type="button"
            aria-label="Text size and theme"
            className="size-10 shrink-0 rounded-control bg-fill font-read text-lg text-text transition-transform duration-100 active:scale-95 pointer-coarse:size-11"
          >
            Aa
          </button>
        )
      }
    >
      <Panel times={times} onTimes={onTimes} />
    </Popover>
  );
}
