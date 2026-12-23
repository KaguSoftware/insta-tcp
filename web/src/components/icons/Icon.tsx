import type { SVGProps } from "react";
import { glyphs, type IconName } from "./icons";

type IconProps = Omit<SVGProps<SVGSVGElement>, "name" | "fill"> & {
  name: IconName;
  /** Rendered px. Designed for 20. */
  size?: number;
  /** @deprecated Ignored: icons carry no accent fills. */
  accent?: boolean | string;
  /** Sets an accessible name. Without it the icon is decorative. */
  label?: string;
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- accepted so older callers type-check
export function Icon({ name, size = 20, accent, label, ...props }: IconProps) {
  const glyph = glyphs[name];
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={"solid" in glyph ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
      {...props}
      style={{ flex: "none", ...props.style }}
    >
      {glyph.line}
    </svg>
  );
}
