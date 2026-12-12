/** Node entry point: parse a payslip PDF from disk. The platform-neutral parser lives in core.ts. */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { parsePayslipData } from "./core.js";

export * from "./core.js";

export async function parsePayslip(path: string) {
  const buf = await readFile(path);
  const data = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  return parsePayslipData(data, basename(path), getDocument);
}
