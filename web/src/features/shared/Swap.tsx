/** Two labels in one cell: changing between them never changes the width. */
export function Swap({ on, off, then }: { on: boolean; off: string; then: string }) {
  return (
    <>
      <span aria-hidden={on} className={`col-start-1 row-start-1 ${on ? "invisible" : ""}`}>
        {off}
      </span>
      <span aria-hidden={!on} className={`col-start-1 row-start-1 ${on ? "" : "invisible"}`}>
        {then}
      </span>
    </>
  );
}
