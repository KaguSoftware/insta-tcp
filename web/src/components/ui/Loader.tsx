import type { ComponentProps } from "react";
import { cn } from "./cn";

type LoaderProps = Omit<ComponentProps<"span">, "children"> & {
  size?: "sm" | "md";
  label?: string;
};

/** Three breathing dots. */
export function Loader({ size = "md", label = "Loading", className, ...props }: LoaderProps) {
  const dot = cn("ui-dot rounded-full bg-current", size === "sm" ? "size-1" : "size-1.5");
  return (
    <span role="status" className={cn("inline-flex items-center gap-1", className)} {...props}>
      <span className={dot} />
      <span className={dot} style={{ animationDelay: "160ms" }} />
      <span className={dot} style={{ animationDelay: "320ms" }} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
