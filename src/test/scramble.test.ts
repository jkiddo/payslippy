import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { startScramble, stepFor, TARGET_MS, TICK_MS, type Scrambler } from "../scramble.js";

/** Deterministic pseudo-random numbers (mulberry32), so a failing run can be replayed. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function run(text: string, seed = 1, options = {}): string[] {
  const s: Scrambler = startScramble(text, seeded(seed), options);
  const frames: string[] = [];
  for (let i = 0; i < 1000 && !s.done; i++) frames.push(s.next());
  return frames;
}

describe("startScramble", () => {
  test("always ends on the real text, then reports done", () => {
    for (const text of [
      "Into your bank account",
      "Where each month's pay went",
      "Tax",
      "Lønseddel æøå",
    ]) {
      for (let seed = 1; seed <= 20; seed++) {
        const frames = run(text, seed);
        assert.equal(frames.at(-1), text, `${text} / seed ${seed}`);
      }
    }
  });

  test("types out left to right: a letter is settled three ticks after it is reached", () => {
    // seed 0 keeps the random glyphs ahead of the cursor out of the way
    const text = "Holiday left";
    for (let seed = 1; seed <= 20; seed++) {
      run(text, seed, { seed: 0 }).forEach((frame, tick) => {
        const settled = Math.max(0, tick - 2);
        assert.equal(frame.slice(0, settled), text.slice(0, settled), `tick ${tick}, seed ${seed}`);
        assert.equal(frame.length, Math.min(tick + 1, text.length), `length at tick ${tick}`);
      });
    }
  });

  test("text that has not been reached yet is not shown, so frames never outgrow it", () => {
    const text = "Paid in tax";
    for (const frame of run(text, 3)) assert.ok(frame.length <= text.length, frame);
    assert.equal(run(text, 3)[0]!.length < text.length, true);
  });

  test("letters flicker through random glyphs from the A..} range before settling", () => {
    const text = "Pension";
    const frames = run(text, 5);
    const glyphs = new Set<string>();
    for (const frame of frames) {
      Array.from(frame).forEach((c, i) => {
        if (c !== text[i]) glyphs.add(c);
      });
    }
    assert.ok(glyphs.size > 3, "expected several different random glyphs");
    for (const g of glyphs) {
      const code = g.charCodeAt(0);
      assert.ok(code >= 65 && code <= 125, `${g} (${code}) outside the range`);
    }
  });

  test("spaces are never scrambled", () => {
    const text = "Month by month";
    for (const frame of run(text, 7)) {
      // a space can only appear where the real text has one
      Array.from(frame).forEach((c, i) => {
        if (c === " ") assert.equal(text[i], " ", frame);
      });
    }
  });

  test("chance 0 types the text out without any flicker", () => {
    const text = "No flicker";
    const frames = run(text, 1, { chance: 0 });
    for (const frame of frames) assert.ok(text.startsWith(frame), frame);
    assert.equal(frames.at(-1), text);
  });

  test("more letters per tick means fewer ticks", () => {
    const slow = run("A fairly long headline here", 1, { step: 1 }).length;
    const fast = run("A fairly long headline here", 1, { step: 4 }).length;
    assert.ok(fast < slow);
  });

  test("empty text finishes at once; whitespace-only text is typed out like any other", () => {
    const empty = startScramble("");
    assert.equal(empty.next(), "");
    assert.equal(empty.done, true);
    assert.deepEqual(run("   ", 1), [" ", "  ", "   "]);
  });

  test("handles astral characters and stays deterministic for a seed", () => {
    assert.equal(run("a😀b", 2).at(-1), "a😀b");
    assert.deepEqual(run("Deterministic", 9), run("Deterministic", 9));
  });

  test("done only flips with the final tick, and next() after done keeps returning the text", () => {
    const s = startScramble("Hi", seeded(4));
    let last = "";
    while (!s.done) last = s.next();
    assert.equal(last, "Hi");
    assert.equal(s.next(), "Hi");
  });
});

describe("stepFor", () => {
  test("short headlines type one letter per tick; long ones speed up to stay near a second", () => {
    assert.equal(stepFor(10), 1);
    assert.equal(stepFor(27), 1);
    assert.ok(stepFor(200) > 1);
    assert.ok(Math.ceil(200 / stepFor(200)) * TICK_MS <= TARGET_MS + TICK_MS);
  });
});
