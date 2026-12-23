/** The brand mark: the head from app/icon.svg, in the theme's own colours. */
export function CatHead({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden className="shrink-0">
      <path
        fill="var(--mascot)"
        d="M14 60C6 60 4 52 4 41C4 30 4.5 19 6 10C7 3 13 2 17 6L27 16C30 15.3 34 15.3 37 16L47 6C51 2 57 3 58 10C59.5 19 60 30 60 41C60 52 58 60 50 60Z"
      />
      <g fill="var(--mascot-eye)">
        <ellipse cx="21" cy="37" rx="5" ry="7.5" />
        <ellipse cx="43" cy="37" rx="5" ry="7.5" />
      </g>
    </svg>
  );
}
