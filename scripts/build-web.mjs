// Bundle the browser app into web-dist/: a static site (no server, no backend).
//   web-dist/index.html, style.css, app.js, pdf.worker.js, demo/*.pdf
// Run `npm run build` first (the demo PDFs come from the compiled test helpers).
import { build } from "esbuild";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "web-dist");

await rm(out, { recursive: true, force: true });
await mkdir(join(out, "demo"), { recursive: true });

await build({
  entryPoints: [join(root, "web/main.ts")],
  outfile: join(out, "app.js"),
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  legalComments: "none",
});

// pdf.js runs in a worker; it must be served from our own origin (CSP: worker-src 'self')
await copyFile(
  join(root, "node_modules/pdfjs-dist/build/pdf.worker.min.mjs"),
  join(out, "pdf.worker.js"),
);
await copyFile(join(root, "web/index.html"), join(out, "index.html"));
await copyFile(join(root, "web/style.css"), join(out, "style.css"));

// demo payslips (fake data) for the "Try with demo payslips" button
const { demoPayslips, makePdf } = await import(
  pathToFileURL(join(root, "dist/test/makePdf.js")).href
);
for (const d of demoPayslips()) await writeFile(join(out, "demo", d.name), makePdf([d.runs]));

console.log("built web-dist/");
