// The shell's own reader of /api/events, for notifications, the taskbar and the tray.
import { get } from "node:http";

const RETRY_MS = 1500;
// The server pings every 15 s.
const QUIET_MS = 45_000;

/** Feed it text as it arrives; `take(name, data)` gets each whole event. */
export function createParser(take) {
  let buffer = "";
  let name = "";
  let data = [];
  return (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end).replace(/\r$/, "");
      buffer = buffer.slice(end + 1);
      if (!line) {
        if (name && data.length) {
          try {
            take(name, JSON.parse(data.join("\n")));
          } catch {} // One broken message must not end the stream.
        }
        name = "";
        data = [];
      } else if (line.startsWith("event:")) name = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
  };
}

/** Stays connected until closed. */
export function watchEvents({ port, key, take, retryMs = RETRY_MS }) {
  let request;
  let timer;
  let closed = false;

  function connect() {
    let ended = false;
    const again = () => {
      if (ended) return;
      ended = true;
      request.destroy();
      if (!closed) timer = setTimeout(connect, retryMs);
    };
    request = get(
      { host: "127.0.0.1", port, path: "/api/events", headers: { "X-Insa-Key": key }, agent: false },
      (response) => {
        if (response.statusCode !== 200) return again();
        const feed = createParser(take);
        response.setEncoding("utf8");
        response.on("data", feed);
        response.on("close", again);
      },
    );
    request.setTimeout(QUIET_MS, again);
    request.on("error", again);
  }

  connect();
  return () => {
    closed = true;
    clearTimeout(timer);
    request.destroy();
  };
}
