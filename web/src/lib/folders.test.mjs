// node --test src/lib/folders.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { countIn, foldersAround, foldersIn, outline } from "./folders.ts";
import { initial, withEvent, withJob } from "./store.ts";

const folder = (id, parentId = null, name = id) => ({ id, name, parentId });
const all = [folder("web", "software"), folder("software"), folder("css", "web"), folder("api", "software"), folder("cooking")];
const shape = (list) => list.map(({ folder: f, depth }) => `${depth} ${f.id}`);

test("the outline lists each folder before what is inside it, by name", () => {
  assert.deepEqual(shape(outline(all)), ["0 cooking", "0 software", "1 api", "1 web", "2 css"]);
  assert.deepEqual(shape(outline(all, "web")), ["0 cooking", "0 software", "1 api"]);
  assert.deepEqual(foldersIn([folder("b", null, "10"), folder("a", null, "9")], null).map((f) => f.name), ["9", "10"]);
});

test("the folders around one come outermost first", () => {
  assert.deepEqual(foldersAround(all, all[2]).map((f) => f.id), ["software", "web"]);
  assert.deepEqual(foldersAround(all, all[1]), []);
});

test("jobs in a deleted folder follow what was inside it", () => {
  const job = (id, folderId) => ({ id, folderId, status: "done", translation: "none", updatedAt: "2026-01-01T00:00:00Z" });
  const s = [job("a", "web"), job("b", "api")].reduce(withJob, initial);
  const next = withEvent(s, "folders", { folders: [folder("software")], moved: { from: "web", to: "software" } });
  assert.deepEqual([next.jobs.a.folderId, next.jobs.b.folderId, next.folders.length], ["software", "api", 1]);
  assert.equal(next.jobs.b, s.jobs.b);
  assert.equal(withEvent(s, "folders", { folders: [], moved: null }).jobs, s.jobs);
});

test("a folder counts what its subfolders hold", () => {
  const counts = { software: 1, css: 2, cooking: 4 };
  assert.deepEqual(["software", "web", "api"].map((id) => countIn(all, counts, id)), [3, 2, 0]);
});
