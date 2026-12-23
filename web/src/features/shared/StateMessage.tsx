import type { ReactNode } from "react";
import { Mascot, type MascotState } from "@/components/mascot";

/** The cat, one sentence, one action. */
export function StateMessage({
  state = "idle",
  title,
  hint,
  children,
}: {
  state?: MascotState;
  title: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-4">
      <Mascot state={state} size={96} tail="up" />
      <div>
        <p className="text-lg text-text">{title}</p>
        {hint ? <p className="mt-1 text-muted">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}
