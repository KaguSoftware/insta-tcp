// The runner child: started, listened to, restarted once after a crash, and stopped.
const STOP_WAIT_MS = 8000;
const PORT_TRIES = 3;
// After this long without trouble, a crash counts as the first one again.
const STABLE_MS = 10 * 60_000;

/**
 * `spawnRunner({ ports, key })` returns a child process with an IPC channel.
 * `on` hears: starting(), web({ port, key }), ready(), failed(message), quit().
 */
export function createBackend({
  spawnRunner,
  choosePorts, // async (fresh) => { web, worker }
  makeKey,
  on,
  killTree,
  log = () => {},
  stopWaitMs = STOP_WAIT_MS,
  now = Date.now,
}) {
  let child = null;
  let current = null; // { ports, key }
  let stopped = false;
  let launching = false;
  let restarts = 0;
  let portTries = 0;

  async function launch(freshPorts = false) {
    if (stopped || child || launching) return;
    launching = true;
    on.starting?.();
    let outcome = { webAt: null, failed: null, quit: false, over: false };
    try {
      const ports = await choosePorts(freshPorts);
      if (stopped) return;
      current = { ports, key: makeKey() };
      child = spawnRunner(current);
    } catch (error) {
      log(`Could not start the runner: ${error.message}`);
      return on.failed?.("insa-url could not start.");
    } finally {
      launching = false;
    }
    const mine = child;

    mine.on("message", (message) => {
      if (stopped) return;
      if (message?.type === "web") {
        outcome.webAt = now();
        on.web?.({ port: current.ports.web, key: current.key });
      } else if (message?.type === "ready") {
        portTries = 0;
        on.ready?.();
      } else if (message?.type === "failed") {
        outcome.failed = message;
        log(`The runner failed: ${message.message}`);
      } else if (message?.type === "quit") {
        outcome.quit = true;
        on.quit?.();
      }
    });

    const gone = (why) => {
      if (outcome.over) return;
      outcome.over = true;
      if (child === mine) child = null;
      if (stopped || outcome.quit) return;
      log(`The runner stopped (${why}).`);
      const { failed, webAt } = outcome;
      if (failed?.reason === "port" && ++portTries < PORT_TRIES) return launch(true);
      if (webAt !== null && now() - webAt > STABLE_MS) restarts = 0;
      // A crash gets one more try; a start that failed and said why does not.
      if ((webAt !== null || !failed) && restarts < 1) {
        restarts++;
        return launch();
      }
      on.failed?.(failed?.message ?? "insa-url stopped unexpectedly.");
    };
    mine.on("error", (error) => gone(error.message));
    mine.on("exit", (code, signal) => gone(signal ?? `code ${code}`));
  }

  return {
    start: () => launch(),
    /** "Try again" on the failure screen: a clean slate. */
    retry() {
      restarts = 0;
      portTries = 0;
      return launch();
    },
    /** Asks the runner to stop, waits, then kills only what it started. */
    stop() {
      stopped = true;
      const running = child;
      if (!running || running.exitCode !== null || running.signalCode !== null) return Promise.resolve();
      return new Promise((done) => {
        const timer = setTimeout(() => {
          log("The runner did not stop in time.");
          killTree(running.pid);
          done();
        }, stopWaitMs);
        running.once("exit", () => {
          clearTimeout(timer);
          done();
        });
        try {
          if (running.connected) running.send({ type: "stop" }, () => {});
        } catch {}
      });
    },
  };
}
