#!/usr/bin/env node
/**
 * Usage:
 *   payslippy LØNSEDEL.PDF                 # print JSON to stdout
 *   payslippy LØNSEDEL.PDF -o out.json     # write JSON to file
 *   payslippy LØNSEDEL.PDF --csv rows.csv  # also write specifikation rows as CSV
 *   payslippy --guide                      # print the field guide
 */
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { FIELD_GUIDE, parsePayslip } from "./parsePayslip.js";

const USAGE = `usage: payslippy [-h] [-o OUTPUT] [--csv CSV] [--guide] [pdf]

Parse a Danish lønseddel PDF into structured JSON.

  pdf                 path to the payslip PDF
  -o, --output FILE   write JSON here instead of stdout
  --csv FILE          also write the specifikation rows as CSV here
  --guide             print the field guide and exit`;

const CSV_COLUMNS = ["code", "description", "tag", "grundlag", "enheder", "sats", "beløb", "extra"];

function csvCell(value: string | number | undefined): string {
  const s = value === undefined ? "" : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        output: { type: "string", short: "o" },
        csv: { type: "string" },
        guide: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    console.error(USAGE + `\nerror: ${(err as Error).message}`);
    return 2;
  }
  const { values, positionals } = parsed;

  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (values.guide) {
    console.log(JSON.stringify(FIELD_GUIDE, null, 2));
    return 0;
  }
  const pdf = positionals[0];
  if (!pdf) {
    console.error(USAGE + "\nerror: the following arguments are required: pdf");
    return 2;
  }

  const result = await parsePayslip(pdf);
  const payload = JSON.stringify(result, null, 2);

  if (values.output) {
    await writeFile(values.output, payload + "\n", "utf-8");
    console.log(`wrote ${values.output}`);
  } else {
    console.log(payload);
  }

  if (values.csv) {
    const lines = [CSV_COLUMNS.join(",")];
    for (const item of result.specifikation) {
      lines.push(CSV_COLUMNS.map((c) => csvCell(item[c])).join(","));
    }
    await writeFile(values.csv, lines.join("\r\n") + "\r\n", "utf-8");
    console.log(`wrote ${values.csv}`);
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
