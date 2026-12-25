import { relayTo } from "../remote/gateway";

// What Claude may read is served by a process of its own (scripts/claude.mjs), reached
// over a pipe like the one to the phone gateway.
const relay = (request: Request) =>
  relayTo(request, "/claude", {
    socketPath: process.env.INSA_CLAUDE_PIPE,
    key: process.env.INSA_CLAUDE_KEY,
    what: "Claude access",
    fromPhone: "Set up Claude Code on the PC.",
    // Claude Code's own command is run while this waits, twice at most.
    timeout: 60_000,
  });

export const dynamic = "force-dynamic";

export { relay as GET, relay as PUT };
