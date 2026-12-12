import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parsePayslip } from "../parsePayslip.js";
import { buildOverview, summarize } from "../summary.js";
import { demoPayslips, makePdf } from "./makePdf.js";

test("demo payslips parse and reconcile end to end (parser + summary)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "demo-"));
  try {
    const summaries = [];
    for (const d of demoPayslips()) {
      const file = join(dir, d.name);
      await writeFile(file, makePdf([d.runs]));
      const s = summarize(await parsePayslip(file));
      // pension rows must add up to the transfer to the provider, with nothing skipped
      assert.deepEqual(s.warnings, [], d.name);
      assert.equal(s.pension.total, s.pension.transferred, d.name);
      assert.equal(s.pension.provider, "Danica");
      summaries.push(s);
    }
    const o = buildOverview(summaries);
    assert.deepEqual(
      o.slips.map((s) => s.month),
      ["2026-09", "2026-10", "2026-11"],
    );
    assert.equal(o.slips[0]!.pension.employee, 700);
    assert.equal(o.slips[0]!.pension.employer, 3850);
    assert.equal(o.slips[2]!.pension.employer, 4345);
    assert.equal(o.totals.pensionTotal, 4550 * 2 + 5135);
    assert.equal(o.latestHoliday?.totalDays, 20.59);
    assert.equal(o.latestHoliday?.feriefriDays, 3);
    // tax: A-skat + AM-bidrag per month (wages plus the tax withheld from the holiday pay),
    // hand-computed from the demo's salary
    assert.deepEqual(
      o.slips.map((x) => [x.tax?.aSkat, x.tax?.amBidrag]),
      [
        [13804, 3078.08],
        [13804, 3078.08],
        [15585, 3474.88],
      ],
    );
    assert.equal(o.totals.aSkat, 43193);
    assert.equal(o.totals.amBidrag, 9631.04);
    assert.equal(o.totals.tax, 52824.04);
    assert.equal(o.slips[2]!.tax?.ytdASkat, 171435); // year-to-date box on the November slip
    assert.equal(o.slips[2]!.tax?.ytdAmBidrag, 38223.68);
    // holiday pay saved to FerieKonto, after the tax withheld from it
    assert.deepEqual(
      o.slips.map((x) => x.holidayPay),
      [2400.13, 2400.13, 2709.38],
    );
    assert.equal(o.totals.holidayPay, 7509.64);
    assert.ok(o.totals.bank > 60000 && o.totals.bank < 90000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
