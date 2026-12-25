// node --test src/lib/slides.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { escapeHtml, paragraphRuns, screenText, slideCount, slideParagraphs, slidesHtml, slidesText } from "./slides.ts";

const slides = (...texts) => texts.map((text) => ({ text }));

test("slide counts", () => {
  assert.equal(slideCount(1), "1 slide");
  assert.equal(slideCount(10), "10 slides");
});

test("paragraphs are split on blank lines, keeping single line breaks", () => {
  assert.deepEqual(slideParagraphs("One\ntwo\n\n  \nThree \n"), ["One\ntwo", "Three"]);
  assert.deepEqual(slideParagraphs(""), []);
  assert.deepEqual(slideParagraphs(" \n\n "), []);
});

test("plain text separates slides and leaves out silent ones", () => {
  assert.equal(slidesText(slides("A\n\nB", "", "C")), "A\n\nB\n\n---\n\nC");
  assert.equal(slidesText(slides("", "")), "");
});

test("markup characters are escaped", () => {
  assert.equal(escapeHtml(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
});

test("html holds every picture in order, each before its own text", () => {
  const html = slidesHtml(
    ["data:image/jpeg;base64,AAA", "data:image/jpeg;base64,BBB", "data:image/jpeg;base64,CCC"],
    slides("<script>alert(1)</script>\nnext", "", "Last\n\nwords"),
  );
  assert.equal(
    html,
    [
      '<p><img src="data:image/jpeg;base64,AAA" alt="Slide 1" width="540"></p><p dir="auto">&lt;script&gt;alert(1)&lt;/script&gt;<br>next</p>',
      '<p><img src="data:image/jpeg;base64,BBB" alt="Slide 2" width="540"></p>',
      '<p><img src="data:image/jpeg;base64,CCC" alt="Slide 3" width="540"></p><p dir="auto">Last</p><p dir="auto">words</p>',
    ].join("\n"),
  );
});

test("on-screen text, with and without times", () => {
  const list = [
    { id: 0, start: 1, text: "Buy now\n\nToday" },
    { id: 1, start: 5, text: "" },
    { id: 2, start: 65, text: "Bye" },
  ];
  assert.equal(screenText(list), "Buy now\n\nToday\n\nBye");
  assert.equal(screenText(list, (s) => `${s}s`), "1s  Buy now\n\nToday\n\n65s  Bye");
  assert.deepEqual(paragraphRuns(list).map((r) => r.key), ["0:0", "0:1", "2:0"]);
});
