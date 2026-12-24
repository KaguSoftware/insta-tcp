// The window's session: it can reach the app and nothing else.
import { app, session } from "electron";
import { join } from "node:path";

import { fileName, isApp, permissionAllowed, requestAllowed, withKey } from "./guards.mjs";
import { PARTITION, START_DIR } from "./window.mjs";

/** `context()` gives the port and key of the runner that is up, or neither. */
export function createSession(context) {
  const ses = session.fromPartition(PARTITION);
  // The spelling checker would download dictionaries.
  ses.setSpellCheckerEnabled(false);
  session.defaultSession.setSpellCheckerEnabled(false);

  ses.webRequest.onBeforeRequest((details, answer) => {
    answer({ cancel: !requestAllowed(details.url, { ...context(), startDir: START_DIR }) });
  });
  ses.webRequest.onBeforeSendHeaders((details, answer) => {
    answer({ requestHeaders: withKey(details.requestHeaders, details.url, context()) });
  });

  ses.setPermissionRequestHandler((_, permission, answer, details) => {
    answer(permissionAllowed(permission, details.requestingUrl, details.isMainFrame, context().port));
  });
  ses.setPermissionCheckHandler((_, permission, origin, details) =>
    permissionAllowed(permission, details.requestingUrl ?? origin, details.isMainFrame, context().port),
  );
  ses.setDevicePermissionHandler(() => false);

  ses.on("will-download", (event, item) => {
    const from = item.getURL().replace(/^blob:/, "");
    if (!isApp(from, context().port)) return event.preventDefault();
    const name = fileName(item.getFilename());
    item.setSaveDialogOptions({ title: "Save", defaultPath: join(app.getPath("downloads"), name) });
  });
  return ses;
}
