// The tray icon on Windows, the menu bar icon on a Mac.
import { Menu, Tray, nativeImage } from "electron";

export function createTray({ icon, open, newTranscript, quit }) {
  const mac = process.platform === "darwin";
  const image = nativeImage.createFromPath(icon);
  // A template image takes the colour of the menu bar.
  if (mac) image.setTemplateImage(true);
  const tray = new Tray(image);
  tray.setToolTip("insa-url");
  const menu = Menu.buildFromTemplate([
    { label: "Open", click: open },
    { label: "New transcript", click: newTranscript },
    { type: "separator" },
    { label: "Quit", click: quit },
  ]);
  // A menu set on a Mac opens on every click, and a click is meant to open the app.
  if (mac) tray.on("right-click", () => tray.popUpContextMenu(menu));
  else tray.setContextMenu(menu);
  tray.on("click", open);
  return tray;
}
