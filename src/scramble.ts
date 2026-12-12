/**
 * Text "scramble" effect for headlines: the text is typed out left to right, every
 * newly typed letter flickers through a few random glyphs before it settles, and a couple of
 * random glyphs flash ahead of the cursor. Text that has not been reached yet is not shown.
 *
 * Pure and deterministic given `rand` (no DOM, no timers), so it is unit tested in Node and
 * driven by requestAnimationFrame in the browser (web/scramble.ts). Call `next()` once per tick.
 */

export interface ScrambleOptions {
  /** Letters typed per tick. */
  step?: number;
  /** Random glyphs sprinkled ahead of the cursor per tick. */
  seed?: number;
  /** How many ticks a letter flickers before it settles (typed letters get this + 0..half of it). */
  scramble?: number;
  /** Probability (0..1) that a glyph flickers at all. */
  chance?: number;
  /** Char-code range the random glyphs are drawn from (inclusive). */
  range?: readonly [number, number];
  /** Characters that are never scrambled and appear as soon as they are reached. */
  ignore?: readonly string[];
}

/** The numbers used for the scramble effect for its navigation links. */
export const DEFAULTS = {
  step: 1,
  seed: 2,
  scramble: 2,
  chance: 1,
  range: [65, 125],
  ignore: [" "],
} as const satisfies ScrambleOptions;

/** Time between two ticks: site advances every second animation frame (~33 ms). */
export const TICK_MS = 1000 / 30;

/** Aim for the whole effect to take about a second, however long the headline is. */
export const TARGET_MS = 1000;

/** Letters per tick that keep `length` characters within TARGET_MS. */
export function stepFor(length: number): number {
  return Math.max(1, Math.ceil((length * TICK_MS) / TARGET_MS));
}

export interface Scrambler {
  /** Advance one tick and return the text to show now. */
  next(): string;
  /** True once `next()` has returned the final, real text. */
  readonly done: boolean;
}

export function startScramble(
  text: string,
  rand: () => number = Math.random,
  options: ScrambleOptions = {},
): Scrambler {
  const o = { ...DEFAULTS, step: stepFor(Array.from(text).length), ...options };
  const chars = Array.from(text);
  const n = chars.length;
  const randInt = (a: number, b: number) => Math.floor(rand() * (b - a + 1)) + a;
  const flickers = () => rand() < o.chance;
  const glyph = () => String.fromCharCode(randInt(o.range[0], o.range[1]));
  // per position: a number = flicker ticks left, a string = settled character, null = not reached
  const slots: (number | string | null)[] = chars.map((c) => (o.ignore.includes(c) ? c : null));
  let reached = 0; // how many positions the cursor has passed
  let ticks = 0;
  const state = { done: false };

  const render = (): string => {
    let out = "";
    slots.forEach((slot, t) => {
      if (typeof slot === "number" && slot > 0) {
        out += glyph();
        if (t <= reached) slots[t] = slot - 1;
      } else if (typeof slot === "number") {
        if (t < reached) {
          slots[t] = chars[t]!; // flicker over: settle on the real character
          out += chars[t]!;
        }
      } else if (typeof slot === "string" && t < reached) {
        out += slot;
      }
      // not reached yet (null, or an ignored character ahead of the cursor): shows nothing
    });
    return out;
  };

  return {
    get done() {
      return state.done;
    },
    next() {
      ticks++;
      for (let i = 0; i < o.step && reached < n; i++) {
        const c = chars[reached]!;
        if (!o.ignore.includes(c)) {
          slots[reached] = flickers() ? o.scramble + randInt(0, Math.ceil(o.scramble / 2)) : 0;
        }
        reached++;
      }
      for (let i = 0; i < o.seed; i++) {
        const t = randInt(reached, n);
        if (slots[t] === null) slots[t] = flickers() ? o.scramble : 0;
      }
      const out = render();
      // the ticks bound is a safety net so a pathological `rand` can never loop forever
      if ((reached >= n && out === text) || ticks > n * (o.scramble + 4) + 50) {
        state.done = true;
        return text;
      }
      return out;
    },
  };
}
