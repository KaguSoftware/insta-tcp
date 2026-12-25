import type { Piece } from "@/lib/highlights";

/** A run of text with its highlighted parts, each a thing to press. The text itself is unchanged. */
export function Marked({ text, pieces }: { text: string; pieces: readonly Piece[] | undefined }) {
  if (!pieces) return text;
  return (
    <>
      {pieces.map((piece, i) => {
        const before = text.slice(pieces[i - 1]?.to ?? 0, piece.from);
        return (
          <span key={piece.from}>
            {before}
            <mark data-h={piece.ids.join(" ")} role="button" tabIndex={0} aria-haspopup="dialog" className="hl">
              {text.slice(piece.from, piece.to)}
            </mark>
          </span>
        );
      })}
      {text.slice(pieces.at(-1)?.to ?? 0)}
    </>
  );
}
