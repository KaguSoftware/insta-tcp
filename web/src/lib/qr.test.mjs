// No independent decoder is installed here, so this checks the parts against the
// standard's published values and reads whole symbols back with its own reader.
import assert from "node:assert/strict";
import { test } from "node:test";

import { dataCodewords, errorCorrection, formatBits, qr, versionBits } from "./qr.ts";

test("Reed-Solomon matches the well-known 1-M example", () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(errorCorrection(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test("format and version strings match the standard's tables", () => {
  const formats = [
    "101010000010010", "101000100100101", "101111001111100", "101101101001011",
    "100010111111001", "100000011001110", "100111110010111", "100101010100000",
  ];
  formats.forEach((bits, mask) => assert.equal(formatBits(mask).toString(2).padStart(15, "0"), bits));
  assert.equal(versionBits(7), 0x07c94);
  assert.equal(versionBits(21), 0x15683);
  assert.equal(versionBits(40), 0x28c69);
});

test("byte capacity at level M matches the standard", () => {
  const capacity = (version) => Math.floor((dataCodewords(version) * 8 - 4 - (version < 10 ? 8 : 16)) / 8);
  for (const [version, bytes] of [[1, 14], [2, 26], [3, 42], [4, 62], [5, 84], [6, 106], [9, 180], [10, 213], [20, 666], [27, 1125], [40, 2331]]) {
    assert.equal(capacity(version), bytes, `version ${version}`);
  }
});

const MASKS = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];
// Level M block layout for the versions read back: blocks, check codewords per block.
const LAYOUT = { 1: [1, 10], 2: [1, 16], 4: [2, 18], 5: [2, 24], 7: [4, 18], 10: [5, 26] };
const ALIGN = { 1: [], 2: [6, 18], 4: [6, 26], 5: [6, 30], 7: [6, 22, 38], 10: [6, 28, 50] };

/** Reads a clean symbol: format, mask, zigzag, de-interleave, check, byte segment. */
function read(grid) {
  const size = grid.length;
  const version = (size - 17) / 4;
  const at = (i, j) => (grid[i][j] ? 1 : 0); // row, column

  const spots = [[0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8], [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]];
  const format = spots.reduce((value, [i, j], bit) => value | (at(i, j) << bit), 0);
  const mask = [0, 1, 2, 3, 4, 5, 6, 7].find((m) => formatBits(m) === format);
  assert.notEqual(mask, undefined, "format information");

  const reserved = (i, j) => {
    if (i === 6 || j === 6) return true;
    if ((i < 9 && j < 9) || (i < 9 && j >= size - 8) || (i >= size - 8 && j < 9)) return true;
    if (version >= 7 && ((i < 6 && j >= size - 11) || (j < 6 && i >= size - 11))) return true;
    const centres = ALIGN[version];
    const first = centres[0];
    const last = centres.at(-1);
    return centres.some((r) =>
      centres.some(
        (c) =>
          !((r === first && c === first) || (r === first && c === last) || (r === last && c === first)) &&
          Math.abs(i - r) <= 2 &&
          Math.abs(j - c) <= 2,
      ),
    );
  };

  const bits = [];
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let step = 0; step < size; step++) {
      const i = upward ? size - 1 - step : step;
      for (const j of [right, right - 1]) {
        if (!reserved(i, j)) bits.push(at(i, j) ^ (MASKS[mask](i, j) ? 1 : 0));
      }
    }
    upward = !upward;
  }
  const codewords = [];
  for (let n = 0; n + 8 <= bits.length; n += 8) {
    codewords.push(bits.slice(n, n + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
  }

  const [count, ecc] = LAYOUT[version];
  const data = codewords.length - count * ecc;
  const short = count - (codewords.length % count);
  const lengths = Array.from({ length: count }, (_, b) => Math.floor(data / count) + (b < short ? 0 : 1));
  const blocks = lengths.map(() => []);
  let next = 0;
  for (let n = 0; n < Math.max(...lengths); n++) {
    blocks.forEach((block, b) => n < lengths[b] && block.push(codewords[next++]));
  }
  const checks = blocks.map((_, b) => Array.from({ length: ecc }, (_, n) => codewords[data + n * count + b]));
  blocks.forEach((block, b) => assert.deepEqual(errorCorrection(block, ecc), checks[b], `block ${b}`));

  const stream = blocks.flat().flatMap((byte) => [7, 6, 5, 4, 3, 2, 1, 0].map((s) => (byte >>> s) & 1));
  const take = (from, length) => stream.slice(from, from + length).reduce((v, bit) => (v << 1) | bit, 0);
  assert.equal(take(0, 4), 0b0100, "byte mode");
  const header = version < 10 ? 8 : 16;
  const length = take(4, header);
  return new TextDecoder().decode(Uint8Array.from({ length }, (_, n) => take(4 + header + n * 8, 8)));
}

test("symbols read back to the text that went in", () => {
  const pairing = "http://192.168.100.200:3010/pair#AbCdEfGhIjKlMnOpQrStUv";
  for (const [text, version] of [
    ["insa", 1],
    ["https://example.test/a", 2],
    [pairing, 4],
    ["é".repeat(40), 5],
    ["x".repeat(110), 7],
    ["y".repeat(200), 10],
  ]) {
    const grid = qr(text);
    assert.equal(grid.length, version * 4 + 17);
    assert.equal(read(grid), text);
  }
});

test("finder and timing patterns are where a scanner looks", () => {
  const grid = qr("insa");
  const finder = ["1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111"];
  for (const [top, left] of [[0, 0], [0, 14], [14, 0]]) {
    finder.forEach((row, i) => {
      assert.equal(grid[top + i].slice(left, left + 7).map(Number).join(""), row);
    });
  }
  for (let n = 8; n <= 12; n++) assert.equal(grid[6][n], n % 2 === 0);
  assert.equal(grid[13][8], true); // always dark
});

test("refuses what cannot fit", () => {
  assert.throws(() => qr("z".repeat(2332)), RangeError);
});
