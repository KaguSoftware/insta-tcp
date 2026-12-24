// The two ports of the installed app. Chosen once and kept, so the page keeps its local
// settings, which the window files under the address.
import { connect, createServer } from "node:net";

const FIRST = 41000;
const LAST = 48999;

const listening = (host, port) =>
  new Promise((done) => {
    const socket = connect({ host, port });
    const finish = (answer) => {
      socket.destroy();
      done(answer);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(500, () => finish(false));
  });

/** Free on both loopbacks: localhost may mean either. */
export async function isFree(port) {
  if ((await listening("127.0.0.1", port)) || (await listening("::1", port))) return false;
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen(port, "127.0.0.1", () => server.close(() => done(true)));
  });
}

const usable = (port) => Number.isInteger(port) && port >= FIRST && port <= LAST;

/** `{ web, worker }`: the remembered ones when they are free, new ones otherwise. */
export async function choosePorts(remembered, { free = isFree, random = Math.random } = {}) {
  const chosen = {};
  for (const name of ["web", "worker"]) {
    let port = remembered?.[name];
    let tries = 0;
    while (!usable(port) || Object.values(chosen).includes(port) || !(await free(port))) {
      if (++tries > 200) throw new Error("No free port was found.");
      port = FIRST + Math.floor(random() * (LAST - FIRST + 1));
    }
    chosen[name] = port;
  }
  return chosen;
}
