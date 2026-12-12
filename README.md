# Payslippy

Parses Danish payslips (lønsedler) from the Intega/Visma template and shows what reached your bank
account, how much was withheld in tax (A-skat and AM-bidrag), what went into your pension (you vs.
your employer), and how much holiday you have left.

## Use it in the browser (anonymous)

The web app is a **static page**: your PDFs are parsed inside the browser tab. There is no server,
no account and no upload. The page's Content-Security-Policy only allows loading its own files, so it
could not send your data anywhere even if it tried (`src/test/web.test.ts` guards that policy).

```
npm ci
npm run build:web      # -> web-dist/   (host it anywhere static, or:)
npm run serve          # http://127.0.0.1:4173/
```

Click **Try with demo payslips** to see it with made-up data. The **Deploy web app** workflow
publishes `web-dist/` to GitHub Pages (enable Pages with source "GitHub Actions" first).

## Command line

```
npm run build
node dist/cli.js payslip.pdf                # JSON on stdout
node dist/cli.js payslip.pdf -o out.json --csv rows.csv
node dist/cli.js --guide                    # field guide
```

## Layout

| Path                                | What                                                                         |
| ----------------------------------- | ---------------------------------------------------------------------------- |
| `src/core.ts`                       | The parser (platform-neutral; pdf.js is injected)                            |
| `src/summary.ts`                    | Bank / pension / holiday figures derived from a parsed payslip               |
| `src/parsePayslip.ts`, `src/cli.ts` | Node entry points                                                            |
| `web/`                              | The browser app (`main.ts`, `index.html`, `style.css`)                       |
| `scripts/images-to-pdf.sh`          | OCR payslip screenshots into searchable PDFs (needs tesseract + `dan` model) |

## Tests and CI

`npm test` builds and runs the unit and end-to-end tests. CI (`.github/workflows/ci.yml`) runs them,
type-checks and builds the web app.

Scanned or photographed payslips have no text layer, so they can't be read directly; use the original
PDF (or OCR it first with `scripts/images-to-pdf.sh`).
