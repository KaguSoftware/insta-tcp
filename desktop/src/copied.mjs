// Offers to transcribe a link copied anywhere (CONTRACT.md, "Desktop app"). The text is
// only held in memory to see when it changes: never stored, logged or sent. Kept free of
// Electron so it is tested.

// The same as `shortcode` in web/src/lib/store.ts, so what is offered is what is known.
const INSTAGRAM = /instagram\.com\/(?:[\w.]+\/)?(?:reels?|p|tv)\/([\w-]+)/i;
const YOUTUBE = /(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:shorts\/|live\/|embed\/|watch\?(?:[^#\s]*&)?v=))([\w-]{11})(?![\w-])/i;
const HOSTS = /^(?:(?:www|m)\.)?(?:instagram\.com|youtube\.com|youtube-nocookie\.com|youtu\.be)$|^music\.youtube\.com$/;

/** The link, and where it is from, when the whole text is one post or video. Else null. */
export function copiedLink(text) {
  const url = String(text ?? "").trim();
  if (!url || url.length > 2048 || /\s/.test(url)) return null;
  let at;
  try {
    at = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(at.protocol) || at.username || at.password || at.port || !HOSTS.test(at.hostname)) return null;
  // Read from the address itself, so a link inside another link's query does not count.
  const address = `${at.hostname}${at.pathname}${at.search}`;
  const starts = (pattern) => pattern.exec(address)?.index <= at.hostname.length;
  if (at.hostname.endsWith("instagram.com")) return starts(INSTAGRAM) ? { url, from: "Instagram" } : null;
  return starts(YOUTUBE) ? { url, from: "YouTube" } : null;
}

/** Looks at the clipboard's text once a second and offers what was newly copied. */
export function watchCopies({ read, enabled, focused, offer, every = 1000 }) {
  let last = null; // null until what was already there has been seen
  let offered = null;
  let timer = null;

  function tick(quiet = false) {
    // Switched off, the clipboard is not even read, and what is copied meanwhile stays unoffered.
    if (!enabled()) return void (last = null);
    const text = read();
    const before = last;
    last = text;
    if (before === null || text === before || quiet || focused()) return;
    const link = copiedLink(text);
    if (!link || link.url === offered) return;
    offered = link.url;
    offer(link);
  }

  return {
    start() {
      tick();
      timer ??= setInterval(tick, every);
    },
    /** What is there now was copied in the app: to be called as its window is left. */
    seen: () => tick(true),
    tick,
    stop() {
      clearInterval(timer);
      timer = null;
    },
  };
}
