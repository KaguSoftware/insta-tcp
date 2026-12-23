// Preloaded into the web server on Windows (keepTitleArgs in platform.mjs): assigning
// process.title there renames the console window, so assignments are ignored.
const title = process.title;
Object.defineProperty(process, "title", { get: () => title, set() {}, enumerable: true, configurable: true });
