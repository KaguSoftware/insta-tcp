import assert from "node:assert/strict";
import { test } from "node:test";

import { copiedLink, watchCopies } from "../src/copied.mjs";
import { openPath } from "../src/guards.mjs";

const REEL = "https://www.instagram.com/reel/C8abc_-12/";

test("one post or video, however its address is written", () => {
  for (const url of [
    REEL,
    "instagram.com/p/C8abc",
    "https://www.instagram.com/some.name/reel/C8abc/?igsh=x%3D%3D",
    "https://www.instagram.com/share/reel/BAbc123",
    "https://youtu.be/dQw4w9WgXcQ?si=abc",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://m.youtube.com/watch?app=desktop&v=dQw4w9WgXcQ",
    "https://youtube.com/shorts/dQw4w9WgXcQ",
    "  https://youtu.be/dQw4w9WgXcQ\n",
  ]) {
    assert.equal(copiedLink(url)?.url, url.trim(), url);
  }
  assert.equal(copiedLink(REEL).from, "Instagram");
  assert.equal(copiedLink("https://youtu.be/dQw4w9WgXcQ").from, "YouTube");
});

test("anything else is left alone", () => {
  for (const text of [
    "",
    `look at ${REEL}`,
    `${REEL} ${REEL}`,
    "https://www.instagram.com/someone/",
    "https://www.youtube.com/playlist?list=PL123",
    "https://notinstagram.com/reel/C8abc",
    "https://instagram.com.example.org/reel/C8abc",
    "https://example.org/?to=instagram.com/reel/C8abc",
    "https://www.instagram.com/x/y/?next=instagram.com/reel/C8abc",
    "https://user:pass@instagram.com/reel/C8abc",
    "file:///instagram.com/reel/C8abc",
    "a password",
  ]) {
    assert.equal(copiedLink(text), null, text);
  }
});

test("only what is newly copied elsewhere is offered, never the same twice in a row", () => {
  let text = REEL;
  let on = true;
  let focus = false;
  let reads = 0;
  const offered = [];
  const watcher = watchCopies({
    read: () => (reads++, text),
    enabled: () => on,
    focused: () => focus,
    offer: (link) => offered.push(link.url),
  });
  const copy = (next) => {
    text = next;
    watcher.tick();
  };
  watcher.tick();
  watcher.tick();
  assert.deepEqual(offered, [], "what was there at the start");
  copy("some words");
  copy(REEL);
  assert.deepEqual(offered, [REEL]);
  copy("some words");
  copy(REEL);
  assert.equal(offered.length, 1, "not twice in a row");

  focus = true;
  copy("https://youtu.be/dQw4w9WgXcQ");
  focus = false;
  watcher.tick();
  assert.equal(offered.length, 1, "copied in the app");

  text = "https://youtu.be/aaaaaaaaaaa";
  watcher.seen(); // the window is left before the next look
  watcher.tick();
  assert.equal(offered.length, 1);

  on = false;
  const before = reads;
  copy("https://youtu.be/bbbbbbbbbbb");
  assert.equal(reads, before, "not read while off");
  on = true;
  watcher.tick();
  assert.equal(offered.length, 1, "copied while off");
  copy("https://youtu.be/ccccccccccc");
  assert.equal(offered.at(-1), "https://youtu.be/ccccccccccc");
});

test("the page can be asked to add a link, and nothing else by way of it", () => {
  const path = `/new?link=${encodeURIComponent("https://www.instagram.com/reel/a/?x=1&y=(2)!'*")}`;
  assert.equal(openPath(path), path);
  for (const bad of ["/new?link=a&b=1", "/new?other=1", "/new?link=a b", "/new?link=", "/t/x?link=a"]) {
    assert.equal(openPath(bad), "/", bad);
  }
});
