import type { ReactNode } from "react";

/**
 * One family on a 24px grid: 1.75px round strokes inside the same 16px live
 * area, so they weigh the same at 20px. Only play and stop are solid.
 */
type Glyph = { line: ReactNode; solid?: boolean };

const dot = (cx: number, cy: number) => <circle cx={cx} cy={cy} r={1.25} fill="currentColor" stroke="none" />;
const skip = (forward: boolean) => (
  <>
    <path d={forward ? "M12 5a7.5 7.5 0 1 0 7.5 7.5M12 5l-2.5-2.5M12 5 9.5 7.5" : "M12 5a7.5 7.5 0 1 1-7.5 7.5M12 5l2.5-2.5M12 5l2.5 2.5"} />
    <text x="12" y="15.7" textAnchor="middle" fontSize="8.5" fontWeight="650" fill="currentColor" stroke="none">
      5
    </text>
  </>
);
const speaker = <path d="M4.5 9.5h3L12 6v12l-4.5-3.5h-3Z" />;

export const glyphs = {
  link: {
    line: <path d="M10 14a3.8 3.8 0 0 0 5.4 0l3-3A3.8 3.8 0 0 0 13 5.6l-1 1M14 10a3.8 3.8 0 0 0-5.4 0l-3 3A3.8 3.8 0 0 0 11 18.4l1-1" />,
  },
  paste: { line: <path d="M9 5.5H7.5A1.5 1.5 0 0 0 6 7v11.5A1.5 1.5 0 0 0 7.5 20h9a1.5 1.5 0 0 0 1.5-1.5V7a1.5 1.5 0 0 0-1.5-1.5H15M9 4h6v3H9Z" /> },
  play: { solid: true, line: <path d="M9 6v12l9.5-6Z" /> },
  pause: { line: <path d="M9 6v12M15 6v12" strokeWidth={2.75} /> },
  back5: { line: skip(false) },
  forward5: { line: skip(true) },
  stop: { solid: true, line: <rect x="7" y="7" width="10" height="10" rx="1.5" /> },
  volume: {
    line: (
      <>
        {speaker}
        <path d="M15.5 9.5a3.5 3.5 0 0 1 0 5M17.8 7.2a7 7 0 0 1 0 9.6" />
      </>
    ),
  },
  mute: {
    line: (
      <>
        {speaker}
        <path d="m15.5 10 4 4m0-4-4 4" />
      </>
    ),
  },
  speed: { line: <path d="M5.1 17a8 8 0 1 1 13.8 0M12 13l3.5-3.5" /> },
  copy: {
    line: (
      <>
        <rect x="9" y="9" width="11" height="11" rx="2.5" />
        <path d="M15 5.5A1.5 1.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A1.5 1.5 0 0 0 5.5 15" />
      </>
    ),
  },
  check: { line: <path d="m5 12.5 4.5 4.5L19 7.5" /> },
  export: { line: <path d="M12 14.5V4M8 8l4-4 4 4M5 14v4.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V14" /> },
  search: {
    line: (
      <>
        <circle cx="10.8" cy="10.8" r="6.3" />
        <path d="m15.5 15.5 4.5 4.5" />
      </>
    ),
  },
  trash: { line: <path d="M4.5 6.5h15M9.5 6V4h5v2M6.5 6.5l.8 12A1.5 1.5 0 0 0 8.8 20h6.4a1.5 1.5 0 0 0 1.5-1.5l.8-12" /> },
  undo: { line: <path d="M8.5 5 5 8.5 8.5 12M5 8.5h9a5.5 5.5 0 0 1 0 11h-3" /> },
  retry: { line: <path d="M19 9a7.5 7.5 0 1 0 .5 3M19.5 4.5V9H15" /> },
  close: { line: <path d="m7 7 10 10M17 7 7 17" /> },
  chevron: { line: <path d="m7 9.5 5 5 5-5" /> },
  globe: {
    line: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M4 12h16M12 4c-4.5 4.5-4.5 11.5 0 16 4.5-4.5 4.5-11.5 0-16Z" />
      </>
    ),
  },
  clock: {
    line: (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M12 7.5V12l3 2" />
      </>
    ),
  },
  caption: { line: <path d="M7 5h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-6l-5 3v-3.3A3 3 0 0 1 4 14V8a3 3 0 0 1 3-3Z" /> },
  "file-drop": {
    line: <path d="M13.5 4h-6A1.5 1.5 0 0 0 6 5.5v13A1.5 1.5 0 0 0 7.5 20h9a1.5 1.5 0 0 0 1.5-1.5v-10ZM12 10.5V16m-2.5-2.5L12 16l2.5-2.5" />,
  },
  settings: {
    line: (
      <>
        <path d="M4 8h9M18 8h2M4 16h2M11 16h9" />
        <circle cx="15.5" cy="8" r="2.5" />
        <circle cx="8.5" cy="16" r="2.5" />
      </>
    ),
  },
  sun: {
    line: (
      <>
        <circle cx="12" cy="12" r="3.5" />
        <path d="M12 4v1.5M12 18.5V20M4 12h1.5M18.5 12H20M6.3 6.3l1 1M16.7 16.7l1 1M17.7 6.3l-1 1M7.3 16.7l-1 1" />
      </>
    ),
  },
  moon: { line: <path d="M19.5 14.5a8 8 0 0 1-10-10 8 8 0 1 0 10 10Z" /> },
  warning: {
    line: (
      <>
        <path d="M10.7 5.3a1.5 1.5 0 0 1 2.6 0l6.8 12.2a1.5 1.5 0 0 1-1.3 2.2H5.2a1.5 1.5 0 0 1-1.3-2.2ZM12 10v3.5" />
        {dot(12, 16.5)}
      </>
    ),
  },
  library: { line: <path d="M5 5v14M10 5v14M14 5.5 18.5 19" /> },
  sidebar: { line: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M9.5 5v14" /></> },
  home: { line: <path d="M4.5 11 12 4.5 19.5 11M6.5 9.5V18A1.5 1.5 0 0 0 8 19.5h8a1.5 1.5 0 0 0 1.5-1.5V9.5M10 19.5V14h4v5.5" /> },
  history: { line: <path d="M5 9a7.75 7.75 0 1 1-.5 4M4.5 4.75V9h4.25M12.25 8v4.25l2.75 1.75" /> },
  grid: { line: <><rect x="4.5" y="4.5" width="6" height="6" rx="1.5" /><rect x="13.5" y="4.5" width="6" height="6" rx="1.5" /><rect x="4.5" y="13.5" width="6" height="6" rx="1.5" /><rect x="13.5" y="13.5" width="6" height="6" rx="1.5" /></> },
  menu: { line: <path d="M4.5 7h15M4.5 12h15M4.5 17h15" /> },
  images: {
    line: (
      <>
        <rect x="8" y="4" width="12" height="13" rx="2.5" />
        <path d="M4 8v9.5A2.5 2.5 0 0 0 6.5 20H15M8 13.5l3-3 3.5 3.5 2-2 3.5 3.5" />
      </>
    ),
  },
  folder: { line: <path d="M4 17.5v-11A1.5 1.5 0 0 1 5.5 5h4L12 7.5h6.5A1.5 1.5 0 0 1 20 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5Z" /> },
  pencil: { line: <path d="m5 19 .8-3.8L15.7 5.3a1.6 1.6 0 0 1 2.3 0l.7.7a1.6 1.6 0 0 1 0 2.3L8.8 18.2ZM13.8 7.2l3 3" /> },
  pin: { line: <path d="M9 4h6l-.8 5.6 3.3 3.4v1.5h-11V13l3.3-3.4ZM12 14.5V20" /> },
  highlight: { line: <path d="m9 14.5 8.2-9 2.8 2.6-8.4 8.8H9ZM9 14.5l-2.5 2.6L9 19l2.6-2.1M4 20.5h16" /> },
  note: { line: <path d="M5.5 4.5h13A1.5 1.5 0 0 1 20 6v8.5L14.5 20h-9A1.5 1.5 0 0 1 4 18.5V6a1.5 1.5 0 0 1 1.5-1.5ZM20 14.5h-4A1.5 1.5 0 0 0 14.5 16v4M8 9h8M8 12.5h5" /> },
  unsorted: { line: <path d="M4 13.5 6.6 5.6A1.5 1.5 0 0 1 8 4.5h8a1.5 1.5 0 0 1 1.4 1.1L20 13.5v4a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5ZM4 13.5h4.5l1.2 2h4.6l1.2-2H20" /> },
  used: { line: <path d="M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16ZM8.5 12.3l2.4 2.4 4.6-5" /> },
  select: { line: <path d="M5.5 4.5h3M5.5 4.5v3M15.5 4.5h3v3M5.5 16.5v3h3M18.5 16.5v3h-3M9 12.2l2.2 2.2 4-4.6" /> },
  screen: { line: <path d="M4 8.5v-3A1.5 1.5 0 0 1 5.5 4h3M15.5 4h3A1.5 1.5 0 0 1 20 5.5v3M20 15.5v3a1.5 1.5 0 0 1-1.5 1.5h-3M8.5 20h-3A1.5 1.5 0 0 1 4 18.5v-3M8 9h8M8 12h8M8 15h5" /> },
  plug: { line: <path d="M9 4v4M15 4v4M7 8h10v3.5a5 5 0 0 1-10 0ZM12 16.5V20" /> },
  page: { line: <path d="M13.5 4H8a1.5 1.5 0 0 0-1.5 1.5v13A1.5 1.5 0 0 0 8 20h8a1.5 1.5 0 0 0 1.5-1.5V8ZM13.5 4v4h4M9.5 12.5h5M9.5 16h5" /> },
  lines: { line: <path d="M5 7h14M5 12h14M5 17h9" /> },
  more: {
    line: (
      <>
        {dot(6, 12)}
        {dot(12, 12)}
        {dot(18, 12)}
      </>
    ),
  },
  plus: { line: <path d="M12 5.5v13M5.5 12h13" /> },
  phone: { line: <><rect x="7" y="3.5" width="10" height="17" rx="2.5" /><path d="M11 17.5h2" /></> },
  keyboard: { line: <><rect x="3" y="6" width="18" height="12" rx="2.5" /><path d="M7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8.5 14.5h7" /></> },
} satisfies Record<string, Glyph>;

export type IconName = keyof typeof glyphs;

