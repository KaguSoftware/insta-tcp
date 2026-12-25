// node --test src/lib/selection.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { allOf, kept, MOST, toggled, withRange } from "./selection.ts";

const order = ["a", "b", "c", "d", "e"];
const ids = (set) => [...set].sort();

test("toggling adds and takes away", () => {
  const one = toggled(new Set(), "a");
  assert.deepEqual(ids(one), ["a"]);
  assert.deepEqual(ids(toggled(one, "a")), []);
});

test("a range takes everything between, either way, and keeps what was there", () => {
  assert.deepEqual(ids(withRange(new Set(["a"]), order, "c", "e")), ["a", "c", "d", "e"]);
  assert.deepEqual(ids(withRange(new Set(), order, "d", "b")), ["b", "c", "d"]);
  assert.deepEqual(ids(withRange(new Set(), order, null, "b")), ["b"]);
  assert.deepEqual(ids(withRange(new Set(), order, "gone", "b")), ["b"]);
  const picked = new Set(["a"]);
  assert.equal(withRange(picked, order, "a", "gone"), picked);
});

test("never more than the server takes", () => {
  const many = Array.from({ length: MOST + 5 }, (_, i) => String(i));
  assert.equal(allOf(many).size, MOST);
  assert.equal(withRange(new Set(), many, "0", many.at(-1)).size, MOST);
  assert.equal(toggled(allOf(many), many.at(-1)).size, MOST);
});

test("what disappears leaves the selection", () => {
  const picked = new Set(["a", "c"]);
  assert.equal(kept(picked, order), picked);
  assert.deepEqual(ids(kept(picked, ["c", "d"])), ["c"]);
});
