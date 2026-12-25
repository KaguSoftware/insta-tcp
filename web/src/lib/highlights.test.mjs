// node --test src/lib/highlights.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { toParagraphs, toSentences } from "./format.ts";
import { anchorOf, layoutOf, locate, marksOf, markSignature, quote } from "./highlights.ts";

const segment = (id, text) => ({ id, start: id * 2, end: id * 2 + 1.5, text, words: [] });
const segments = (...texts) => texts.map((t, i) => segment(i, t));
const screen = (list) => toSentences(list).map(({ key, text }) => ({ key, text }));
const made = (...texts) => {
  const list = segments(...texts);
  const runs = screen(list);
  return { list, runs, layout: layoutOf(list, runs) };
};

/** The place on screen of the nth occurrence of some words, ending where `to` does. */
function select({ runs, layout }, from, to = from) {
  const head = runs.find((r) => r.text.includes(from));
  const tail = [...runs].reverse().find((r) => r.text.includes(to));
  return anchorOf(layout, { run: head.key, offset: head.text.indexOf(from) }, { run: tail.key, offset: tail.text.indexOf(to) + to.length });
}

/** The words on screen under one highlight, run by run. */
function drawn({ runs, layout }, highlight) {
  const marks = marksOf(layout, [{ id: "h", ...highlight }]);
  return runs.flatMap((r) => (marks.pieces.get(r.key) ?? []).map((p) => r.text.slice(p.from, p.to)));
}

test("words inside one segment", () => {
  const page = made("Hello there, my old friend.");
  const found = select(page, "there, my");
  assert.deepEqual(found, { segment: 0, start: 6, endSegment: 0, end: 15, text: "there, my" });
  assert.deepEqual(drawn(page, found), ["there, my"]);
});

test("a sentence that spans segments", () => {
  const page = made("This sentence starts here", "and ends over there.");
  assert.equal(page.runs.length, 1);
  const found = select(page, "starts here and ends");
  assert.deepEqual(found, { segment: 0, start: 14, endSegment: 1, end: 8, text: "starts here and ends" });
  assert.deepEqual(drawn(page, found), ["starts here and ends"]);
});

test("across sentences and paragraphs, with the spaces between them marked too", () => {
  const list = [
    { id: 0, start: 0, end: 1, text: " First one. Second one.", words: [] },
    { id: 1, start: 9, end: 10, text: "After a pause.  ", words: [] },
  ];
  const runs = screen(list);
  assert.equal(toParagraphs(toSentences(list)).length, 2);
  const page = { list, runs, layout: layoutOf(list, runs) };
  const found = select(page, "one.", "After a");
  assert.equal(found.text, "one. Second one. After a");
  assert.deepEqual(drawn(page, found), ["one.", "Second one.", "After a"]);
  const marks = marksOf(page.layout, [{ id: "h", ...found }]);
  assert.deepEqual([...marks.bridges.keys()], [runs[0].key, runs[1].key]);
});

test("untidy white space: offsets are in the raw text, the words are tidied", () => {
  const page = made("  Two   spaces\nand a break ");
  const found = select(page, "spaces\nand");
  assert.deepEqual(found, { segment: 0, start: 8, endSegment: 0, end: 18, text: "spaces and" });
  assert.deepEqual(drawn(page, found), ["spaces\nand"]);
});

test("a selection of only space is nothing", () => {
  const page = made("One two.");
  const run = page.runs[0].key;
  assert.equal(anchorOf(page.layout, { run, offset: 3 }, { run, offset: 4 }), null);
  assert.equal(anchorOf(page.layout, { run, offset: 2 }, { run, offset: 2 }), null);
});

test("ends that fall on the space around words shrink to the words", () => {
  const page = made("One two three.");
  const run = page.runs[0].key;
  assert.equal(anchorOf(page.layout, { run, offset: 3 }, { run, offset: 8 }).text, "two");
});

test("right to left text, with a half space", () => {
  const page = made("سلام دنیا، من می‌روم خانه.", "فردا برمی‌گردم.");
  const found = select(page, "می‌روم خانه.", "فردا");
  assert.equal(found.text, "می‌روم خانه. فردا");
  assert.deepEqual([found.segment, found.endSegment], [0, 1]);
  assert.deepEqual(drawn(page, found), ["می‌روم خانه.", "فردا"]);
});

test("characters outside the basic plane are counted as one", () => {
  const page = made("A 🎉 party starts.");
  const found = select(page, "party");
  assert.deepEqual([found.start, found.end], [4, 9]);
  assert.deepEqual(drawn(page, found), ["party"]);
});

test("text joined without a space", () => {
  const page = made("今日は", "いい天気です。");
  assert.equal(page.runs[0].text, "今日はいい天気です。");
  const found = select(page, "はいい");
  assert.equal(found.text, "は いい");
  assert.deepEqual(drawn(page, found), ["はいい"]);
});

test("paragraphs of a slide, in the slide's one segment", () => {
  const list = [segment(0, "Title\n\nSome body\ntext here"), segment(1, ""), segment(2, "Last slide")];
  const runs = [
    { key: "0:0", text: "Title" },
    { key: "0:1", text: "Some body\ntext here" },
    { key: "2:0", text: "Last slide" },
  ];
  const layout = layoutOf(list, runs);
  const found = anchorOf(layout, { run: "0:1", offset: 5 }, { run: "2:0", offset: 4 });
  assert.equal(found.text, "body text here Last");
  assert.deepEqual([found.segment, found.endSegment, found.end], [0, 2, 4]);
  assert.equal(marksOf(layout, [{ id: "h", ...found }]).pieces.size, 2);
});

test("round trip from every word to every later word", () => {
  const page = made("Alpha beta. Gamma", "delta epsilon! Zeta eta", " theta. ");
  const places = page.runs.flatMap((r) => [...r.text.matchAll(/\S+/g)].map((m) => ({ run: r.key, from: m.index, to: m.index + m[0].length })));
  for (let i = 0; i < places.length; i++) {
    for (let j = i; j < places.length; j++) {
      const found = anchorOf(page.layout, { run: places[i].run, offset: places[i].from }, { run: places[j].run, offset: places[j].to });
      assert.equal(quote(page.list, found), found.text);
      const pieces = marksOf(page.layout, [{ id: "h", ...found }]).pieces;
      const back = page.runs.flatMap((r) => (pieces.get(r.key) ?? []).map((p) => r.text.slice(p.from, p.to))).join(" ");
      assert.equal(back, found.text);
    }
  }
});

test("overlapping highlights share the part they have in common", () => {
  const page = made("one two three four");
  const a = { id: "a", ...select(page, "one two three") };
  const b = { id: "b", ...select(page, "two three four") };
  const marks = marksOf(page.layout, [a, b]);
  const text = page.runs[0].text;
  assert.deepEqual(
    marks.pieces.get(page.runs[0].key).map((p) => [text.slice(p.from, p.to), p.ids]),
    [
      ["one ", ["a"]],
      ["two three", ["a", "b"]],
      [" four", ["b"]],
    ],
  );
  assert.notEqual(markSignature(marks, [page.runs[0].key]), markSignature(marksOf(page.layout, [a]), [page.runs[0].key]));
});

test("words that moved are found again, the nearest first", () => {
  const kept = { segment: 3, start: 8, endSegment: 3, end: 19, text: "same phrase" };
  const now = segments("the same phrase", "new", "new", "new", "again the same phrase");
  assert.deepEqual(locate(now, kept), { segment: 4, start: 10, endSegment: 4, end: 21 });
});

test("words that are gone mark nothing, and are not found inside other words", () => {
  const kept = { segment: 0, start: 0, endSegment: 0, end: 3, text: "art" };
  assert.equal(locate(segments("we start late"), kept), null);
  assert.equal(locate(segments("nothing of it"), kept), null);
  assert.deepEqual(locate(segments("we start late", "with art."), kept), { segment: 1, start: 5, endSegment: 1, end: 8 });
  const layout = layoutOf(segments("x"), [{ key: "0.0", text: "x" }]);
  assert.equal(marksOf(layout, [{ id: "h", ...kept }]).pieces.size, 0);
});

test("words found again across a segment break", () => {
  const kept = { segment: 7, start: 0, endSegment: 7, end: 9, text: "one  two" };
  assert.deepEqual(locate(segments("and one", "two more"), kept), { segment: 0, start: 4, endSegment: 1, end: 3 });
});
