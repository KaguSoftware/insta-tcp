// node --test src/lib/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { ariaKeys, isApple, keyLabel, matches, SHORTCUTS } from "../features/shared/shortcuts.ts";

const WINDOWS = false;
const MAC = true;
const press = (key, patch) => ({ key, code: `Key${key.toUpperCase()}`, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...patch });
const hits = (name, event, mac) => SHORTCUTS[name].keys.some((keys) => matches(event, keys, mac));

test("the platform string says which system", () => {
  assert.equal(isApple("MacIntel"), true);
  assert.equal(isApple("macOS"), true);
  assert.equal(isApple("Win32"), false);
  assert.equal(isApple("Windows"), false);
});

test("Ctrl B on Windows, Command B on a Mac, from anywhere", () => {
  assert.equal(SHORTCUTS.sidebar.everywhere, true);
  assert.equal(hits("sidebar", press("b", { ctrlKey: true }), WINDOWS), true);
  assert.equal(hits("sidebar", press("b", { metaKey: true }), WINDOWS), false);
  assert.equal(hits("sidebar", press("b", { metaKey: true }), MAC), true);
  // Ctrl B moves the caret in a Mac text field: not ours.
  assert.equal(hits("sidebar", press("b", { ctrlKey: true }), MAC), false);
  assert.equal(hits("sidebar", press("ذ", { ctrlKey: true, code: "KeyB" }), WINDOWS), true);
  assert.equal(hits("sidebar", press("b"), WINDOWS), false);
  assert.equal(hits("sidebar", press("b", { ctrlKey: true, shiftKey: true }), WINDOWS), false);
  assert.equal(hits("sidebar", press("b", { ctrlKey: true, altKey: true }), WINDOWS), false);
});

test("Option is matched by the key pressed, and Backspace deletes on a Mac", () => {
  const up = press("ArrowUp", { code: "ArrowUp", altKey: true });
  assert.equal(hits("previous", up, MAC), true);
  assert.equal(hits("previous", up, WINDOWS), true);
  assert.equal(matches(press("∫", { code: "KeyB", altKey: true }), "Alt B", MAC), true);
  const back = press("Backspace", { code: "Backspace" });
  assert.equal(hits("delete", back, MAC), true);
  assert.equal(hits("delete", back, WINDOWS), false);
  assert.equal(hits("delete", press("Delete", { code: "Delete" }), MAC), true);
});

test("labels follow the system", () => {
  assert.equal(keyLabel("sidebar", WINDOWS), "Ctrl B");
  assert.equal(keyLabel("sidebar", MAC), "⌘B");
  assert.equal(keyLabel("search", MAC), "⌘K");
  assert.equal(keyLabel("previous", WINDOWS), "Alt ↑");
  assert.equal(keyLabel("previous", MAC), "⌥↑");
  assert.equal(keyLabel("delete", MAC), "⌫");
  assert.equal(ariaKeys("sidebar", WINDOWS), "Control+B");
  assert.equal(ariaKeys("sidebar", MAC), "Meta+B");
});
