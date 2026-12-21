import localFont from "next/font/local";

// Self-hosted so the app never asks a font server for anything.
// The extended files come first in the stack and only claim their own range,
// so Turkish letters render in the same face instead of the system fallback.
const displayExt = localFont({
  src: "../fonts/gabarito-latin-ext-wght-normal.woff2",
  weight: "400 900",
  variable: "--font-display-ext",
  adjustFontFallback: false,
  preload: false,
  declarations: [{
      prop: "unicode-range",
      value: "U+0100-0130, U+0132-0151, U+0154-02BA, U+1E00-1E9F, U+1EF2-1EFF, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    }],
});

const display = localFont({
  src: "../fonts/gabarito-latin-wght-normal.woff2",
  weight: "400 900",
  variable: "--font-display-latin",
});

const bodyExt = localFont({
  src: "../fonts/atkinson-hyperlegible-next-latin-ext-wght-normal.woff2",
  weight: "200 800",
  variable: "--font-body-ext",
  adjustFontFallback: false,
  preload: false,
  declarations: [{
      prop: "unicode-range",
      value: "U+0100-0130, U+0132-0151, U+0154-02BA, U+1E00-1E9F, U+1EF2-1EFF, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    }],
});

const body = localFont({
  src: "../fonts/atkinson-hyperlegible-next-latin-wght-normal.woff2",
  weight: "200 800",
  variable: "--font-body-latin",
});

export const fontVariables = [display, displayExt, body, bodyExt]
  .map((font) => font.variable)
  .join(" ");
