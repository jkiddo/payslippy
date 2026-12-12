import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  assignColumns,
  holidayYearFor,
  parseDkNumber,
  parsePages,
  parsePayslip,
  type Word,
} from "../parsePayslip.js";
import {
  makePdf,
  payslipRuns,
  regKontoRuns,
  row,
  rightAlign,
  CHAR_W,
  type TextRun,
} from "./makePdf.js";

// --- unit tests -----------------------------------------------------------------

test("parseDkNumber handles Danish formats", () => {
  assert.equal(parseDkNumber("1.235.439,42"), 1235439.42);
  assert.equal(parseDkNumber("1235.439,42"), 1235439.42); // generator's inconsistent grouping
  assert.equal(parseDkNumber("160,33"), 160.33);
  assert.equal(parseDkNumber("134,83-"), -134.83);
  assert.equal(parseDkNumber("0,45"), 0.45);
  for (const bad of ["1000", "12,3", "abc", "1,234,56", "", "12,34--"]) {
    assert.equal(parseDkNumber(bad), null, bad);
  }
});

test("holidayYearFor rolls over in September", () => {
  assert.equal(holidayYearFor("2026-11-30"), "2026/27");
  assert.equal(holidayYearFor("2026-08-31"), "2025/26");
  assert.equal(holidayYearFor("2026-09-01"), "2026/27");
});

test("assignColumns: nearest anchor within tolerance, else extra; minus is compensated", () => {
  const anchors = { grundlag: 300, enheder: 360, sats: 420, beløb: 500 };
  const w = (text: string, x1: number): Word => ({ text, x0: x1 - 30, x1, top: 0, bottom: 10 });
  assert.deepEqual(assignColumns([w("10,00", 300), w("44,00", 421), w("5,00-", 506)], anchors), {
    grundlag: 10,
    sats: 44,
    beløb: -5,
  });
  assert.deepEqual(assignColumns([w("9,00", 200)], anchors), { extra: 9 });
});

// --- end-to-end: synthetic PDF ----------------------------------------------------

test("parsePayslip: full synthetic payslip", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payslip-"));
  try {
    const file = join(dir, "test.pdf");
    await writeFile(file, makePdf([payslipRuns()]));
    const r = await parsePayslip(file);

    assert.equal(r.source, "test.pdf");
    assert.deepEqual(r.employer, { name: "Acme ApS", address: ["Vejen 1"] });
    assert.deepEqual(r.employee, { name: "Jens Jensen", address: ["Gade 2"] });
    assert.equal(r.document_reference, "Bilag 77");
    assert.deepEqual(r.info, { Medarbejdernr: "1234", "CPR nr": null });
    assert.deepEqual(r.period, {
      start: "2026-11-01",
      end: "2026-11-30",
      raw: "1. november 2026 - 30. november 2026",
    });

    assert.deepEqual(r.specifikation, [
      { code: "1000", description: "Månedsløn", beløb: 50000 },
      { code: "8250", description: "A-skat af løn", grundlag: 40000, sats: 44, beløb: -17600 },
      { code: "8100", description: "ATP A-sats", enheder: 160.33, beløb: -99 },
      { code: "3000", description: "Værdi af fri bil", extra: 3500 },
      { code: "3810", description: "Feriefri", tag: "F0126", enheder: -1 },
    ]);

    assert.deepEqual(r.payouts, {
      ap_pension: 3000,
      pension_provider: "AP pension",
      nemkonto: 25000,
      payout_via: "NemKonto",
      nemkonto_dispo_date: "2026-11-30",
    });
    assert.deepEqual(r.year_to_date, {
      "Pension egen": 33000,
      "Indv ferieår DG": 12.5,
      "Tidl ferieår DG": 3,
      Feriefridage: 2.1,
      "Ferieberet.løn": 1235439.42,
    });
    assert.deepEqual(r.document_ids, [["123456", "78901M"]]);
    assert.equal(r.holiday?.holiday_year, "2026/27");
    assert.equal(r.holiday?.total_days, 15.5);
    assert.equal(r.holiday?.feriefri_balance_days, 2.1);
    assert.equal(r._unparsed, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parsePayslip: table continues on a second page that repeats the letterhead", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payslip-"));
  try {
    const page1: TextRun[] = [
      { x: 40, top: 30, text: "Acme ApS" },
      { x: 40, top: 160, text: "Lønseddel perioden 1. november 2026 - 30. november 2026" },
      { x: 40, top: 190, text: "Specifikation" },
      { x: rightAlign(500, "Beløb"), top: 190, text: "Beløb" },
      ...row(205, "1000", "Månedsløn", { 500: "50.000,00" }),
      { x: 40, top: 780, text: "***** FORTSÆTTES *****" },
    ];
    const page2: TextRun[] = [
      { x: 40, top: 30, text: "Acme ApS" },
      { x: 40, top: 160, text: "Lønseddel perioden 1. november 2026 - 30. november 2026" },
      { x: 40, top: 190, text: "Specifikation" },
      { x: rightAlign(500, "Beløb"), top: 190, text: "Beløb" },
      ...row(205, "6021", "Pension egen obligatorisk", { 500: "1.500,00-" }),
      { x: 40, top: 282, text: "Overført via NemKonto disp. dato 30-11-2026" },
      { x: rightAlign(500, "48.500,00"), top: 282, text: "48.500,00" },
    ];
    const file = join(dir, "two.pdf");
    await writeFile(file, makePdf([page1, page2]));
    const r = await parsePayslip(file);

    assert.deepEqual(
      r.specifikation.map((i) => [i.code, i["beløb"]]),
      [
        ["1000", 50000],
        ["6021", -1500],
      ],
    );
    assert.equal(r.payouts.nemkonto, 48500);
    assert.equal(r.employer.name, "Acme ApS"); // letterhead state restarted, not duplicated
    assert.deepEqual(r.employer.address, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parsePages: junk table lines land in _unparsed; bad month names throw", () => {
  const w = (text: string, x0: number, top: number): Word => ({
    text,
    x0,
    x1: x0 + CHAR_W * text.length,
    top,
    bottom: top + 10,
  });
  const period = (month: string): Word[] =>
    ["Lønseddel", "perioden", "1.", month, "2026", "-", "30.", month, "2026"].map((t, i) =>
      w(t, 40 + i * 60, 100),
    );

  const r = parsePages(
    [[...period("november"), w("Noget", 40, 130), w("underligt", 100, 130)]],
    "x.pdf",
  );
  assert.deepEqual(r._unparsed, [{ top: 130, text: "Noget underligt" }]);

  assert.throws(() => parsePages([period("nov")], "x.pdf"), /Invalid date/);
});

test("parsePayslip: reg./konto payout, 5-digit codes, provider names, unreadable numbers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "payslip-"));
  try {
    const file = join(dir, "regkonto.pdf");
    await writeFile(file, makePdf([regKontoRuns()]));
    const r = await parsePayslip(file);

    assert.deepEqual(
      r.specifikation.map((i) => i.code),
      ["1000", "75200", "8250"],
    );
    assert.equal(r.specifikation[1]!.extra, 512.3);
    assert.deepEqual(r.payouts, {
      ap_pension: 6120.55,
      pension_provider: "Nordea Pension",
      nemkonto: 29876.34,
      payout_via: "reg./konto",
      nemkonto_dispo_date: "2025-12-30",
    });
    // the reg./konto line starts the year-to-date summary
    assert.deepEqual(r.year_to_date, {
      "AM-grundlag": 812330.44,
      "Indv ferieår DG": 9.36,
      "Ferieberet.løn": 301240.18,
    });
    assert.equal(r.holiday?.total_days, 9.36);
    // unreadable amounts are reported rather than silently dropped
    assert.deepEqual(
      r._unparsed?.map((u) => u.reason),
      ["unreadable number: 21.870,00~-", "unreadable number: 98.250,0O"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("holiday block uses null (not omitted keys) for missing values", () => {
  const r = parsePages([[]], "empty.pdf");
  assert.equal(r.holiday, null);
});
