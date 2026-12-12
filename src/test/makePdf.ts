/** Minimal single-font PDF writer for tests: absolutely-positioned Courier text. */

export interface TextRun {
  x: number; // left edge (pt)
  top: number; // distance from top of page to the top of the glyphs (approx.)
  text: string;
}

export const PAGE_W = 595;
export const PAGE_H = 842;
export const FONT_SIZE = 10;
export const CHAR_W = 6; // Courier advance at 10pt

/** x so that `text` ends (right edge) at `right`. */
export const rightAlign = (right: number, text: string): number => right - CHAR_W * text.length;

const pdfEscape = (s: string) => s.replace(/[\\()]/g, (c) => "\\" + c);

export function makePdf(pages: TextRun[][]): Buffer {
  const objs: string[] = [];
  const pageIds = pages.map((_, i) => 5 + i * 2);
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>";
  pages.forEach((runs, i) => {
    const pageId = 5 + i * 2;
    const contentId = pageId + 1;
    const ops = runs
      .map((r) => {
        const baseline = PAGE_H - r.top - FONT_SIZE * 0.85;
        return `BT /F1 ${FONT_SIZE} Tf 1 0 0 1 ${r.x} ${baseline.toFixed(2)} Tm (${pdfEscape(r.text)}) Tj ET`;
      })
      .join("\n");
    objs[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    objs[contentId] =
      `<< /Length ${Buffer.byteLength(ops, "latin1")} >>\nstream\n${ops}\nendstream`;
  });
  objs[4] = "<< >>"; // unused filler so object numbers stay contiguous

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objs.length; id++) {
    offsets[id] = Buffer.byteLength(out, "latin1");
    out += `${id} 0 obj\n${objs[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++)
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** Row helper: description at the left, right-aligned values keyed by column right edge. */
export const row = (
  top: number,
  code: string,
  desc: string,
  cols: Record<number, string> = {},
): TextRun[] => [
  { x: 40, top, text: `${code} ${desc}` },
  ...Object.entries(cols).map(([right, text]) => ({
    x: rightAlign(Number(right), text),
    top,
    text,
  })),
];

export function payslipRuns(): TextRun[] {
  return [
    // employer block (top < 65)
    { x: 40, top: 30, text: "Acme ApS" },
    { x: 40, top: 42, text: "Vejen 1" },
    // right-hand info box
    { x: 320, top: 30, text: "Medarbejdernr : 1234" },
    { x: 320, top: 42, text: "CPR nr : " },
    // employee block + document reference
    { x: 40, top: 100, text: "Jens Jensen" },
    { x: 40, top: 112, text: "Gade 2" },
    { x: 200, top: 124, text: "Bilag 77" },
    // period line
    { x: 40, top: 160, text: "Lønseddel perioden 1. november 2026 - 30. november 2026" },
    // table header (right edges are the column anchors)
    { x: 40, top: 190, text: "Specifikation" },
    ...(["Grundlag", "Enheder", "Sats", "Beløb"] as const).map((h, i) => ({
      x: rightAlign([300, 360, 420, 500][i]!, h),
      top: 190,
      text: h,
    })),
    ...row(205, "1000", "Månedsløn", { 500: "50.000,00" }),
    ...row(217, "8250", "A-skat af løn", { 300: "40.000,00", 420: "44,00", 500: "17.600,00-" }),
    ...row(229, "8100", "ATP A-sats", { 360: "160,33", 500: "99,00-" }),
    ...row(241, "3000", "Værdi af fri bil", { 220: "3.500,00" }), // matches no column -> extra
    ...row(253, "3810", "Feriefri F0126", { 360: "1,00-" }),
    { x: 40, top: 270, text: "Overført til AP pension" },
    { x: rightAlign(500, "3.000,00"), top: 270, text: "3.000,00" },
    { x: 40, top: 282, text: "Overført via NemKonto disp. dato 30-11-2026" },
    { x: rightAlign(500, "25.000,00"), top: 282, text: "25.000,00" },
    // year-to-date summary: "label value" pairs
    { x: 40, top: 310, text: "Pension egen 33.000,00 Indv ferieår DG 12,50 Tidl ferieår DG 3,00" },
    { x: 40, top: 322, text: "Feriefridage 2,10 Ferieberet.løn 1235.439,42" },
    { x: 40, top: 340, text: "Saldoen på lønsedlen er forskudt" }, // no numbers -> ends summary
    // footer document ids
    { x: 40, top: 800, text: "123456 78901M" },
  ];
}

/** Variant with the other Intega wordings: reg./konto payout, 5-digit code, pension provider, OCR-style noise. */
export function regKontoRuns(): TextRun[] {
  return [
    { x: 40, top: 160, text: "Lønseddel for perioden 1. december - 31. december 2025" },
    { x: 40, top: 190, text: "Specifikation" },
    ...(["Grundlag", "Enheder", "Sats", "Beløb"] as const).map((h, i) => ({
      x: rightAlign([300, 360, 420, 500][i]!, h),
      top: 190,
      text: h,
    })),
    ...row(205, "1000", "Månedsløn", { 500: "30.410,17" }),
    ...row(217, "75200", "Saldo ST. Bededag Kompen", { 270: "512,30" }),
    ...row(229, "8250", "A-skat af løn", { 300: "61.900,13", 420: "42,00", 500: "21.870,00~-" }), // OCR noise
    { x: 40, top: 250, text: "Overført til Nordea Pension" },
    { x: rightAlign(420, "6.120,55"), top: 250, text: "6.120,55" },
    { x: 40, top: 282, text: "Overført til reg./konto 1111 0987654321 med disp. dato 30-12-2025" },
    { x: rightAlign(500, "29.876,34"), top: 282, text: "29.876,34" },
    { x: 40, top: 310, text: "AM-grundlag 812.330,44 Indv ferieår DG 9,36" },
    { x: 40, top: 322, text: "Fri bil 98.250,0O" }, // unreadable number in the summary
    { x: 40, top: 334, text: "Ferieberet.løn 301.240,18" }, // must still be read afterwards
  ];
}

// --- demo payslips (fake data, realistic layout) -------------------------------------

export interface DemoPayslip {
  /** File name, e.g. "demo-2026-09.pdf". */
  name: string;
  runs: TextRun[];
}

/** 35000 -> "35.000,00"; negative values are returned without the sign. */
function dk(n: number): string {
  const [whole, frac] = Math.abs(n).toFixed(2).split(".");
  return `${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${frac}`;
}

const MONTHS_DA = [
  "",
  "januar",
  "februar",
  "marts",
  "april",
  "maj",
  "juni",
  "juli",
  "august",
  "september",
  "oktober",
  "november",
  "december",
];

/**
 * Three consecutive made-up payslips ("Demo A/S", "Test Person") in the real template's shape:
 * salary, employer + employee pension, ATP, AM-bidrag, tax, a pension transfer, the NemKonto
 * payout and a year-to-date box with holiday days. Used for the web app's "try it" button and tests.
 */
export function demoPayslips(): DemoPayslip[] {
  const G = 360,
    E = 420,
    S = 480,
    B = 560; // right edges of Grundlag / Enheder / Sats / Beløb
  const EXTRA = 280; // informational amounts sit left of Grundlag
  const specs = [
    { month: 9, days: 30, salary: 35000 },
    { month: 10, days: 31, salary: 35000 },
    { month: 11, days: 30, salary: 39500 },
  ];

  return specs.map(({ month, days, salary }) => {
    const employee = Math.round(salary * 0.02 * 100) / 100;
    const employer = Math.round(salary * 0.11 * 100) / 100;
    const atp = 99;
    const amBase = salary - employee - atp;
    const am = Math.round(amBase * 0.08 * 100) / 100;
    const taxBase = amBase - am;
    const tax = Math.round(taxBase * 0.39);
    const net = Math.round((salary - employee - atp - am - tax) * 100) / 100;
    // Holiday pay saved at 12.5%; A-skat and AM-bidrag are withheld from it (whole kroner, rounded
    // down) and the rest goes to FerieKonto.
    const holidayPay = Math.round(amBase * 0.125 * 100) / 100;
    const holidayAm = Math.floor(holidayPay * 0.08);
    const holidayTax = Math.floor((holidayPay - holidayAm) * 0.39);
    const ferieKonto = Math.round((holidayPay - holidayAm - holidayTax) * 100) / 100;
    const m = MONTHS_DA[month]!;
    const nth = month - 8; // months into the holiday year (starts 1 Sep)

    // negative amounts hang one glyph past the column's right edge (the trailing "-")
    const neg = (right: number, v: number) => `${right + CHAR_W}:${dk(v)}-`;
    const pos = (right: number, v: number) => `${right}:${dk(v)}`;
    const cols = (...cells: string[]): Record<number, string> =>
      Object.fromEntries(cells.map((c) => [Number(c.split(":")[0]), c.split(":")[1]!]));

    const runs: TextRun[] = [
      { x: 40, top: 30, text: "Demo A/S" },
      { x: 40, top: 100, text: "Test Person" },
      { x: 40, top: 160, text: `Lønseddel for perioden 1. ${m} - ${days}. ${m} 2026` },
      { x: 40, top: 190, text: "Specifikation" },
      ...(["Grundlag", "Enheder", "Sats", "Beløb"] as const).map((h, i) => ({
        x: rightAlign([G, E, S, B][i]!, h),
        top: 190,
        text: h,
      })),
      ...row(205, "1000", "Månedsløn", cols(pos(B, salary))),
      ...row(
        217,
        "6026",
        "AM-pension % firma funkt.",
        cols(pos(EXTRA, employer), pos(G, salary), pos(S, 11)),
      ),
      ...row(
        229,
        "6027",
        "AM-pension % egen funkt.",
        cols(pos(G, salary), pos(S, 2), neg(B, employee)),
      ),
      ...row(241, "8100", "ATP A-sats", cols(pos(E, 160.33), neg(B, atp))),
      ...row(253, "8220", "AM-bidrag af løn", cols(pos(G, amBase), pos(S, 8), neg(B, am))),
      ...row(265, "8250", "A-skat af løn", cols(pos(G, taxBase), pos(S, 39), neg(B, tax))),
      ...row(
        277,
        "8299",
        "Feriepenge opsparing",
        cols(pos(EXTRA, holidayPay), pos(G, amBase), pos(S, 12.5)),
      ),
      ...row(
        289,
        "8325",
        "AM-bidrag feriepenge",
        cols(neg(EXTRA, holidayAm), pos(G, holidayPay), pos(S, 8)),
      ),
      ...row(
        301,
        "8356",
        "A-skat feriepenge",
        cols(neg(EXTRA, holidayTax), pos(G, holidayPay - holidayAm), pos(S, 39)),
      ),
      ...row(313, "8390", "Overførsel FerieKonto", cols(pos(E, 2.08), pos(EXTRA, ferieKonto))),
      { x: 40, top: 340, text: "Overført til Danica" },
      { x: rightAlign(S, dk(employee + employer)), top: 340, text: dk(employee + employer) },
      {
        x: 40,
        top: 700,
        text: `Overført via NemKonto med disp. dato 27-${String(month).padStart(2, "0")}-2026`,
      },
      { x: rightAlign(B, dk(net)), top: 700, text: dk(net) },
      { x: 40, top: 730, text: `Pension firma ${dk(employer * month)}` },
      { x: 40, top: 742, text: `Pension egen ${dk(employee * month)}` },
      { x: 300, top: 730, text: `Indv ferieår DG ${dk(2.08 * nth)}` },
      { x: 300, top: 742, text: `Tidl ferieår DG ${dk(14.35)}` },
      { x: 300, top: 754, text: `Feriefridage ${dk(3)}` },
      { x: 40, top: 766, text: `A-skat ${dk((tax + holidayTax) * month)}` },
      { x: 40, top: 778, text: `AM-bidrag ${dk((am + holidayAm) * month)}` },
      { x: 40, top: 790, text: "Saldoen på lønsedlen er forskudt" },
    ];
    return { name: `demo-2026-${String(month).padStart(2, "0")}.pdf`, runs };
  });
}
