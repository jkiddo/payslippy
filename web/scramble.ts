/**
 * Headline scramble effect (see src/scramble.ts for the algorithm). It plays when a headline first
 * scrolls into view and again when the pointer moves over it.
 *
 * Accessibility and layout:
 *  - the real text stays in the DOM (only made transparent while the effect runs), so screen
 *    readers read the headline, never the random glyphs; the animated copy is aria-hidden;
 *  - the animated copy is stacked on top of the real text in one grid cell and takes no width of
 *    its own, so the headline never changes size or wraps differently while it plays;
 *  - nothing runs when the user prefers reduced motion.
 */
import { startScramble, TICK_MS, type Scrambler } from "../src/scramble.js";

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

interface Target {
  wrap: HTMLElement;
  fx: HTMLElement;
  text: string;
  frame: number;
  run?: Scrambler;
}

const targets = new WeakMap<Element, Target[]>();

/** Wrap each non-empty text node directly inside `el` (child elements such as swatches stay). */
function prepare(el: HTMLElement): Target[] {
  const known = targets.get(el);
  if (known) return known;
  const made: Target[] = [];
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
    const text = node.textContent;
    const wrap = document.createElement("span");
    wrap.className = "scr";
    const real = document.createElement("span");
    real.className = "scr-real";
    real.textContent = text;
    const fx = document.createElement("span");
    fx.className = "scr-fx";
    fx.setAttribute("aria-hidden", "true");
    wrap.append(real, fx);
    node.replaceWith(wrap);
    made.push({ wrap, fx, text, frame: 0 });
  }
  targets.set(el, made);
  return made;
}

function play(t: Target): void {
  cancelAnimationFrame(t.frame);
  const run = startScramble(t.text);
  t.run = run;
  t.wrap.classList.add("run");
  let last = -Infinity;
  const tick = (now: number): void => {
    if (now - last >= TICK_MS) {
      last = now;
      t.fx.textContent = run.next();
      if (run.done) {
        t.wrap.classList.remove("run");
        t.fx.textContent = "";
        return;
      }
    }
    t.frame = requestAnimationFrame(tick);
  };
  t.frame = requestAnimationFrame(tick);
}

const seen = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      seen.unobserve(e.target);
      for (const t of targets.get(e.target) ?? []) play(t);
    }
  },
  { threshold: 0.6 },
);

/** Make every matching headline under `root` scramble in when it becomes visible. */
export function scrambleHeadlines(root: ParentNode, selector: string): void {
  if (reduceMotion.matches) return;
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    if (!prepare(el).length) continue;
    seen.observe(el);
    el.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "mouse") return;
      for (const t of targets.get(el) ?? []) play(t);
    });
  }
}
