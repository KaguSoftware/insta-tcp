import { relayTo } from "../remote/gateway";

// Updating is done by the runner (scripts/update.mjs), over a pipe like the one to the
// phone gateway.
export const relay = (request: Request, path: string) =>
  relayTo(request, path, {
    socketPath: process.env.INSA_UPDATE_PIPE,
    key: process.env.INSA_UPDATE_KEY,
    what: "Updating",
    fromPhone: "Update insa-url on the PC.",
  });
