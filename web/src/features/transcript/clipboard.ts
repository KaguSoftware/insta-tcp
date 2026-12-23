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
