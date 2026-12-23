import "./ui.css"; // every component imports cn, so the kit's CSS travels with it

export function cn(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}
