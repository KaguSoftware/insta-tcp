/** For plain-HTTP pages (the app opened from a phone), where there is no clipboard API. */
function select(text: string) {
  const back = document.activeElement as HTMLElement | null;
  // Inside an open dialog, or its focus trap takes the selection away.
  const host = back?.closest("[role=dialog]") ?? document.body;
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none;font-size:16px";
  host.append(area);
  area.focus({ preventScroll: true });
  area.setSelectionRange(0, text.length);
  const copied = document.execCommand("copy");
  area.remove();
  back?.focus({ preventScroll: true });
  if (!copied) throw new Error("The browser refused to copy.");
}

/** Takes a promise too, so the click's permission survives fetching the text. */
export async function copyText(text: string | Promise<string>): Promise<void> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      if (typeof text === "string") return await navigator.clipboard.writeText(text);
      const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
      return await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    } catch {
      // Refused, e.g. without focus: the old way below may still work.
    }
  }
  select(await text);
}

/** False on a plain-HTTP page: there is no ClipboardItem, and nothing may be awaited after the click. */
export const canAwaitCopy = () => window.isSecureContext && Boolean(navigator.clipboard) && typeof ClipboardItem !== "undefined";

/** Both kinds through the copy event, for where there is no ClipboardItem. */
function both(html: string, text: string) {
  let taken = false;
  const put = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    e.clipboardData.setData("text/html", html);
    e.clipboardData.setData("text/plain", text);
    taken = true;
  };
  document.addEventListener("copy", put, true);
  try {
    select(text);
  } finally {
    document.removeEventListener("copy", put, true);
  }
  if (!taken) throw new Error("The browser refused to copy.");
}

/**
 * Formatted and plain words in one item. "text" means only the plain words got
 * through. A rejected `html` promise is thrown on, so nothing claims success.
 */
export async function copyRich(html: string | Promise<string>, text: string): Promise<"all" | "text"> {
  if (canAwaitCopy()) {
    const formatted = Promise.resolve(html).then((h) => new Blob([h], { type: "text/html" }));
    formatted.catch(() => {});
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ "text/html": formatted, "text/plain": new Blob([text], { type: "text/plain" }) }),
      ]);
      return "all";
    } catch {
      // Refused: the old way below may still work.
    }
  }
  // Without an await first when the markup is ready, or the click's permission is gone.
  const ready = typeof html === "string" ? html : await html;
  try {
    both(ready, text);
    return "all";
  } catch {
    await copyText(text);
    return "text";
  }
}
