import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Payslip, SpecItem } from "../core.js";
import { buildOverview, slipTotal, summarize, type PayslipSummary } from "../summary.js";

const slip = (over: Partial<Payslip> = {}): Payslip => ({
  source: "a.pdf",
  employer: {},
  employee: {},
  info: {},
  period: { start: "2026-11-01", end: "2026-11-30", raw: "" },
  specifikation: [],
  payouts: { nemkonto: 18455.2, payout_via: "NemKonto", nemkonto_dispo_date: "2026-11-27" },
  year_to_date: {},
  holiday: null,
  tax: null,
  document_ids: [],
  ...over,
});

const row = (code: string, description: string, cols: Partial<SpecItem>): SpecItem => ({
  code,
  description,
  ...cols,
});

describe("summarize: bank", () => {
  test("reports the net payout, how and when", () => {
    assert.deepEqual(summarize(slip()).bank, {
      amount: 18455.2,
      via: "NemKonto",
      date: "2026-11-27",
    });
  });

  test("no payout line -> bank is null with a warning", () => {
    const s = summarize(slip({ payouts: {} }));
    assert.equal(s.bank, null);
    assert.match(s.warnings.join(), /No net payout/);
  });

  test("month comes from the period end (a period spanning two months counts in the later one)", () => {
    assert.equal(
      summarize(slip({ period: { start: "2026-10-15", end: "2026-11-14", raw: "" } })).month,
      "2026-11",
    );
    assert.equal(summarize(slip({ period: null })).month, null);
  });
});

describe("summarize: pension", () => {
  const pensionRows = [
    row("6026", "AM-pension % firma funkt.", { grundlag: 35000, sats: 11, extra: 3850 }),
    row("6027", "AM-pension % egen funkt.", { grundlag: 35000, sats: 2, beløb: -700 }),
  ];

  test("employee = negative pension rows, employer = unsigned extra on pension rows", () => {
    const s = summarize(
      slip({
        specifikation: pensionRows,
        payouts: { nemkonto: 1, ap_pension: 4550, pension_provider: "Danica" },
      }),
    );
    assert.equal(s.pension.employee, 700);
    assert.equal(s.pension.employer, 3850);
    assert.equal(s.pension.total, 4550);
    assert.equal(s.pension.transferred, 4550);
    assert.equal(s.pension.provider, "Danica");
    assert.deepEqual(
      s.pension.rows.map((r) => r.kind),
      ["employer", "employee"],
    );
    assert.deepEqual(s.warnings, []);
  });

  test("a voluntary + mandatory employee pension are both counted", () => {
    const s = summarize(
      slip({
        specifikation: [
          row("6020", "Pension, virksomhed %", { extra: 3510.4 }),
          row("6021", "Pension egen % i tabel", { beløb: -655.2 }),
          row("6201", "Pension egen %", { beløb: -354.44 }),
        ],
      }),
    );
    assert.equal(s.pension.employee, 1009.64);
    assert.equal(s.pension.employer, 3510.4);
    assert.equal(s.pension.total, 4520.04);
  });

  test("ignores rows that only look pension-like (wrong code, or no amount)", () => {
    const s = summarize(
      slip({
        specifikation: [
          row("8220", "AM-pension noget", { beløb: -5 }), // code is not 6xxx
          row("6000", "Pension info", {}), // no amount at all
          row("1000", "Månedsløn", { beløb: 50000 }),
        ],
      }),
    );
    assert.equal(s.pension.rows.length, 0);
    assert.equal(s.pension.total, 0);
  });

  test("a correction pair (reverse old, repost new) nets out instead of double counting", () => {
    // T-row reverses the old deduction (+700), F-row reposts the new one (-740): net 40
    const s = summarize(
      slip({
        specifikation: [
          row("6027", "AM-pension % egen funkt. T1026", { beløb: 700 }),
          row("6027", "AM-pension % egen funkt. F1026", { beløb: -740 }),
          row("6026", "AM-pension % firma funkt. T1026", { extra: -3850 }),
          row("6026", "AM-pension % firma funkt. F1026", { extra: 4070 }),
        ],
        payouts: { nemkonto: 1, ap_pension: 260 },
      }),
    );
    assert.equal(s.pension.employee, 40);
    assert.equal(s.pension.employer, 220);
    assert.equal(s.pension.total, 260);
    assert.deepEqual(s.warnings, []); // reconciles with the transfer line
  });

  test("a net-negative month (refund) stays negative rather than being dropped", () => {
    const s = summarize(
      slip({
        specifikation: [row("6027", "AM-pension egen T1026", { beløb: 700 })],
        payouts: { nemkonto: 1, ap_pension: -700 },
      }),
    );
    assert.equal(s.pension.employee, -700);
    assert.equal(s.pension.total, -700);
    assert.deepEqual(s.warnings, []);
  });

  test("warns when the rows do not add up to the transfer", () => {
    const s = summarize(
      slip({
        specifikation: [row("6026", "AM-pension firma", { extra: 4412.1 })],
        payouts: { nemkonto: 1, ap_pension: 5201.4 },
      }),
    );
    assert.match(s.warnings.join(), /4412\.10.*5201\.40/);
  });

  test("a one-cent rounding difference is tolerated", () => {
    const s = summarize(
      slip({
        specifikation: [row("6026", "Pension firma", { extra: 100.0 })],
        payouts: { nemkonto: 1, ap_pension: 100.01 },
      }),
    );
    assert.deepEqual(s.warnings, []);
  });

  test("no float noise when adding cents", () => {
    const s = summarize(
      slip({
        specifikation: [
          row("6021", "Pension egen", { beløb: -0.1 }),
          row("6201", "Pension egen", { beløb: -0.2 }),
        ],
      }),
    );
    assert.equal(s.pension.employee, 0.3);
  });

  test("year-to-date pension totals are read from the summary box", () => {
    const s = summarize(
      slip({ year_to_date: { "AM-pens. firma": 24987.2, "AM-pens. egen": 4521.6 } }),
    );
    assert.equal(s.pension.ytdEmployer, 24987.2);
    assert.equal(s.pension.ytdEmployee, 4521.6);
    const t = summarize(slip({ year_to_date: { "Pension firma": 1, "Pension egen": 2 } }));
    assert.equal(t.pension.ytdEmployer, 1);
    assert.equal(t.pension.ytdEmployee, 2);
    assert.equal(summarize(slip()).pension.ytdEmployer, null);
  });
});

describe("summarize: holiday and warnings", () => {
  test("holiday block is mapped, or null when the payslip has none", () => {
    assert.equal(summarize(slip()).holiday, null);
    const s = summarize(
      slip({
        holiday: {
          holiday_year: "2026/27",
          as_of: "2026-11-30",
          current_year_days: 4.16,
          carried_over_days: 14.35,
          total_days: 18.51,
          feriefri_balance_days: 3,
          note: "",
          feriefri_note: "",
        },
      }),
    );
    assert.deepEqual(s.holiday, {
      holidayYear: "2026/27",
      currentYearDays: 4.16,
      carriedOverDays: 14.35,
      totalDays: 18.51,
      feriefriDays: 3,
    });
  });

  test("unreadable lines are counted, singular and plural", () => {
    const one = summarize(slip({ _unparsed: [{ top: 1, text: "x" }] }));
    assert.match(one.warnings.join(), /1 line could not be read and was skipped/);
    const two = summarize(
      slip({
        _unparsed: [
          { top: 1, text: "x" },
          { top: 2, text: "y" },
        ],
      }),
    );
    assert.match(two.warnings.join(), /2 lines could not be read and were skipped/);
  });

  test("missing period is flagged", () => {
    assert.match(summarize(slip({ period: null })).warnings.join(), /pay period/);
  });
});

describe("summarize: tax", () => {
  test("maps the parser's tax block", () => {
    const s = summarize(
      slip({
        tax: {
          a_skat: 12058,
          am_bidrag: 2458,
          total: 14516,
          ytd_a_skat: 75420,
          ytd_am_bidrag: 17240,
        },
      }),
    );
    assert.deepEqual(s.tax, {
      aSkat: 12058,
      amBidrag: 2458,
      total: 14516,
      ytdASkat: 75420,
      ytdAmBidrag: 17240,
    });
  });

  test("no tax rows -> null", () => {
    assert.equal(summarize(slip()).tax, null);
  });
});

describe("summarize: holiday pay to FerieKonto", () => {
  test("reads the amount transferred (row 8390, unlabelled column)", () => {
    const s = summarize(
      slip({
        specifikation: [
          row("8299", "Feriepenge opsparing", { grundlag: 33218.9, sats: 12.5, extra: 4210.35 }),
          row("8390", "Overførsel FerieKonto", { enheder: 2.08, extra: 2415.6 }),
        ],
      }),
    );
    assert.equal(s.holidayPay, 2415.6);
  });

  test("no 8390 row -> null; a row without an amount adds nothing", () => {
    assert.equal(summarize(slip()).holidayPay, null);
    const s = summarize(slip({ specifikation: [row("8390", "Overførsel FerieKonto", {})] }));
    assert.equal(s.holidayPay, null);
  });

  test("a correction row reduces it, without float noise", () => {
    const s = summarize(
      slip({
        specifikation: [
          row("8390", "Overførsel FerieKonto", { extra: 0.1 }),
          row("8390", "Overførsel FerieKonto T0126", { extra: 0.2 }),
          row("8390", "Overførsel FerieKonto T0126", { extra: -0.05 }),
        ],
      }),
    );
    assert.equal(s.holidayPay, 0.25);
  });
});

describe("slipTotal", () => {
  test("includes holiday pay saved to FerieKonto", () => {
    const s = summarize(
      slip({
        payouts: { nemkonto: 22118.75 },
        specifikation: [row("8390", "Overførsel FerieKonto", { extra: 2415.6 })],
      }),
    );
    assert.equal(slipTotal(s), 24534.35);
  });

  test("bank + tax + your pension + employer pension", () => {
    const s = summarize(
      slip({
        payouts: { nemkonto: 21668.12 },
        tax: {
          a_skat: 13854,
          am_bidrag: 3088.88,
          total: 16942.88,
          ytd_a_skat: null,
          ytd_am_bidrag: null,
        },
        specifikation: [
          row("6026", "AM-pension % firma funkt.", { extra: 4345 }),
          row("6027", "AM-pension % egen funkt.", { beløb: -790 }),
        ],
      }),
    );
    assert.equal(slipTotal(s), 43746);
  });

  test("missing parts count as zero; reversals reduce it; no float noise", () => {
    assert.equal(slipTotal(summarize(slip({ payouts: {} }))), 0);
    const s = summarize(
      slip({
        payouts: { nemkonto: 0.1 },
        specifikation: [
          row("6027", "Pension egen", { beløb: -0.2 }),
          row("6026", "Pension firma", { extra: -0.05 }),
        ],
      }),
    );
    assert.equal(slipTotal(s), 0.25);
  });
});

describe("buildOverview", () => {
  const mk = (
    month: string,
    bank: number,
    e: number,
    r: number,
    source = `${month}.pdf`,
  ): PayslipSummary => {
    const s = summarize(
      slip({
        source,
        period: { start: `${month}-01`, end: `${month}-28`, raw: "" },
        payouts: { nemkonto: bank },
      }),
    );
    s.pension.employee = e;
    s.pension.employer = r;
    s.pension.total = e + r;
    return s;
  };

  test("sorts oldest first and sums without float noise", () => {
    const o = buildOverview([
      mk("2026-11", 0.2, 0.2, 0.1),
      mk("2026-09", 0.1, 0.1, 0.2),
      mk("2026-10", 0.3, 0.3, 0.3),
    ]);
    assert.deepEqual(
      o.slips.map((s) => s.month),
      ["2026-09", "2026-10", "2026-11"],
    );
    assert.equal(o.totals.bank, 0.6);
    assert.equal(o.totals.pensionEmployee, 0.6);
    assert.equal(o.totals.pensionEmployer, 0.6);
    assert.equal(o.totals.pensionTotal, 1.2);
  });

  test("tax totals add up per type and overall, ignoring payslips without tax rows", () => {
    const withTax = (month: string, a: number, am: number) => {
      const s = mk(month, 1, 0, 0);
      s.tax = { aSkat: a, amBidrag: am, total: a + am, ytdASkat: null, ytdAmBidrag: null };
      return s;
    };
    const o = buildOverview([
      withTax("2026-09", 0.1, 0.2),
      mk("2026-10", 1, 0, 0),
      withTax("2026-11", 0.2, 0.1),
    ]);
    assert.equal(o.totals.aSkat, 0.3);
    assert.equal(o.totals.amBidrag, 0.3);
    assert.equal(o.totals.tax, 0.6);
  });

  test("holiday pay totals add up and count towards totals.all", () => {
    const withHoliday = (month: string, amount: number | null) => {
      const s = mk(month, 1, 0, 0);
      s.holidayPay = amount;
      return s;
    };
    const o = buildOverview([
      withHoliday("2026-09", 0.1),
      withHoliday("2026-10", null),
      withHoliday("2026-11", 0.2),
    ]);
    assert.equal(o.totals.holidayPay, 0.3);
    assert.equal(o.totals.all, 3.3);
  });

  test("totals.all is the sum of every payslip's total", () => {
    const o = buildOverview([mk("2026-09", 0.1, 0.1, 0.2), mk("2026-10", 0.3, 0.3, 0.3)]);
    assert.equal(o.totals.all, 1.3);
    assert.equal(
      o.totals.all,
      o.slips.map(slipTotal).reduce((a, b) => Math.round((a + b) * 100) / 100, 0),
    );
  });

  test("the same pay period uploaded twice counts once (later wins)", () => {
    const o = buildOverview([
      mk("2026-11", 100, 1, 1, "first.pdf"),
      mk("2026-11", 200, 2, 2, "second.pdf"),
    ]);
    assert.equal(o.slips.length, 1);
    assert.equal(o.slips[0]!.source, "second.pdf");
    assert.equal(o.totals.bank, 200);
  });

  test("slips with no period are kept per file", () => {
    const a = summarize(slip({ source: "a.pdf", period: null }));
    const b = summarize(slip({ source: "b.pdf", period: null }));
    assert.equal(buildOverview([a, b]).slips.length, 2);
  });

  test("latest holiday comes from the newest payslip that has one", () => {
    const withHoliday = (month: string, days: number) => {
      const s = mk(month, 1, 0, 0);
      s.holiday = {
        holidayYear: "2026/27",
        currentYearDays: days,
        carriedOverDays: null,
        totalDays: days,
        feriefriDays: null,
      };
      return s;
    };
    const o = buildOverview([
      withHoliday("2026-09", 2.08),
      mk("2026-12", 1, 0, 0),
      withHoliday("2026-11", 4.16),
    ]);
    assert.equal(o.latestHoliday?.totalDays, 4.16);
    assert.equal(o.latestHoliday?.asOf, "2026-11-28");
    assert.equal(buildOverview([mk("2026-09", 1, 0, 0)]).latestHoliday, null);
  });

  test("empty input", () => {
    const o = buildOverview([]);
    assert.deepEqual(o.slips, []);
    assert.equal(o.totals.bank, 0);
    assert.equal(o.latestHoliday, null);
  });
});
