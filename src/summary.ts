/**
 * Derived, human-oriented figures from a parsed payslip: what reached the bank account,
 * what went into the pension, how much tax was withheld, and what holiday is left. Pure functions, no I/O, so the
 * same code runs in Node (tests, CLI) and in the browser app.
 *
 * How pension rows are read (verified against real Intega payslips: employer + employee
 * always equals the "Overført til <pension provider>" amount):
 *   - employee contribution: a pension row with a NEGATIVE beløb (deducted from pay)
 *   - employer contribution: a pension row with no beløb but an informational `extra`
 *     amount (it does not touch the net pay, it is paid on top)
 */
import type { Payslip, Period, SpecItem } from "./core.js";

export interface PensionRow {
  code: string;
  description: string;
  /** Signed: positive = contributed, negative = a correction reversing an earlier amount. */
  amount: number;
  kind: "employee" | "employer";
}

export interface PayslipSummary {
  source: string;
  period: Period | null;
  /** Month the pay period ends in, "YYYY-MM" (null when the period is unknown). */
  month: string | null;
  bank: {
    amount: number;
    via: string | null;
    date: string | null;
  } | null;
  pension: {
    /** Amount transferred to the pension provider this period (the "Overført til ..." line). */
    transferred: number | null;
    provider: string | null;
    employee: number;
    employer: number;
    /** employee + employer, from the rows (may differ from `transferred`, see warnings). */
    total: number;
    rows: PensionRow[];
    /** Year-to-date totals from the summary box, when present. */
    ytdEmployee: number | null;
    ytdEmployer: number | null;
  };
  /** Tax withheld this period (A-skat + AM-bidrag), null when the payslip has no tax rows. */
  tax: {
    aSkat: number;
    amBidrag: number;
    total: number;
    ytdASkat: number | null;
    ytdAmBidrag: number | null;
  } | null;
  /**
   * Holiday pay saved this period and transferred to FerieKonto (row 8390), after the A-skat and
   * AM-bidrag withheld from it (those are counted under `tax`). null when the payslip has no
   * such row, e.g. when the employer keeps the holiday money itself.
   */
  holidayPay: number | null;
  holiday: {
    holidayYear: string | null;
    currentYearDays: number | null;
    carriedOverDays: number | null;
    totalDays: number;
    feriefriDays: number | null;
  } | null;
  /** Things worth a second look: unreadable lines, figures that do not add up. */
  warnings: string[];
}

/**
 * Everything one payslip moved, as a single number: bank + tax + your pension + employer pension
 * + holiday pay saved to FerieKonto. This is the length of the month's bar in the chart and the
 * "Total" column in the table.
 */
export function slipTotal(s: PayslipSummary): number {
  return fromCents(
    cents(s.bank?.amount ?? 0) +
      cents(s.tax?.total ?? 0) +
      cents(s.pension.employee) +
      cents(s.pension.employer) +
      cents(s.holidayPay ?? 0),
  );
}

export interface Overview {
  /** One entry per pay period, oldest first. */
  slips: PayslipSummary[];
  totals: {
    bank: number;
    pensionEmployee: number;
    pensionEmployer: number;
    tax: number;
    holidayPay: number;
    aSkat: number;
    amBidrag: number;
    pensionTotal: number;
    /** Sum of every payslip's `slipTotal`. */
    all: number;
  };
  /** Holiday figures from the most recent payslip that has any. */
  latestHoliday:
    | (NonNullable<PayslipSummary["holiday"]> & {
        asOf: string | null;
        source: string;
      })
    | null;
}

const cents = (n: number) => Math.round(n * 100);
const fromCents = (c: number) => c / 100;

/** "Overførsel FerieKonto": the unlabelled amount is what reaches FerieKonto (signed). */
const FERIEKONTO_CODE = "8390";

function holidayPayTransferred(p: Payslip): number | null {
  let total: number | null = null;
  for (const item of p.specifikation) {
    if (item.code !== FERIEKONTO_CODE || typeof item.extra !== "number") continue;
    total = fromCents(cents(total ?? 0) + cents(item.extra));
  }
  return total;
}

function classifyPensionRow(item: SpecItem): PensionRow | null {
  if (!/^6\d{3,4}$/.test(item.code) || !/pens/i.test(item.description)) return null;
  const base = { code: item.code, description: item.description };
  const net = item["beløb"];
  // Employee: a deduction is negative in the payslip, so the contribution is its negation. A
  // positive beløb is a correction reversing an earlier deduction and counts as negative.
  if (typeof net === "number") {
    return net === 0 ? null : { ...base, amount: -net, kind: "employee" };
  }
  // Employer: informational amount, positive when contributed; negative when a correction
  // reverses an earlier one.
  if (typeof item.extra === "number" && item.extra !== 0) {
    return { ...base, amount: item.extra, kind: "employer" };
  }
  return null;
}

/** First year-to-date value whose label matches `re`. */
function ytd(p: Payslip, re: RegExp): number | null {
  for (const [label, value] of Object.entries(p.year_to_date)) if (re.test(label)) return value;
  return null;
}

export function summarize(p: Payslip): PayslipSummary {
  const warnings: string[] = [];
  const rows = p.specifikation.map(classifyPensionRow).filter((r): r is PensionRow => r !== null);
  const sum = (kind: "employee" | "employer") =>
    fromCents(rows.filter((r) => r.kind === kind).reduce((acc, r) => acc + cents(r.amount), 0));
  const employee = sum("employee");
  const employer = sum("employer");
  const total = fromCents(cents(employee) + cents(employer));
  const transferred = p.payouts.ap_pension ?? null;
  if (transferred !== null && Math.abs(cents(total) - cents(transferred)) > 1) {
    warnings.push(
      `Pension rows add up to ${total.toFixed(2)}, but the transfer to the pension provider is ` +
        `${transferred.toFixed(2)} — some pension rows may be missing or misread.`,
    );
  }
  if (p.payouts.nemkonto === undefined)
    warnings.push("No net payout line was found on this payslip.");
  if (!p.period) warnings.push("The pay period could not be read.");
  const unparsed = p._unparsed?.length ?? 0;
  if (unparsed) {
    warnings.push(
      `${unparsed} line${unparsed === 1 ? "" : "s"} could not be read and ${unparsed === 1 ? "was" : "were"} skipped.`,
    );
  }
  return {
    source: p.source,
    period: p.period,
    month: p.period ? p.period.end.slice(0, 7) : null,
    bank:
      p.payouts.nemkonto === undefined
        ? null
        : {
            amount: p.payouts.nemkonto,
            via: p.payouts.payout_via ?? null,
            date: p.payouts.nemkonto_dispo_date ?? null,
          },
    pension: {
      transferred,
      provider: p.payouts.pension_provider ?? null,
      employee,
      employer,
      total,
      rows,
      ytdEmployee: ytd(p, /pens.*egen/i),
      ytdEmployer: ytd(p, /pens.*(firma|virksomhed)/i),
    },
    tax: p.tax
      ? {
          aSkat: p.tax.a_skat,
          amBidrag: p.tax.am_bidrag,
          total: p.tax.total,
          ytdASkat: p.tax.ytd_a_skat,
          ytdAmBidrag: p.tax.ytd_am_bidrag,
        }
      : null,
    holidayPay: holidayPayTransferred(p),
    holiday: p.holiday
      ? {
          holidayYear: p.holiday.holiday_year,
          currentYearDays: p.holiday.current_year_days,
          carriedOverDays: p.holiday.carried_over_days,
          totalDays: p.holiday.total_days,
          feriefriDays: p.holiday.feriefri_balance_days,
        }
      : null,
    warnings,
  };
}

/**
 * Combine several payslips. Two files for the same pay period count once (the later one in
 * `slips` wins), so uploading a payslip twice does not double the totals.
 */
export function buildOverview(slips: PayslipSummary[]): Overview {
  const byPeriod = new Map<string, PayslipSummary>();
  for (const s of slips)
    byPeriod.set(s.period ? `${s.period.start}|${s.period.end}` : `file:${s.source}`, s);
  const ordered = [...byPeriod.values()].toSorted(
    (a, b) =>
      (a.period?.end ?? "").localeCompare(b.period?.end ?? "") || a.source.localeCompare(b.source),
  );
  const acc = { bank: 0, e: 0, r: 0, a: 0, am: 0, hp: 0, all: 0 };
  for (const s of ordered) {
    acc.bank += cents(s.bank?.amount ?? 0);
    acc.e += cents(s.pension.employee);
    acc.r += cents(s.pension.employer);
    acc.all += cents(slipTotal(s));
    acc.a += cents(s.tax?.aSkat ?? 0);
    acc.am += cents(s.tax?.amBidrag ?? 0);
    acc.hp += cents(s.holidayPay ?? 0);
  }
  let latestHoliday: Overview["latestHoliday"] = null;
  for (const s of ordered.toReversed()) {
    if (s.holiday) {
      latestHoliday = { ...s.holiday, asOf: s.period?.end ?? null, source: s.source };
      break;
    }
  }
  return {
    slips: ordered,
    totals: {
      bank: fromCents(acc.bank),
      pensionEmployee: fromCents(acc.e),
      pensionEmployer: fromCents(acc.r),
      pensionTotal: fromCents(acc.e + acc.r),
      all: fromCents(acc.all),
      aSkat: fromCents(acc.a),
      amBidrag: fromCents(acc.am),
      tax: fromCents(acc.a + acc.am),
      holidayPay: fromCents(acc.hp),
    },
    latestHoliday,
  };
}
