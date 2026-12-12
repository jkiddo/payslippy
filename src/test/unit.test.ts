/**
 * Unit tests for the pure parts of the parser. They build word boxes directly (no PDF), so
 * every layout rule -- columns, regions, modes -- can be exercised in isolation.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { TextItem } from "pdfjs-dist/types/src/display/api.js";
import {
  assignColumns,
  buildHolidaySummary,
  buildTaxSummary,
  groupLines,
  holidayYearFor,
  parseDkNumber,
  parseInfoLine,
  parsePages,
  parsePairs,
  parsePeriod,
  unreadableNumbers,
  wordsFromTextItems,
  type Payslip,
  type Word,
} from "../parsePayslip.js";

const CHAR = 6; // pt per character, like the real Courier-ish font

/** A word whose left edge is x0. */
const word = (text: string, x0: number, top: number): Word => ({
  text,
  x0,
  x1: x0 + CHAR * text.length,
  top,
  bottom: top + 10,
});

/** A word whose right edge is x1 (how numeric columns are laid out). */
const atRight = (text: string, x1: number, top: number): Word =>
  word(text, x1 - CHAR * text.length, top);

/** A sentence laid out left to right with one-character spaces. */
function sentence(text: string, x: number, top: number): Word[] {
  const out: Word[] = [];
  for (const t of text.split(" ")) {
    out.push(word(t, x, top));
    x += CHAR * (t.length + 1);
  }
  return out;
}

const line = (text: string, x = 40, top = 100): Word[] => sentence(text, x, top);

// Column anchors used by the table tests: right edges of Grundlag / Enheder / Sats / Beløb
const ANCHORS = { grundlag: 300, enheder: 360, sats: 420, beløb: 500 };

/** Table header row for parsePages tests. */
const header = (top: number): Word[] => [
  word("Specifikation", 40, top),
  atRight("Grundlag", 300, top),
  atRight("Enheder", 360, top),
  atRight("Sats", 420, top),
  atRight("Beløb", 500, top),
];

const PERIOD_LINE = (top = 160): Word[] =>
  sentence("Lønseddel perioden 1. november 2026 - 30. november 2026", 40, top);

// -------------------------------------------------------------------------------------

describe("parseDkNumber", () => {
  test("plain, thousands-grouped and sloppy-grouped numbers", () => {
    assert.equal(parseDkNumber("0,45"), 0.45);
    assert.equal(parseDkNumber("160,33"), 160.33);
    assert.equal(parseDkNumber("1.235,00"), 1235);
    assert.equal(parseDkNumber("1.235.439,42"), 1235439.42);
    assert.equal(parseDkNumber("1235.439,42"), 1235439.42);
  });

  test("trailing minus means negative", () => {
    assert.equal(parseDkNumber("134,83-"), -134.83);
    assert.equal(JSON.stringify(parseDkNumber("0,00-")), "0"); // -0 serialises as plain 0
  });

  test("rejects everything that is not exactly an amount", () => {
    for (const bad of [
      "",
      "1000",
      "1,5",
      "1,234",
      "12,3",
      ",50",
      "1.23,45",
      "1.2345,00",
      "abc",
      "10,00%",
      "10,00--",
      "-10,00",
      " 10,00",
      "10,00 ",
      "10.00",
      "1,000,00",
    ]) {
      assert.equal(parseDkNumber(bad), null, JSON.stringify(bad));
    }
  });
});

describe("unreadableNumbers", () => {
  test("flags amount-like tokens that are not valid amounts", () => {
    const words = ["2.458,00—-", "10,00~", "1,5x", "98.250,0O"].map((t, i) => word(t, i * 80, 0));
    assert.deepEqual(unreadableNumbers(words), ["2.458,00—-", "10,00~", "1,5x", "98.250,0O"]);
  });

  test("ignores valid amounts, codes, percentages and plain words", () => {
    const words = [
      "10,00-",
      "1.235,00",
      "1000",
      "50%",
      "kr.",
      "F0126",
      "30-11-2026",
      "25.05.+05.06.",
    ].map((t, i) => word(t, i * 80, 0));
    assert.deepEqual(unreadableNumbers(words), []);
  });
});

describe("groupLines", () => {
  test("returns nothing for no words", () => {
    assert.deepEqual(groupLines([]), []);
  });

  test("words within 3pt of the line's first word share a line, sorted left to right", () => {
    const lines = groupLines([word("b", 50, 102), word("a", 10, 100), word("c", 90, 103)]);
    assert.equal(lines.length, 1);
    assert.deepEqual(
      lines[0]!.map((w) => w.text),
      ["a", "b", "c"],
    );
  });

  test("a gap above 3pt starts a new line; lines come out top to bottom", () => {
    const lines = groupLines([word("low", 10, 120), word("high", 10, 100), word("mid", 10, 110)]);
    assert.deepEqual(
      lines.map((l) => l.map((w) => w.text)),
      [["high"], ["mid"], ["low"]],
    );
  });

  test("line membership is measured from the first word, so drift cannot chain lines together", () => {
    const lines = groupLines([word("a", 0, 100), word("b", 10, 102.5), word("c", 20, 105)]);
    assert.deepEqual(
      lines.map((l) => l.map((w) => w.text)),
      [["a", "b"], ["c"]],
    );
  });

  test("does not mutate its input", () => {
    const input = [word("b", 50, 100), word("a", 10, 100)];
    groupLines(input);
    assert.deepEqual(
      input.map((w) => w.text),
      ["b", "a"],
    );
  });
});

describe("assignColumns", () => {
  const w = (text: string, x1: number) => atRight(text, x1, 0);

  test("assigns by nearest right edge", () => {
    assert.deepEqual(
      assignColumns([w("1,00", 298), w("2,00", 362), w("3,00", 419), w("4,00", 503)], ANCHORS),
      { grundlag: 1, enheder: 2, sats: 3, beløb: 4 },
    );
  });

  test("a trailing minus shifts the edge by one character", () => {
    // "5,00-" is 5 chars wide; its right edge sits one glyph to the right of the digits
    assert.deepEqual(assignColumns([w("5,00-", 506)], ANCHORS), { beløb: -5 });
  });

  test("tolerance is inclusive at 12pt; further away becomes extra", () => {
    assert.deepEqual(assignColumns([w("1,00", 512)], ANCHORS), { beløb: 1 });
    assert.deepEqual(assignColumns([w("1,00", 512.5)], ANCHORS), { extra: 1 });
    assert.deepEqual(assignColumns([w("1,00", 100)], ANCHORS), { extra: 1 });
  });

  test("ignores non-numeric words", () => {
    assert.deepEqual(assignColumns([w("Månedsløn", 200), w("F0126", 250)], ANCHORS), {});
  });

  test("a later value in the same column wins", () => {
    assert.deepEqual(assignColumns([w("1,00", 500), w("2,00", 500)], ANCHORS), { beløb: 2 });
  });

  test("throws a clear error when there are numbers but no header anchors", () => {
    assert.throws(() => assignColumns([w("1,00", 500)], {}), /Specifikation/);
    assert.deepEqual(assignColumns([w("abc", 500)], {}), {});
  });
});

describe("parsePairs", () => {
  test("reads 'label value' pairs left to right", () => {
    assert.deepEqual(parsePairs(line("AM-grundlag 210.150,30 AM-pens. firma 24.987,20")), [
      ["AM-grundlag", 210150.3],
      ["AM-pens. firma", 24987.2],
    ]);
  });

  test("keeps multi-word labels and negative values", () => {
    assert.deepEqual(parsePairs(line("Indv ferieår DG 4,16- Timer år/dato 912,60")), [
      ["Indv ferieår DG", -4.16],
      ["Timer år/dato", 912.6],
    ]);
  });

  test("a label without a value is dropped; a value without a label has an empty label", () => {
    assert.deepEqual(parsePairs(line("Kun label")), []);
    assert.deepEqual(parsePairs(line("12,50")), [["", 12.5]]);
    assert.deepEqual(parsePairs(line("A 1,00 trailing words")), [["A", 1]]);
  });
});

describe("parseInfoLine", () => {
  test("splits on the first colon", () => {
    assert.deepEqual(parseInfoLine(line("Normtid : 0,00 /148,00")), ["Normtid", "0,00 /148,00"]);
    assert.deepEqual(parseInfoLine(line("Tid : 12:30")), ["Tid", "12:30"]);
  });

  test("an empty value becomes null", () => {
    assert.deepEqual(parseInfoLine(line("Fratrædelsesdato :")), ["Fratrædelsesdato", null]);
  });

  test("a line without a colon is not an info line", () => {
    assert.equal(parseInfoLine(line("Ingen kolon her")), null);
  });
});

describe("parsePeriod", () => {
  test("year only on the end date applies to both", () => {
    assert.deepEqual(parsePeriod(line("Lønseddel for perioden 1. november - 30. november 2026")), {
      start: "2026-11-01",
      end: "2026-11-30",
      raw: "1. november - 30. november 2026",
    });
  });

  test("years on both dates are honoured (period spanning New Year)", () => {
    const p = parsePeriod(line("Lønseddel perioden 15. december 2025 - 14. januar 2026"));
    assert.equal(p?.start, "2025-12-15");
    assert.equal(p?.end, "2026-01-14");
  });

  test("a year only on the start date applies to both", () => {
    const p = parsePeriod(line("Lønseddel perioden 1. maj 2026 - 31. maj"));
    assert.equal(p?.start, "2026-05-01");
    assert.equal(p?.end, "2026-05-31");
  });

  test("month names are case-insensitive and Danish (maj, marts)", () => {
    assert.equal(parsePeriod(line("perioden 1. Marts 2026 - 31. MAJ 2026"))?.end, "2026-05-31");
  });

  test("leap day is valid only in a leap year", () => {
    assert.equal(parsePeriod(line("perioden 1. februar - 29. februar 2028"))?.end, "2028-02-29");
    assert.throws(
      () => parsePeriod(line("perioden 1. februar - 29. februar 2026")),
      /Invalid date/,
    );
  });

  test("unknown month names and impossible days throw", () => {
    assert.throws(() => parsePeriod(line("perioden 1. nov - 30. nov 2026")), /Invalid date/);
    assert.throws(
      () => parsePeriod(line("perioden 1. november - 31. november 2026")),
      /Invalid date/,
    );
  });

  test("a line without a period returns null", () => {
    assert.equal(parsePeriod(line("Lønseddel uden dato")), null);
  });
});

describe("holidayYearFor", () => {
  test("1 September starts a new holiday year", () => {
    assert.equal(holidayYearFor("2026-08-31"), "2025/26");
    assert.equal(holidayYearFor("2026-09-01"), "2026/27");
    assert.equal(holidayYearFor("2026-12-31"), "2026/27");
    assert.equal(holidayYearFor("2027-01-01"), "2026/27");
  });

  test("century rollover keeps two-digit suffix", () => {
    assert.equal(holidayYearFor("2099-10-01"), "2099/00");
  });
});

describe("buildHolidaySummary", () => {
  const base = (ytd: Record<string, number>, end?: string): Payslip =>
    ({
      year_to_date: ytd,
      period: end ? { start: "2026-11-01", end, raw: "" } : null,
    }) as Payslip;

  test("returns null when no holiday field is present", () => {
    assert.equal(buildHolidaySummary(base({ "AM-grundlag": 1 })), null);
  });

  test("sums current + carried-over days and reports feriefri separately", () => {
    const h = buildHolidaySummary(
      base({ "Indv ferieår DG": 4.16, "Tidl ferieår DG": 14.35, Feriefridage: 3 }, "2026-11-30"),
    )!;
    assert.equal(h.total_days, 18.51);
    assert.equal(h.current_year_days, 4.16);
    assert.equal(h.carried_over_days, 14.35);
    assert.equal(h.feriefri_balance_days, 3);
    assert.equal(h.holiday_year, "2026/27");
    assert.equal(h.as_of, "2026-11-30");
  });

  test("rounds the total to 2 decimals (no float noise)", () => {
    const h = buildHolidaySummary(
      base({ "Indv ferieår DG": 0.1, "Tidl ferieår DG": 0.2 }, "2026-11-30"),
    )!;
    assert.equal(h.total_days, 0.3);
  });

  test("missing values are null, not omitted or zero", () => {
    const h = buildHolidaySummary(base({ "Indv ferieår DG": 9.36 }))!;
    assert.equal(h.carried_over_days, null);
    assert.equal(h.feriefri_balance_days, null);
    assert.equal(h.holiday_year, null);
    assert.equal(h.as_of, null);
    assert.equal(h.total_days, 9.36);
    assert.ok("carried_over_days" in JSON.parse(JSON.stringify(h)));
  });

  test("feriefri alone is enough to produce a block, with total 0", () => {
    const h = buildHolidaySummary(base({ Feriefridage: 2.1 }, "2026-11-30"))!;
    assert.equal(h.total_days, 0);
    assert.equal(h.feriefri_balance_days, 2.1);
  });
});

describe("wordsFromTextItems", () => {
  const style = { F1: { descent: -0.2 } };
  const item = (str: string, x: number, y: number, width: number, size = 10): TextItem => ({
    str,
    transform: [size, 0, 0, size, x, y],
    width,
    height: size,
    fontName: "F1",
    dir: "ltr",
    hasEOL: false,
  });

  test("splits a run on spaces and positions words by even character width", () => {
    const [a, b] = wordsFromTextItems([item("AB CD", 10, 800, 30)], style, 842);
    assert.deepEqual([a!.text, a!.x0, a!.x1], ["AB", 10, 22]);
    assert.deepEqual([b!.text, b!.x0, b!.x1], ["CD", 28, 40]);
  });

  test("converts PDF coordinates to a top-down `top` using the font descent", () => {
    // baseline 800, size 10, descent -0.2 -> glyph box 798..808 -> top = 842 - 808
    const [w] = wordsFromTextItems([item("X", 0, 800, 6)], style, 842);
    assert.equal(w!.top, 34);
    assert.equal(w!.bottom, 44);
  });

  test("falls back to a default descent for unknown fonts", () => {
    const [w] = wordsFromTextItems([item("X", 0, 800, 6)], {}, 842);
    assert.equal(w!.top, 34);
  });

  test("adjacent runs within 3pt merge into one word; larger gaps split", () => {
    const merged = wordsFromTextItems(
      [item("AB", 10, 800, 12), item("CD", 24, 800, 12)],
      style,
      842,
    );
    assert.deepEqual(
      merged.map((w) => w.text),
      ["ABCD"],
    ); // 2pt gap
    const split = wordsFromTextItems(
      [item("AB", 10, 800, 12), item("CD", 30, 800, 12)],
      style,
      842,
    );
    assert.deepEqual(
      split.map((w) => w.text),
      ["AB", "CD"],
    ); // 8pt gap
  });

  test("runs whose baselines differ by at most 3pt are one line, even if emitted out of order", () => {
    const words = wordsFromTextItems(
      [item("second", 100, 799, 36), item("first", 10, 800, 30)],
      style,
      842,
    );
    assert.deepEqual(
      words.map((w) => w.text),
      ["first", "second"],
    );
  });

  test("separate lines stay separate and come out top to bottom", () => {
    const words = wordsFromTextItems(
      [item("low", 10, 700, 18), item("high", 10, 800, 24)],
      style,
      842,
    );
    assert.deepEqual(
      words.map((w) => w.text),
      ["high", "low"],
    );
  });

  test("skips empty and whitespace-only runs", () => {
    const words = wordsFromTextItems(
      [item("", 0, 800, 0), item("   ", 0, 800, 18), item("A", 30, 800, 6)],
      style,
      842,
    );
    assert.deepEqual(
      words.map((w) => w.text),
      ["A"],
    );
  });
});

// -------------------------------------------------------------------------------------

describe("parsePages: header region", () => {
  const headerPage = (): Word[] => [
    ...line("Acme ApS", 40, 30),
    ...line("Vejen 1", 40, 42),
    ...line("CVR-nummer : 12345678", 320, 30),
    ...line("Normtid : 0,00 /148,00", 320, 42),
    ...line("Jens Jensen", 40, 100),
    ...line("Gade 2", 40, 112),
    ...line("Bilag 77", 200, 124),
    ...PERIOD_LINE(160),
  ];

  test("routes lines to employer, employee, reference and the info box by position", () => {
    const r = parsePages([headerPage()], "x.pdf");
    assert.deepEqual(r.employer, { name: "Acme ApS", address: ["Vejen 1"] });
    assert.deepEqual(r.employee, { name: "Jens Jensen", address: ["Gade 2"] });
    assert.equal(r.document_reference, "Bilag 77");
    assert.deepEqual(r.info, { "CVR-nummer": "12345678", Normtid: "0,00 /148,00" });
    assert.equal(r.period?.start, "2026-11-01");
  });

  test("the first occurrence of an info key wins", () => {
    const r = parsePages(
      [
        [
          ...line("Medarbejder : 1", 320, 30),
          ...line("Medarbejder : 2", 320, 42),
          ...PERIOD_LINE(),
        ],
      ],
      "x.pdf",
    );
    assert.equal(r.info["Medarbejder"], "1");
  });

  test("employer/employee boundary is top < 65 (exclusive)", () => {
    const above = parsePages([[...line("X", 40, 64.9), ...PERIOD_LINE()]], "x.pdf");
    assert.equal(above.employer.name, "X");
    const at = parsePages([[...line("X", 40, 65), ...PERIOD_LINE()]], "x.pdf");
    assert.equal(at.employee.name, "X");
    assert.deepEqual(at.employer, {});
  });

  test("employee/reference boundary is first word x0 < 150 (exclusive)", () => {
    const left = parsePages([[...line("X", 149.9, 100), ...PERIOD_LINE()]], "x.pdf");
    assert.equal(left.employee.name, "X");
    const right = parsePages([[...line("X", 150, 100), ...PERIOD_LINE()]], "x.pdf");
    assert.equal(right.document_reference, "X");
  });

  test("info box boundary is x0 >= 300 (inclusive)", () => {
    const left = parsePages([[word("K:v", 299.9, 30), ...PERIOD_LINE()]], "x.pdf");
    assert.deepEqual(left.info, {});
    assert.equal(left.employer.name, "K:v");
    const right = parsePages([[word("K:v", 300, 30), ...PERIOD_LINE()]], "x.pdf");
    assert.deepEqual(right.info, { K: "v" });
  });

  test("empty regions are left as empty objects / absent", () => {
    const r = parsePages([PERIOD_LINE()], "x.pdf");
    assert.deepEqual(r.employer, {});
    assert.deepEqual(r.employee, {});
    assert.equal("document_reference" in r, false);
    assert.deepEqual(r.info, {});
  });

  test("source is passed through; empty input yields an empty result without _unparsed", () => {
    const r = parsePages([], "empty.pdf");
    assert.equal(r.source, "empty.pdf");
    assert.equal(r.period, null);
    assert.deepEqual(r.specifikation, []);
    assert.equal("_unparsed" in r, false);
    assert.equal(r.holiday, null);
  });
});

describe("parsePages: specifikation table", () => {
  /** A one-page payslip whose table body is `rows` (each a list of words). */
  const page = (...rows: Word[][]): Word[] => [...PERIOD_LINE(160), ...header(190), ...rows.flat()];

  test("reads description, tag and column values", () => {
    const r = parsePages(
      [
        page([
          word("8250", 40, 205),
          ...sentence("A-skat af løn F1026", 76, 205),
          atRight("1.347,00", 360, 205),
          atRight("36,00", 420, 205),
          atRight("10.322,00-", 500, 205),
        ]),
      ],
      "x.pdf",
    );
    assert.deepEqual(r.specifikation, [
      {
        code: "8250",
        description: "A-skat af løn",
        tag: "F1026",
        enheder: 1347,
        sats: 36,
        beløb: -10322,
      },
    ]);
  });

  test("only the first F/T tag is a tag; a second one stays in the description", () => {
    const r = parsePages(
      [page([word("8250", 40, 205), ...sentence("A-skat F1026 T1026", 76, 205)])],
      "x.pdf",
    );
    assert.equal(r.specifikation[0]!.tag, "F1026");
    assert.equal(r.specifikation[0]!.description, "A-skat T1026");
  });

  test("accepts 4- and 5-digit codes but not 3 or 6 digits", () => {
    const r = parsePages(
      [
        page(
          [word("1000", 40, 205), word("Four", 76, 205)],
          [word("75200", 40, 217), word("Five", 80, 217)],
          [word("100", 40, 229), word("Three", 80, 229)],
          [word("123456", 40, 241), word("Six", 90, 241)],
        ),
      ],
      "x.pdf",
    );
    assert.deepEqual(
      r.specifikation.map((i) => i.code),
      ["1000", "75200"],
    );
    assert.deepEqual(
      r._unparsed?.map((u) => u.text),
      ["100 Three", "123456 Six"],
    );
  });

  test("values far from every column go to 'extra'", () => {
    const r = parsePages(
      [
        page([
          word("3000", 40, 205),
          ...sentence("Fri bil", 76, 205),
          atRight("3.500,00", 200, 205),
        ]),
      ],
      "x.pdf",
    );
    assert.equal(r.specifikation[0]!.extra, 3500);
    assert.equal("beløb" in r.specifikation[0]!, false);
  });

  test("a code row before the header row, with numbers, fails loudly (no anchors)", () => {
    assert.throws(
      () =>
        parsePages([[...PERIOD_LINE(), word("1000", 40, 205), atRight("1,00", 500, 205)]], "x.pdf"),
      /Specifikation/,
    );
  });

  test("lines that are neither rows nor payouts go to _unparsed with their position", () => {
    const r = parsePages([page(line("Samlet timeløn 287,15", 40, 300))], "x.pdf");
    assert.deepEqual(r._unparsed, [{ top: 300, text: "Samlet timeløn 287,15" }]);
  });

  test("an unreadable amount in a row keeps the row and adds a reasoned _unparsed entry", () => {
    const r = parsePages(
      [
        page([
          word("8220", 40, 205),
          ...sentence("AM-bidrag", 76, 205),
          atRight("2.458,00—-", 500, 205),
        ]),
      ],
      "x.pdf",
    );
    assert.equal(r.specifikation.length, 1);
    assert.equal(r.specifikation[0]!.description, "AM-bidrag 2.458,00—-");
    assert.deepEqual(r._unparsed, [
      { top: 205, text: "8220 AM-bidrag 2.458,00—-", reason: "unreadable number: 2.458,00—-" },
    ]);
  });

  test("continuation markers and document-id lines are not table content", () => {
    const r = parsePages(
      [
        page(line("***** FORTSÆTTES *****", 40, 300), [
          word("123456", 40, 800),
          word("78901M", 120, 800),
        ]),
      ],
      "x.pdf",
    );
    assert.deepEqual(r.document_ids, [["123456", "78901M"]]);
    assert.equal("_unparsed" in r, false);
  });

  test("a single numeric token is not a document id", () => {
    const r = parsePages([page([word("123456", 40, 800)])], "x.pdf");
    assert.deepEqual(r.document_ids, []);
    assert.equal(r._unparsed?.length, 1);
  });
});

describe("parsePages: payouts", () => {
  const page = (...rows: Word[][]): Word[] => [...PERIOD_LINE(160), ...header(190), ...rows.flat()];
  const payout = (text: string, amount: string, top: number): Word[] => [
    ...sentence(text, 40, top),
    atRight(amount, 500, top),
  ];

  test("NemKonto line: amount, dispo date as ISO, via", () => {
    const r = parsePages(
      [page(payout("Overført via NemKonto med disp. dato 27-11-2026", "18.455,20", 300))],
      "x.pdf",
    );
    assert.deepEqual(r.payouts, {
      nemkonto: 18455.2,
      payout_via: "NemKonto",
      nemkonto_dispo_date: "2026-11-27",
    });
  });

  test("reg./konto line is a net payout too (account number ignored)", () => {
    const r = parsePages(
      [
        page(
          payout(
            "Overført til reg./konto 1111 0987654321 med disp. dato 30-12-2025",
            "29.876,34",
            300,
          ),
        ),
      ],
      "x.pdf",
    );
    assert.equal(r.payouts.nemkonto, 29876.34);
    assert.equal(r.payouts.payout_via, "reg./konto");
    assert.equal(r.payouts.nemkonto_dispo_date, "2025-12-30");
  });

  test("any Overført line with a disp. date counts as the net payout", () => {
    const r = parsePages(
      [page(payout("Overført til bank med disp. dato 01-02-2026", "100,00", 300))],
      "x.pdf",
    );
    assert.equal(r.payouts.nemkonto, 100);
    assert.equal(r.payouts.nemkonto_dispo_date, "2026-02-01");
  });

  test("pension transfer: provider is the text between 'til' and the amount", () => {
    const r = parsePages([page(payout("Overført til Pension Danmark", "5.201,40", 300))], "x.pdf");
    assert.deepEqual(r.payouts, { ap_pension: 5201.4, pension_provider: "Pension Danmark" });
  });

  test("pension transfer without a provider omits the provider field", () => {
    const r = parsePages([page([word("Overført", 40, 300), atRight("1,00", 500, 300)])], "x.pdf");
    assert.deepEqual(r.payouts, { ap_pension: 1 });
  });

  test("an Overført line without an amount is reported, not guessed", () => {
    const r = parsePages([page(line("Overført til Danica", 40, 300))], "x.pdf");
    assert.deepEqual(r.payouts, {});
    assert.deepEqual(r._unparsed, [{ top: 300, text: "Overført til Danica" }]);
  });

  test("an Overført line whose amount is unreadable says so", () => {
    const r = parsePages([page(payout("Overført til Danica", "4.550,0O", 300))], "x.pdf");
    assert.equal(r._unparsed?.[0]?.reason, "unreadable number: 4.550,0O");
  });

  test("pension line before the net payout does not end the table", () => {
    const r = parsePages(
      [
        page(
          payout("Overført til Danica", "4.550,00", 300),
          [word("1000", 40, 320), atRight("1,00", 500, 320)],
          payout("Overført via NemKonto med disp. dato 27-11-2026", "18.455,20", 340),
        ),
      ],
      "x.pdf",
    );
    assert.deepEqual(
      r.specifikation.map((i) => i.code),
      ["1000"],
    );
    assert.equal(r.payouts.ap_pension, 4550);
    assert.equal(r.payouts.nemkonto, 18455.2);
  });

  test("table rows after the net payout are not parsed as table rows", () => {
    const r = parsePages(
      [
        page(payout("Overført via NemKonto med disp. dato 27-11-2026", "100,00", 300), [
          word("1000", 40, 320),
          atRight("1,00", 500, 320),
        ]),
      ],
      "x.pdf",
    );
    assert.deepEqual(r.specifikation, []);
  });
});

describe("parsePages: year-to-date summary", () => {
  const withSummary = (...rows: Word[][]): Word[] => [
    ...PERIOD_LINE(160),
    ...header(190),
    ...sentence("Overført via NemKonto med disp. dato 27-11-2026", 40, 300),
    atRight("100,00", 500, 300),
    ...rows.flat(),
  ];

  test("collects label/value pairs from every line until a line without numbers", () => {
    const r = parsePages(
      [
        withSummary(
          line("AM-grundlag 1,00 AM-bidrag 2,00", 40, 330),
          line("A-skat 3,00", 40, 345),
          line("Saldoen på lønsedlen er forskudt", 40, 380),
          line("Efter slutning 9,99", 40, 395),
        ),
      ],
      "x.pdf",
    );
    assert.deepEqual(r.year_to_date, { "AM-grundlag": 1, "AM-bidrag": 2, "A-skat": 3 });
  });

  test("a damaged pair is flagged and does not end the summary", () => {
    const r = parsePages(
      [withSummary(line("Fri bil 98.250,0O", 40, 330), line("A-skat 3,00", 40, 345))],
      "x.pdf",
    );
    assert.deepEqual(r.year_to_date, { "A-skat": 3 });
    assert.deepEqual(r._unparsed, [
      { top: 330, text: "Fri bil 98.250,0O", reason: "unreadable number: 98.250,0O" },
    ]);
  });

  test("feeds the holiday block", () => {
    const r = parsePages(
      [
        withSummary(
          line("Indv ferieår DG 4,16 Tidl ferieår DG 14,35", 40, 330),
          line("Feriefridage 3,00", 40, 345),
        ),
      ],
      "x.pdf",
    );
    assert.equal(r.holiday?.total_days, 18.51);
    assert.equal(r.holiday?.holiday_year, "2026/27");
    assert.equal(r.holiday?.feriefri_balance_days, 3);
  });

  test("without a net payout line the summary is never entered", () => {
    const r = parsePages(
      [[...PERIOD_LINE(), ...header(190), ...line("AM-grundlag 1,00", 40, 330)]],
      "x.pdf",
    );
    assert.deepEqual(r.year_to_date, {});
    assert.equal(r._unparsed?.length, 1);
  });
});

describe("parsePages: multiple pages", () => {
  test("a page repeating the letterhead resets the header state", () => {
    const page1 = [
      ...line("Acme ApS", 40, 30),
      ...PERIOD_LINE(),
      ...header(190),
      word("1000", 40, 205),
      atRight("1,00", 500, 205),
    ];
    const page2 = [
      ...line("Acme ApS", 40, 30),
      ...PERIOD_LINE(),
      ...header(190),
      word("2000", 40, 205),
      atRight("2,00", 500, 205),
    ];
    const r = parsePages([page1, page2], "x.pdf");
    assert.deepEqual(
      r.specifikation.map((i) => [i.code, i["beløb"]]),
      [
        ["1000", 1],
        ["2000", 2],
      ],
    );
    assert.deepEqual(r.employer, { name: "Acme ApS", address: [] });
  });

  test("a continuation page without a letterhead keeps the current table state", () => {
    const page1 = [
      ...PERIOD_LINE(),
      ...header(190),
      word("1000", 40, 205),
      atRight("1,00", 500, 205),
    ];
    const page2 = [word("2000", 40, 205), atRight("2,00", 500, 205)]; // no letterhead, no header row
    const r = parsePages([page1, page2], "x.pdf");
    assert.deepEqual(
      r.specifikation.map((i) => [i.code, i["beløb"]]),
      [
        ["1000", 1],
        ["2000", 2],
      ],
    );
  });

  test("document ids from every page are collected", () => {
    const ids = (a: string, b: string): Word[] => [word(a, 40, 800), word(b, 120, 800)];
    const r = parsePages(
      [[...PERIOD_LINE(), ...ids("111111", "22222M")], [...ids("333333", "44444M")]],
      "x.pdf",
    );
    assert.deepEqual(r.document_ids, [
      ["111111", "22222M"],
      ["333333", "44444M"],
    ]);
  });
});

describe("tax (A-skat + AM-bidrag)", () => {
  const page = (...rows: Word[][]): Word[] => [...PERIOD_LINE(160), ...header(190), ...rows.flat()];
  const taxRow = (
    top: number,
    code: string,
    desc: string,
    amount: string,
    extra: Word[] = [],
  ): Word[] => [
    word(code, 40, top),
    ...sentence(desc, 76, top),
    ...extra,
    atRight(amount, 506, top), // trailing minus hangs one glyph past the Beløb column
  ];
  const summaryBox = (...rows: Word[][]): Word[] => [
    ...sentence("Overført via NemKonto med disp. dato 27-11-2026", 40, 300),
    atRight("100,00", 500, 300),
    ...rows.flat(),
  ];

  test("withheld amounts are positive; total is their sum", () => {
    const r = parsePages(
      [
        page(
          taxRow(205, "8220", "AM-bidrag af løn", "2.458,00-"),
          taxRow(217, "8250", "A-skat af løn", "12.058,00-"),
        ),
      ],
      "x.pdf",
    );
    assert.deepEqual(r.tax, {
      a_skat: 12058,
      am_bidrag: 2458,
      total: 14516,
      ytd_a_skat: null,
      ytd_am_bidrag: null,
    });
  });

  test("year-to-date figures come from the summary box labels 'A-skat' and 'AM-bidrag'", () => {
    const r = parsePages(
      [
        page(
          taxRow(205, "8250", "A-skat af løn", "1.000,00-"),
          summaryBox(line("AM-bidrag 17.240,00", 40, 330), line("A-skat 75.420,00", 40, 345)),
        ),
      ],
      "x.pdf",
    );
    assert.equal(r.tax?.ytd_a_skat, 75420);
    assert.equal(r.tax?.ytd_am_bidrag, 17240);
  });

  test("only one of the two present: the other is 0, not missing", () => {
    const r = parsePages([page(taxRow(205, "8250", "A-skat af løn", "500,00-"))], "x.pdf");
    assert.deepEqual([r.tax?.a_skat, r.tax?.am_bidrag, r.tax?.total], [500, 0, 500]);
  });

  test("a correction row reversing an earlier amount reduces the total", () => {
    const r = parsePages(
      [
        page(
          taxRow(205, "8250", "A-skat af løn", "12.058,00-"),
          taxRow(217, "8250", "A-skat af løn T0126", "500,00"),
        ),
      ],
      "x.pdf",
    );
    assert.equal(r.tax?.a_skat, 11558);
  });

  test("no tax rows -> null", () => {
    const r = parsePages([page([word("1000", 40, 205), atRight("1,00", 500, 205)])], "x.pdf");
    assert.equal(r.tax, null);
  });

  // On real slips the feriepenge withholdings sit in the unlabelled amount column, not under Beløb.
  const holidayTaxRow = (top: number, code: string, desc: string, amount: string): Word[] => [
    word(code, 40, top),
    ...sentence(desc, 76, top),
    atRight(amount, 200, top),
  ];

  test("feriepenge A-skat (8356) and AM-bidrag (8325) count as tax withheld", () => {
    const r = parsePages(
      [
        page(
          taxRow(205, "8250", "A-skat af løn", "1.000,00-"),
          taxRow(217, "8220", "AM-bidrag af løn", "300,00-"),
          holidayTaxRow(229, "8356", "A-skat feriepenge", "1.430,00-"),
          holidayTaxRow(241, "8325", "AM-bidrag feriepenge", "343,00-"),
        ),
      ],
      "x.pdf",
    );
    assert.deepEqual([r.tax?.a_skat, r.tax?.am_bidrag, r.tax?.total], [2430, 643, 3073]);
  });

  test("a feriepenge row without an amount adds nothing", () => {
    const r = parsePages(
      [
        page(taxRow(205, "8250", "A-skat af løn", "1.000,00-"), [
          word("8356", 40, 217),
          ...sentence("A-skat feriepenge", 76, 217),
        ]),
      ],
      "x.pdf",
    );
    assert.equal(r.tax?.a_skat, 1000);
  });

  test("ATP and informational (no beløb) rows are not counted", () => {
    const r = parsePages(
      [
        page(
          taxRow(205, "8250", "A-skat af løn", "1.000,00-"),
          taxRow(241, "8100", "ATP A-sats", "99,00-"),
          // informational only: tax base in the Grundlag column, nothing in Beløb
          [
            word("8220", 40, 253),
            ...sentence("AM-bidrag af løn", 76, 253),
            atRight("34.120,48", 300, 253),
          ],
          // an extra-column amount on an ordinary tax code is not a withholding
          holidayTaxRow(265, "8250", "A-skat af løn", "5,00-"),
        ),
      ],
      "x.pdf",
    );
    assert.deepEqual([r.tax?.a_skat, r.tax?.am_bidrag, r.tax?.total], [1000, 0, 1000]);
  });

  test("buildTaxSummary: no float noise when adding cents", () => {
    const tax = buildTaxSummary({
      specifikation: [
        { code: "8250", description: "A-skat", beløb: -0.1 },
        { code: "8250", description: "A-skat", beløb: -0.2 },
        { code: "8220", description: "AM", beløb: -0.1 },
      ],
      year_to_date: {},
    } as unknown as Payslip);
    assert.deepEqual([tax?.a_skat, tax?.am_bidrag, tax?.total], [0.3, 0.1, 0.4]);
  });
});
