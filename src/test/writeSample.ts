import { mkdirSync, writeFileSync } from "node:fs";
import { demoPayslips, makePdf, payslipRuns, regKontoRuns } from "./makePdf.js";

mkdirSync("samples/demo", { recursive: true });
writeFileSync("samples/synthetic-payslip.pdf", makePdf([payslipRuns()]));
writeFileSync("samples/synthetic-regkonto.pdf", makePdf([regKontoRuns()]));
for (const d of demoPayslips()) writeFileSync(`samples/demo/${d.name}`, makePdf([d.runs]));
console.log("wrote samples/synthetic-*.pdf and samples/demo/*.pdf");
