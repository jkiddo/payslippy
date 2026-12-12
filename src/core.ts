/**
 * Parser for Danish payslips (lønseddel) from the Intega/Visma template
 * (Quadient Inspire), e.g. "2026-11-24_Lønseddel 01.11.2026-30.11.2026.PDF".
 *
 * The PDF is born-digital (fixed-width font with real text + coordinates), so parsing is purely
 * coordinate-based -- no OCR required. This module is platform-neutral: pdf.js's `getDocument`
 * is injected, so the same code runs in Node (src/parsePayslip.ts) and in the browser (web/).
 *
 * Layout facts this parser relies on (anchors are detected from the document's own header row,
 * not hard-coded pixel values):
 *
 * - The "Specifikation" table columns are right-aligned and anchored by the header words
 *   Grundlag / Enheder / Sats / Beløb. A numeric word is assigned to the column whose header
 *   right edge is closest (tolerance ±12 pt; a trailing minus sign is compensated by ~6 pt,
 *   the width of one character).
 * - Amounts matching no column (company car / phone value, miljøtillæg, employer ATP,
 *   employer pension, optjenings rows) are kept under the key "extra". These do NOT flow
 *   through the monthly net payout -- they are informational / tax-basis figures.
 * - Negative amounts carry a trailing "-" (Danish convention), e.g. "134,83-". Tokens that look
 *   like amounts but do not parse (e.g. OCR noise such as "2.458,00—-") are never dropped
 *   silently: the line is also reported in "_unparsed" with a "reason".
 * - Numbers use Danish formatting: 1.235.439,42 (dot = thousands, comma = decimal). The
 *   generator is inconsistent about grouping (it writes both "1.235.439,42" and
 *   "1235.439,42"); the regex accepts both.
 * - Correction/reposting rows carry a month tag like F0126 / T0126 / T1225 (letter + MMYY)
 *   between the description and the numbers; it is extracted into the item's "tag" field. Such
 *   rows can also truncate the description (a template artifact, kept as-is).
 * - Multi-page payslips are supported: a page that repeats the letterhead (the
 *   "Lønseddel ... perioden" line) restarts the region state, so the table can continue on later
 *   pages ("***** FORTSÆTTES *****" markers are skipped). Footer document ids from every page
 *   are collected under "document_ids".
 * - Line-item codes have 4 digits (a few, e.g. 75200 / 99999, have 5).
 * - The net payout line is either "Overført via NemKonto ... disp. dato ..." or
 *   "Overført til reg./konto <account> med disp. dato ..."; both are reported as
 *   payouts.nemkonto (payouts.payout_via says which). Other "Overført til <provider> <amount>"
 *   lines are pension transfers (payouts.ap_pension, with payouts.pension_provider).
 * - "tax" is a derived block: A-skat (8250, 8356) + AM-bidrag (8220, 8325) withheld this period, taken
 *   from the rows' beløb, plus the year-to-date "A-skat" / "AM-bidrag" figures when present.
 * - The bottom year-to-date summary reads left to right as "label value" pairs; each numeric
 *   token closes a pair whose label is the preceding text.
 *
 * Field meanings follow Intega's guide "Sådan læser du din lønseddel"
 * (https://www.integaone.dk/artikler/saadan-laeser-du-din-loenseddel) and, for feriefridage,
 * Dansk Industri's guide
 * (https://www.danskindustri.dk/vi-radgiver-dig/personale/ferie-og-fridage/feriefridage/); the
 * machine-readable version is FIELD_GUIDE in fieldGuide.ts (`payslippy --guide`).
 * Key points baked into the output:
 *
 * - The holiday year runs 1 September - 31 August. "Indv ferieår DG" and "Tidl ferieår DG" are
 *   the holiday days AVAILABLE from the current and the previous holiday year after the pay
 *   period; the parser sums them into a derived "holiday" block (total_days). Days are written
 *   down when taken; the payslip balance lags the time-registration system.
 * - "Feriefridage" is a separate small pool of paid days off on top of the 5 statutory weeks
 *   (Dansk Industri: normally ~5/year for agreement-covered employees; unspent days are
 *   normally paid out rather than carried over). On these payslips it behaves as a running
 *   balance: +0.42 days/month, written down by the 3810 "Feriefri" rows; reported as
 *   holiday.feriefri_balance_days.
 * - "Ferieberet.løn" covers the current holiday year and resets each September.
 * - All other year-to-date fields accumulate from 1 January.
 */
import type { getDocument } from "pdfjs-dist";
import type { TextItem } from "pdfjs-dist/types/src/display/api.js";

// --- types -------------------------------------------------------------------

/** pdf.js's `getDocument`, injected so this module runs in Node (legacy build) and browsers alike. */
export type GetDocument = typeof getDocument;

export interface Word {
  text: string;
  x0: number;
  x1: number;
  top: number;
  bottom: number;
}

export type Line = Word[];

export interface SpecItem {
  code: string;
  description: string;
  tag?: string;
  grundlag?: number;
  enheder?: number;
  sats?: number;
  beløb?: number;
  extra?: number;
  [column: string]: string | number | undefined;
}

export interface Period {
  start: string;
  end: string;
  raw: string;
}

/** Tax withheld in the pay period (positive numbers), plus year to date when the payslip shows it. */
export interface TaxSummary {
  a_skat: number;
  am_bidrag: number;
  total: number;
  ytd_a_skat: number | null;
  ytd_am_bidrag: number | null;
}

export interface HolidaySummary {
  holiday_year: string | null;
  as_of: string | null;
  current_year_days: number | null;
  carried_over_days: number | null;
  total_days: number;
  feriefri_balance_days: number | null;
  note: string;
  feriefri_note: string;
}

export interface Payslip {
  source: string;
  employer: {
    name?: string;
    address?: string[];
  };
  employee: {
    name?: string;
    address?: string[];
  };
  info: Record<string, string | null>;
  period: Period | null;
  specifikation: SpecItem[];
  payouts: {
    nemkonto?: number;
    nemkonto_dispo_date?: string;
    payout_via?: string;
    ap_pension?: number;
    pension_provider?: string;
  };
  year_to_date: Record<string, number>;
  holiday: HolidaySummary | null;
  tax: TaxSummary | null;
  document_ids: string[][];
  _unparsed?: {
    top: number;
    text: string;
    reason?: string;
  }[];
  document_reference?: string;
}

// --- number / token patterns -------------------------------------------------

// Danish number: 1235.439,42 | 1.235.439,42 | 160,33 | 0,45 | optional trailing minus
const DK_NUMBER = /^(\d+(?:\.\d{3})+|\d+),(\d{2})(-?)$/;
// line-item codes are 4 digits, but a few (75200 Saldo St. Bededag Kompen, 99999 Feriefri
// opsparing) have 5
const CODE = /^\d{4,5}$/;
const DATE_TOKEN = /^(\d{2})-(\d{2})-(\d{4})$/;
const DOC_ID_TOKEN = /^\d{4,}[M0-9]*$/;
// looks like a Danish number (digits, comma, decimals) but is not a valid one, e.g. an OCR
// artefact like "2.458,00—-" -- flagged in "_unparsed" instead of silently becoming text
const NUMBER_LIKE = /^\d[\d.]*,\d+\S*$/;
// correction/reposting tags like F0126 / T0126 / T1225 (letter + MMYY month tag)
const TAG = /^[A-Z]\d{4}$/;

// Taxes withheld: A-skat (income tax) and AM-bidrag (8% labour-market contribution). The
// feriepenge variants (8356 / 8325) are withheld from the holiday-pay accrual (8299) before the
// rest goes to FerieKonto (8390), and the year-to-date A-skat / AM-bidrag boxes include them, so
// they count too. They sit in the unlabelled amount column ("extra"), not under Beløb. ATP is a
// pension-type contribution and is not counted.
const TAX_CODES: Record<string, { key: "a_skat" | "am_bidrag"; holiday: boolean }> = {
  "8250": { key: "a_skat", holiday: false },
  "8220": { key: "am_bidrag", holiday: false },
  "8356": { key: "a_skat", holiday: true },
  "8325": { key: "am_bidrag", holiday: true },
};

const PERIOD =
  /perioden\s+(\d{1,2})\.\s*([a-zA-Zæøå]+)(?:\s+(\d{4}))?\s*-\s*(\d{1,2})\.\s*([a-zA-Zæøå]+)(?:\s+(\d{4}))?/;

const MONTHS: Record<string, number> = {
  januar: 1,
  februar: 2,
  marts: 3,
  april: 4,
  maj: 5,
  juni: 6,
  juli: 7,
  august: 8,
  september: 9,
  oktober: 10,
  november: 11,
  december: 12,
};

// --- layout constants (points) -----------------------------------------------

const LINE_GAP = 3.0; // words further apart than this start a new line
const COLUMN_TOLERANCE = 12.0; // max distance between a value's right edge and a column anchor
const MINUS_WIDTH = 6.0; // visual width of the trailing "-" character
const INFO_X = 300.0; // right-hand info box starts here
const EMPLOYEE_X = 150.0; // left column: employee block below this x, reference beyond
const EMPLOYER_MAX_TOP = 65.0; // employer address block is above this y

const HEADER_COLUMNS = ["Grundlag", "Enheder", "Sats", "Beløb"];

// pdfplumber's extract_words() defaults
const X_TOLERANCE = 3;
const Y_TOLERANCE = 3;

// --- helpers -----------------------------------------------------------------

/** '1.235.439,42' -> 1235439.42, '134,83-' -> -134.83, anything else -> null. */
export function parseDkNumber(text: string): number | null {
  const m = DK_NUMBER.exec(text);
  if (!m) return null;
  const value = parseFloat(`${m[1]!.replaceAll(".", "")}.${m[2]}`);
  return m[3] ? -value : value;
}

/** Tokens that look like amounts (1.234,56...) but do not parse as one. */
export function unreadableNumbers(words: Word[]): string[] {
  return words
    .filter((w) => parseDkNumber(w.text) === null && NUMBER_LIKE.test(w.text))
    .map((w) => w.text);
}

/** An entry for `_unparsed`; `bad` lists amount-like tokens that did not parse. */
function unparsedEntry(top: number, text: string, bad: string[] = []) {
  const entry: { top: number; text: string; reason?: string } = { top: round1(top), text };
  if (bad.length) entry.reason = "unreadable number: " + bad.join(", ");
  return entry;
}

const lineText = (words: Word[]) => words.map((w) => w.text).join(" ");

/** Group words into visual lines (sorted by y, then x). */
export function groupLines(words: Word[]): Line[] {
  const lines: Line[] = [];
  let current: Word[] = [];
  let currentTop = 0;
  const sorted = words.toSorted((a, b) => a.top - b.top || a.x0 - b.x0);
  for (const w of sorted) {
    if (current.length && w.top - currentTop > LINE_GAP) {
      lines.push(current);
      current = [];
    }
    if (!current.length) currentTop = w.top;
    current.push(w);
  }
  if (current.length) lines.push(current);
  return lines;
}

/** Assign numeric words to table columns by right-edge proximity. */
export function assignColumns(
  words: Word[],
  anchors: Record<string, number>,
): Record<string, number> {
  const values: Record<string, number> = {};
  const keys = Object.keys(anchors);
  for (const w of words) {
    const num = parseDkNumber(w.text);
    if (num === null) continue;
    if (!keys.length)
      throw new Error("No table column anchors found (missing 'Specifikation' header row)");
    const edge = w.text.endsWith("-") ? w.x1 - MINUS_WIDTH : w.x1;
    let column = keys[0]!;
    for (const k of keys) {
      if (Math.abs(anchors[k]! - edge) < Math.abs(anchors[column]! - edge)) column = k;
    }
    values[Math.abs(anchors[column]! - edge) <= COLUMN_TOLERANCE ? column : "extra"] = num;
  }
  return values;
}

/** Read a summary line as 'label value' pairs, left to right. */
export function parsePairs(line: Line): [string, number][] {
  const pairs: [string, number][] = [];
  let labels: string[] = [];
  for (const w of line) {
    const num = parseDkNumber(w.text);
    if (num === null) {
      labels.push(w.text);
    } else {
      pairs.push([labels.join(" "), num]);
      labels = [];
    }
  }
  return pairs;
}

/** Parse a 'Label : value' line from the right-hand info box. */
export function parseInfoLine(line: Line): [string, string | null] | null {
  const text = lineText(line);
  const i = text.indexOf(":");
  if (i < 0) return null;
  return [text.slice(0, i).trim(), text.slice(i + 1).trim() || null];
}

function isoDate(year: number, month: number | undefined, day: number): string {
  const d = new Date(Date.UTC(year, (month ?? NaN) - 1, day));
  if (
    !month ||
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    throw new Error(`Invalid date: ${year}-${month}-${day}`);
  }
  return d.toISOString().slice(0, 10);
}

export function parsePeriod(line: Line): Period | null {
  const text = lineText(line);
  const m = PERIOD.exec(text);
  if (!m) return null;
  const [, d1, m1, y1, d2, m2, y2] = m;
  const endYear = Number(y2 ?? y1);
  const startYear = Number(y1 ?? y2);
  const start = isoDate(startYear, MONTHS[m1!.toLowerCase()], Number(d1));
  const end = isoDate(endYear, MONTHS[m2!.toLowerCase()], Number(d2));
  const raw = text.slice(text.indexOf("perioden") + "perioden".length).trim();
  return { start, end, raw };
}

/** Holiday year runs 1 Sep - 31 Aug.  '2026-11-30' -> '2026/27'. */
export function holidayYearFor(periodEnd: string): string {
  const year = Number(periodEnd.slice(0, 4));
  const month = Number(periodEnd.slice(5, 7));
  const start = month >= 9 ? year : year - 1;
  return `${start}/${String(start + 1).slice(2)}`;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Tax withheld in this pay period (positive numbers), plus year to date.
 * Sums the A-skat (8250, 8356 on feriepenge) and AM-bidrag (8220, 8325 on feriepenge) rows, so a
 * correction row that reverses an earlier amount reduces the total. null when the payslip has no such rows.
 */
export function buildTaxSummary(result: Payslip): TaxSummary | null {
  const withheld: Record<"a_skat" | "am_bidrag", number | null> = { a_skat: null, am_bidrag: null };
  for (const item of result.specifikation) {
    const code = TAX_CODES[item.code];
    if (code === undefined) continue;
    const amount = item["beløb"] ?? (code.holiday ? item.extra : undefined);
    if (typeof amount !== "number") continue;
    withheld[code.key] = round2((withheld[code.key] ?? 0) - amount);
  }
  if (withheld.a_skat === null && withheld.am_bidrag === null) return null;
  const aSkat = withheld.a_skat ?? 0;
  const amBidrag = withheld.am_bidrag ?? 0;
  const ytd = result.year_to_date ?? {};
  return {
    a_skat: aSkat,
    am_bidrag: amBidrag,
    total: round2(aSkat + amBidrag),
    ytd_a_skat: ytd["A-skat"] ?? null,
    ytd_am_bidrag: ytd["AM-bidrag"] ?? null,
  };
}

export function buildHolidaySummary(result: Payslip): HolidaySummary | null {
  const ytd = result.year_to_date ?? {};
  const indv = ytd["Indv ferieår DG"];
  const tidl = ytd["Tidl ferieår DG"];
  const feriefri = ytd["Feriefridage"];
  if (indv === undefined && tidl === undefined && feriefri === undefined) return null;
  const end = result.period?.end;
  return {
    holiday_year: end ? holidayYearFor(end) : null,
    as_of: end ?? null,
    current_year_days: indv ?? null,
    carried_over_days: tidl ?? null,
    total_days: round2((indv ?? 0) + (tidl ?? 0)),
    feriefri_balance_days: feriefri ?? null,
    note:
      "Days available after this pay period. The payslip balance lags the " +
      "time-registration system (Intega guide), so the real balance can differ; " +
      "carried-over days typically have a statutory usage deadline.",
    feriefri_note:
      "Separate pool of paid days off on top of the 5 statutory weeks " +
      "(normally ~5/year; unspent days are normally paid out rather than " +
      "carried over -- Dansk Industri). Not included in total_days: accrues " +
      "~0.42 days/month, written down by 'Feriefri' rows, can go negative.",
  };
}

/**
 * Split pdf.js text runs into per-character boxes (evenly distributing each
 * run's width -- exact for the fixed-width font these payslips use), then
 * rebuild words the way pdfplumber does: cluster by `top` within y_tolerance,
 * split on whitespace or horizontal gaps > x_tolerance.
 */
export function wordsFromTextItems(
  items: readonly TextItem[],
  styles: Record<string, { ascent?: number; descent?: number }>,
  pageTop: number,
): Word[] {
  const chars: { text: string; x0: number; x1: number; top: number; bottom: number }[] = [];
  for (const it of items) {
    if (!it.str) continue;
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = it.transform;
    const size = Math.hypot(c, d) || Math.hypot(a, b) || it.height;
    const descent = styles[it.fontName]?.descent ?? -0.2;
    // pdfminer bbox: y0 = baseline + descent*size, height = size
    const bottomY = f + descent * size;
    const top = pageTop - (bottomY + size);
    const n = it.str.length;
    const advance = it.width / n;
    for (let i = 0; i < n; i++) {
      chars.push({
        text: it.str[i]!,
        x0: e + i * advance,
        x1: e + (i + 1) * advance,
        top,
        bottom: top + size,
      });
    }
  }
  // cluster chars into lines by top (pdfplumber cluster_objects)
  chars.sort((p, q) => p.top - q.top);
  const clusters: (typeof chars)[] = [];
  let last = -Infinity;
  for (const ch of chars) {
    if (clusters.length && ch.top <= last + Y_TOLERANCE) clusters[clusters.length - 1]!.push(ch);
    else clusters.push([ch]);
    last = ch.top;
  }
  const words: Word[] = [];
  for (const cluster of clusters) {
    cluster.sort((p, q) => p.x0 - q.x0);
    let cur: typeof cluster = [];
    const flush = () => {
      if (!cur.length) return;
      words.push({
        text: cur.map((ch) => ch.text).join(""),
        x0: Math.min(...cur.map((ch) => ch.x0)),
        x1: Math.max(...cur.map((ch) => ch.x1)),
        top: Math.min(...cur.map((ch) => ch.top)),
        bottom: Math.max(...cur.map((ch) => ch.bottom)),
      });
      cur = [];
    };
    for (const ch of cluster) {
      if (/\s/.test(ch.text)) {
        flush();
        continue;
      }
      const prev = cur[cur.length - 1];
      if (prev && ch.x0 > prev.x1 + X_TOLERANCE) flush();
      cur.push(ch);
    }
    flush();
  }
  return words;
}

async function extractPages(data: Uint8Array, load: GetDocument): Promise<Word[][]> {
  const task = load({ data, useSystemFonts: true, verbosity: 0 });
  const doc = await task.promise;
  try {
    const pages: Word[][] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items = content.items.filter((i): i is TextItem => "str" in i);
      const pageTop = page.view[3];
      if (pageTop === undefined) throw new Error(`Page ${p} has no size (invalid PDF page box)`);
      pages.push(wordsFromTextItems(items, content.styles, pageTop));
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

// --- main parser -----------------------------------------------------------------

/** Parse already-extracted pages of words (exported for testing without a PDF). */
export function parsePages(pages: Word[][], source: string): Payslip {
  const result: Payslip = {
    source,
    employer: {},
    employee: {},
    info: {},
    period: null,
    specifikation: [],
    payouts: {},
    year_to_date: {},
    holiday: null,
    tax: null,
    document_ids: [],
    _unparsed: [],
  };

  let mode = "header";
  let anchors: Record<string, number> = {};
  let employerLines: string[] = [];
  let employeeLines: string[] = [];
  let reference: string[] = [];

  for (const pageWords of pages) {
    const pageLines = groupLines(pageWords);
    const pageTexts = pageLines.map(lineText);
    // A page that repeats the letterhead (period line) restarts the region
    // state, so multi-page payslips (***** FORTSÆTTES *****) parse correctly.
    if (pageTexts.some((t) => t.includes("Lønseddel") && t.includes("perioden"))) {
      mode = "header";
      employerLines = [];
      employeeLines = [];
      reference = [];
    }
    pageLines.forEach((line, idx) => {
      const text = pageTexts[idx]!;
      const top = line[0]!.top;
      if (text.startsWith("*****")) return; // page continuation marker
      if (line.length >= 2 && line.every((w) => DOC_ID_TOKEN.test(w.text))) {
        result.document_ids.push(line.map((w) => w.text));
        return;
      }
      const left = line.filter((w) => w.x0 < INFO_X);
      const right = line.filter((w) => w.x0 >= INFO_X);

      // --- header region (above the period line) ---
      if (mode === "header") {
        if (text.includes("Lønseddel") && text.includes("perioden")) {
          result.period = parsePeriod(line);
          mode = "spec";
          return;
        }
        const pair = right.length ? parseInfoLine(right) : null;
        if (pair) {
          const [key, value] = pair;
          if (!Object.hasOwn(result.info, key)) result.info[key] = value;
        }
        if (left.length) {
          const leftText = lineText(left);
          if (top < EMPLOYER_MAX_TOP) employerLines.push(leftText);
          else if (left[0]!.x0 < EMPLOYEE_X) employeeLines.push(leftText);
          else reference.push(leftText);
        }
        return;
      }

      // --- specifikation table ---
      if (mode === "spec") {
        if (text.includes("Specifikation") && text.includes("Beløb")) {
          anchors = {};
          for (const w of line) {
            if (HEADER_COLUMNS.includes(w.text)) anchors[w.text.toLowerCase()] = w.x1;
          }
          return;
        }
        const first = line[0]!.text;
        if (CODE.test(first)) {
          // description = non-numeric words; F/T month tags (F0126) are
          // extracted separately; numbers go to columns
          const desc: string[] = [];
          let tag: string | undefined;
          for (const w of line.slice(1)) {
            if (parseDkNumber(w.text) !== null) continue;
            if (TAG.test(w.text) && tag === undefined) tag = w.text;
            else desc.push(w.text);
          }
          const item: SpecItem = { code: first, description: desc.join(" ") };
          if (tag) item.tag = tag;
          Object.assign(item, assignColumns(line.slice(1), anchors));
          result.specifikation.push(item);
          const bad = unreadableNumbers(line.slice(1));
          if (bad.length) result._unparsed!.push(unparsedEntry(top, text, bad));
        } else if (first === "Overført") {
          const amount = line.map((w) => parseDkNumber(w.text)).find((n) => n !== null) ?? null;
          const dispo = line.find((w) => DATE_TOKEN.test(w.text))?.text;
          if (amount === null) {
            result._unparsed!.push(unparsedEntry(top, text, unreadableNumbers(line)));
          } else if (text.includes("NemKonto") || text.includes("reg./konto") || dispo) {
            // Net payout line: "Overført via NemKonto med disp. dato ..." or
            // "Overført til reg./konto <account> med disp. dato ...".
            // It closes the table and starts the year-to-date summary.
            result.payouts.nemkonto = amount;
            result.payouts.payout_via = text.includes("NemKonto") ? "NemKonto" : "reg./konto";
            if (dispo) {
              const [, dd, mm, yyyy] = DATE_TOKEN.exec(dispo)!;
              result.payouts.nemkonto_dispo_date = `${yyyy}-${mm}-${dd}`;
            }
            mode = "ytd";
          } else {
            // Pension transfer: "Overført til <provider> <amount>" (AP pension, Danica,
            // Pension Danmark, PFA, Nordea, ...).
            let provider: string[] = [];
            for (const w of line.slice(1)) {
              if (parseDkNumber(w.text) !== null) break;
              provider.push(w.text);
            }
            if (provider[0] === "til") provider = provider.slice(1);
            result.payouts.ap_pension = amount;
            if (provider.length) result.payouts.pension_provider = provider.join(" ");
          }
        } else {
          result._unparsed!.push(unparsedEntry(top, text, unreadableNumbers(line)));
        }
        return;
      }

      // --- year-to-date summary ---
      if (mode === "ytd") {
        const pairs = parsePairs(line);
        const bad = unreadableNumbers(line);
        if (!pairs.length && !bad.length) {
          mode = "done"; // first line without numbers ends the summary
          return;
        }
        for (const [label, value] of pairs) result.year_to_date[label] = value;
        // flag it, and keep reading: it is a damaged pair, not the end of the summary
        if (bad.length) result._unparsed!.push(unparsedEntry(top, text, bad));
      }
    });
  }

  if (employerLines.length)
    result.employer = { name: employerLines[0], address: employerLines.slice(1) };
  if (employeeLines.length)
    result.employee = { name: employeeLines[0], address: employeeLines.slice(1) };
  if (reference.length) result.document_reference = reference.join(" ");
  result.holiday = buildHolidaySummary(result);
  result.tax = buildTaxSummary(result);
  if (!result._unparsed!.length) delete result._unparsed;
  return result;
}

/** Parse a payslip PDF held in memory. `load` is pdf.js's getDocument (Node: legacy build). */
export async function parsePayslipData(
  data: Uint8Array,
  source: string,
  load: GetDocument,
): Promise<Payslip> {
  return parsePages(await extractPages(data, load), source);
}

export { FIELD_GUIDE } from "./fieldGuide.js";
