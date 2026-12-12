/**
 * Browser app: upload payslip PDFs, parse them locally (pdf.js in a worker), and render what
 * reached the bank account, what went into the pension, and the holiday left.
 *
 * Privacy: nothing here talks to a server. The only fetch is for the bundled demo PDFs
 * (same origin), and index.html's Content-Security-Policy blocks everything else.
 * All DOM is built with createElement/textContent -- payslip text is untrusted input.
 */
import { getDocument, GlobalWorkerOptions, PDFWorker } from "pdfjs-dist";
import { parsePayslipData, type GetDocument, type Payslip } from "../src/core.js";
import {
  buildOverview,
  slipTotal,
  summarize,
  type Overview,
  type PayslipSummary,
} from "../src/summary.js";
import { scrambleHeadlines } from "./scramble.js";

GlobalWorkerOptions.workerSrc = new URL("pdf.worker.js", import.meta.url).href;

// pdf.js reads PDFs in a web worker (pdf.worker.js, served from this same origin). Start it when
// the page loads and reuse it for every file, so nothing is fetched at upload time: the Network
// tab looks the same before and after you add a payslip, which makes it easy to see that the
// PDF itself is never sent anywhere.
const pdfWorker = new PDFWorker();
const getDocumentWithSharedWorker: GetDocument = (src) =>
  getDocument({ ...(src as Record<string, unknown>), worker: pdfWorker });

// --- tiny DOM helpers ------------------------------------------------------------------

type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, string | number | boolean | undefined | null> | null;

function apply(el: Element, attrs: Attrs, kids: Child[]): void {
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    el.setAttribute(k === "className" ? "class" : k, v === true ? "" : String(v));
  }
  for (const kid of kids) {
    if (kid === null || kid === undefined || kid === false) continue;
    if (Array.isArray(kid)) apply(el, null, kid);
    else el.append(typeof kid === "object" ? kid : document.createTextNode(String(kid)));
  }
}
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = null,
  ...kids: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  apply(el, attrs, kids);
  return el;
}
const SVG_NS = "http://www.w3.org/2000/svg";
function s<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Attrs = null,
  ...kids: Child[]
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  apply(el, attrs, kids);
  return el;
}
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

// --- formatting --------------------------------------------------------------------------

const dkk0 = new Intl.NumberFormat("da-DK", {
  style: "currency",
  currency: "DKK",
  maximumFractionDigits: 0,
});
const dkk2 = new Intl.NumberFormat("da-DK", {
  style: "currency",
  currency: "DKK",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const days = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 2 });
const plain = new Intl.NumberFormat("da-DK", {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

const money = (n: number): string => dkk2.format(n);
const money0 = (n: number): string => dkk0.format(n);

function monthLabel(month: string | null): string {
  if (!month) return "Unknown period";
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
function dateLabel(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
function periodLabel(p: PayslipSummary): string {
  return p.period ? `${dateLabel(p.period.start)} – ${dateLabel(p.period.end)}` : "Unknown period";
}
function axisLabel(n: number, compact: boolean): string {
  if (!compact) return new Intl.NumberFormat("da-DK").format(n);
  return n >= 1e6 ? `${n / 1e6}M` : n >= 1e3 ? `${n / 1e3}K` : String(n);
}

// --- state -------------------------------------------------------------------------------

interface Entry {
  payslip: Payslip;
  summary: PayslipSummary;
}
let entries: Entry[] = [];
let errors: { file: string; message: string }[] = [];

// --- loading -------------------------------------------------------------------------------

const MAX_BYTES = 25 * 1024 * 1024;

function friendly(err: unknown): string {
  const name = (err as { name?: string })?.name;
  const message = err instanceof Error ? err.message : String(err);
  if (name === "PasswordException")
    return "this PDF is password-protected. Remove the password and try again.";
  if (name === "InvalidPDFException" || name === "FormatError")
    return "this file is not a valid PDF.";
  if (/column anchors|Specifikation/.test(message)) {
    return "no payslip table was found. This reader supports Intega/Visma payslips; a scanned or photographed payslip has no text to read.";
  }
  return message;
}

async function loadOne(name: string, data: Uint8Array): Promise<void> {
  if (data.byteLength > MAX_BYTES) throw new Error("the file is larger than 25 MB.");
  const head = new TextDecoder("latin1").decode(data.subarray(0, 1024));
  if (!head.includes("%PDF-")) throw new Error("this is not a PDF file.");
  const payslip = await parsePayslipData(data, name, getDocumentWithSharedWorker);
  if (!payslip.period && payslip.specifikation.length === 0) {
    throw new Error(
      "no payslip content was found. Scanned or photographed payslips have no text layer; use the original PDF.",
    );
  }
  entries.push({ payslip, summary: summarize(payslip) });
}

async function addFiles(files: { name: string; read: () => Promise<Uint8Array> }[]): Promise<void> {
  if (!files.length) return;
  const busy = [$("demo-btn"), $("clear-btn")] as HTMLButtonElement[];
  busy.forEach((b) => (b.disabled = true));
  errors = [];
  let done = 0;
  for (const f of files) {
    $("status").textContent = `Reading ${f.name} (${++done} of ${files.length})…`;
    try {
      await loadOne(f.name, await f.read());
    } catch (err) {
      errors.push({ file: f.name, message: friendly(err) });
    }
  }
  busy.forEach((b) => (b.disabled = false));
  $("status").textContent = entries.length
    ? `${entries.length} payslip${entries.length === 1 ? "" : "s"} loaded. Everything stays in this tab.`
    : "";
  render();
}

const fromFiles = (list: FileList | File[]) =>
  [...list].map((f) => ({ name: f.name, read: async () => new Uint8Array(await f.arrayBuffer()) }));

const DEMO_FILES = ["demo-2026-09.pdf", "demo-2026-10.pdf", "demo-2026-11.pdf"];
const demoFiles = () =>
  DEMO_FILES.map((name) => ({
    name,
    read: async () => {
      const res = await fetch(`demo/${name}`);
      if (!res.ok) throw new Error(`could not load the demo file (${res.status}).`);
      return new Uint8Array(await res.arrayBuffer());
    },
  }));

// --- tooltip ---------------------------------------------------------------------------------

const tip = h("div", { className: "tooltip", hidden: true, role: "tooltip", id: "tooltip" });
document.body.append(tip);

function showTip(content: Child[], x: number, y: number): void {
  tip.replaceChildren();
  apply(tip, null, content);
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  const left = Math.min(Math.max(8, x + 14), window.innerWidth - r.width - 8);
  const top = y + 18 + r.height > window.innerHeight ? Math.max(8, y - r.height - 14) : y + 18;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}
const hideTip = (): void => {
  tip.hidden = true;
};

// --- chart ---------------------------------------------------------------------------------------

interface SeriesDef {
  cls: "s1" | "s2" | "s3" | "s4" | "s5";
  seg: "seg-1" | "seg-2" | "seg-3" | "seg-4" | "seg-5";
  name: string;
  value: (p: PayslipSummary) => number;
}
const SERIES: SeriesDef[] = [
  { cls: "s1", seg: "seg-1", name: "To your bank account", value: (p) => p.bank?.amount ?? 0 },
  { cls: "s2", seg: "seg-2", name: "Pension: your contribution", value: (p) => p.pension.employee },
  {
    cls: "s3",
    seg: "seg-3",
    name: "Pension: employer's contribution",
    value: (p) => p.pension.employer,
  },
  { cls: "s4", seg: "seg-4", name: "Tax (A-skat + AM-bidrag)", value: (p) => p.tax?.total ?? 0 },
  {
    cls: "s5",
    seg: "seg-5",
    name: "Holiday pay saved to FerieKonto",
    value: (p) => p.holidayPay ?? 0,
  },
];

/** A "nice" axis maximum and step, aiming for ~4-6 ticks. */
function niceScale(max: number): { max: number; step: number } {
  if (max <= 0) return { max: 1, step: 1 };
  const raw = max / 5;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * pow >= raw) ?? 10) * pow;
  return { max: Math.ceil(max / step) * step, step };
}

/** Rect with a rounded right end (data end) and a square left end (baseline). */
function barPath(x: number, y: number, w: number, hgt: number, roundEnd: boolean): string {
  const r = roundEnd ? Math.min(4, w / 2, hgt / 2) : 0;
  return `M${x} ${y}h${w - r}${r ? `a${r} ${r} 0 0 1 ${r} ${r}v${hgt - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}` : `v${hgt}`}h${-(w - r)}z`;
}

function chart(slips: PayslipSummary[]): SVGSVGElement {
  const W = 720,
    left = 76,
    right = 96,
    top = 6,
    rowH = 44,
    barH = 24,
    axisH = 28;
  const plotW = W - left - right;
  const totals = slips.map(slipTotal);
  const scale = niceScale(Math.max(...totals, 0));
  const H = top + rowH * slips.length + axisH;
  const x = (v: number) => left + (v / scale.max) * plotW;
  const compact = scale.max >= 10000;

  const svg = s("svg", {
    className: "chart",
    viewBox: `0 0 ${W} ${H}`,
    role: "group",
    "aria-label":
      "Stacked bars: where each month's pay went. The same numbers are in the table below.",
  });

  for (let v = 0; v <= scale.max + 1e-9; v += scale.step) {
    svg.append(
      s("line", {
        className: v === 0 ? "base" : "grid",
        x1: x(v),
        x2: x(v),
        y1: top,
        y2: top + rowH * slips.length,
      }),
      s("text", { x: x(v), y: H - 8, "text-anchor": "middle" }, axisLabel(v, compact)),
    );
  }

  slips.forEach((p, i) => {
    const y = top + i * rowH;
    const row = s("g", {
      className: "row",
      tabindex: 0,
      role: "img",
      "aria-label": `${monthLabel(p.month)}: ${SERIES.map((d) => `${d.name} ${money(d.value(p))}`).join("; ")}`,
    });
    row.append(s("rect", { className: "hit", x: 0, y, width: W, height: rowH, rx: 6 }));
    row.append(
      s(
        "text",
        { className: "month", x: left - 10, y: y + rowH / 2 + 4, "text-anchor": "end" },
        monthLabel(p.month),
      ),
    );

    const vals = SERIES.map((d) => d.value(p));
    const lastIdx = vals.map((v) => v > 0).lastIndexOf(true);
    let cursor = left;
    vals.forEach((v, k) => {
      if (v <= 0) return;
      const w = (v / scale.max) * plotW;
      const drawn = k === lastIdx ? w : Math.max(0, w - 2); // 2px surface gap between segments
      row.append(
        s("path", {
          className: SERIES[k]!.seg,
          d: barPath(cursor, y + (rowH - barH) / 2, drawn, barH, k === lastIdx),
        }),
      );
      cursor += w;
    });
    row.append(
      s("text", { className: "total", x: cursor + 8, y: y + rowH / 2 + 4 }, money0(totals[i]!)),
    );

    const content = (): Child[] => [
      h("h4", null, `${monthLabel(p.month)} · ${periodLabel(p)}`),
      ...SERIES.map((d, k) =>
        h(
          "div",
          { className: "t-row" },
          h("span", { className: `key ${d.cls}` }),
          h("span", { className: "t-name" }, d.name),
          h("span", { className: "t-val" }, money(vals[k]!)),
        ),
      ),
      h(
        "div",
        { className: "t-row t-total" },
        h("span"),
        h("span", { className: "t-name" }, "Total"),
        h("span", { className: "t-val" }, money(totals[i]!)),
      ),
      p.bank?.date
        ? h("div", { className: "t-note" }, `Paid to your account on ${dateLabel(p.bank.date)}`)
        : null,
    ];
    row.addEventListener("pointermove", (e) => showTip(content(), e.clientX, e.clientY));
    row.addEventListener("pointerleave", hideTip);
    row.addEventListener("focus", () => {
      const r = row.getBoundingClientRect();
      showTip(content(), r.left + r.width / 2, r.top + r.height / 2);
    });
    row.addEventListener("blur", hideTip);
    svg.append(row);
  });
  return svg;
}

// --- sections -----------------------------------------------------------------------------------------

function cards(o: Overview): HTMLElement {
  const n = o.slips.length;
  const latest = o.slips[n - 1]!;
  const scope = n === 1 ? "this payslip" : `${n} payslips`;
  const t = o.totals;

  const bank = h(
    "article",
    { className: "card" },
    h(
      "div",
      { className: "label" },
      h("span", { className: "swatch s1" }),
      "Into your bank account",
    ),
    h("div", { className: "value" }, money(t.bank)),
    h(
      "div",
      { className: "sub" },
      n === 1
        ? latest.bank
          ? `Net pay${latest.bank.via ? ` via ${latest.bank.via}` : ""}, available ${dateLabel(latest.bank.date)}`
          : "No payout line found"
        : `Total net pay over ${scope}. Latest: `,
      n > 1 && latest.bank ? h("strong", null, money(latest.bank.amount)) : null,
      n > 1 && latest.bank?.date ? ` on ${dateLabel(latest.bank.date)}` : null,
    ),
  );

  const taxSlip = o.slips
    .toReversed()
    .find((p) => p.tax && (p.tax.ytdASkat !== null || p.tax.ytdAmBidrag !== null));
  const tax = h(
    "article",
    { className: "card" },
    h("div", { className: "label" }, h("span", { className: "swatch s4" }), "Paid in tax"),
    h("div", { className: "value" }, money(t.tax)),
    o.slips.some((p) => p.tax)
      ? [
          h(
            "div",
            { className: "sub" },
            "A-skat ",
            h("strong", null, money(t.aSkat)),
            " · AM-bidrag ",
            h("strong", null, money(t.amBidrag)),
          ),
          h("div", { className: "sub" }, `Withheld from your pay over ${scope}`),
          taxSlip?.tax
            ? h(
                "div",
                { className: "sub" },
                `Year to date (${monthLabel(taxSlip.month)}): A-skat `,
                h("strong", null, money(taxSlip.tax.ytdASkat ?? 0)),
                ", AM-bidrag ",
                h("strong", null, money(taxSlip.tax.ytdAmBidrag ?? 0)),
              )
            : null,
        ]
      : h("div", { className: "sub" }, "No tax rows found on these payslips."),
  );

  const providers = [
    ...new Set(o.slips.map((p) => p.pension.provider).filter((x): x is string => !!x)),
  ];
  const total = t.pensionTotal;
  // Parts can be negative in a month with corrections (a refund), so only draw the you/employer
  // split when both are contributions; and "no pension" means no pension rows, not total <= 0.
  const showSplit = total > 0 && t.pensionEmployee >= 0 && t.pensionEmployer >= 0;
  const hasPension = o.slips.some(
    (p) => p.pension.rows.length > 0 || p.pension.transferred !== null,
  );
  const pension = h(
    "article",
    { className: "card" },
    h("div", { className: "label" }, h("span", { className: "swatch s2" }), "Into your pension"),
    h("div", { className: "value" }, money(total)),
    showSplit
      ? h(
          "div",
          {
            className: "split",
            role: "img",
            "aria-label": `You ${money(t.pensionEmployee)}, employer ${money(t.pensionEmployer)}`,
          },
          h("span", { className: "s2" }),
          h("span", { className: "s3" }),
        )
      : null,
    hasPension
      ? [
          h(
            "div",
            { className: "sub" },
            "You ",
            h("strong", null, money(t.pensionEmployee)),
            " · Employer ",
            h("strong", null, money(t.pensionEmployer)),
          ),
          h(
            "div",
            { className: "sub" },
            `Over ${scope}`,
            providers.length ? ` · paid to ${providers.join(", ")}` : "",
          ),
        ]
      : h("div", { className: "sub" }, "No pension contributions found on these payslips."),
    latest.pension.ytdEmployee !== null || latest.pension.ytdEmployer !== null
      ? h(
          "div",
          { className: "sub" },
          `Year to date (${monthLabel(latest.month)}): you `,
          h("strong", null, money(latest.pension.ytdEmployee ?? 0)),
          ", employer ",
          h("strong", null, money(latest.pension.ytdEmployer ?? 0)),
        )
      : null,
  );
  // size the split bar by share (CSSOM, allowed under the CSP)
  const bars = pension.querySelectorAll<HTMLElement>(".split > span");
  if (bars.length === 2 && showSplit) {
    bars[0]!.style.width = `${(t.pensionEmployee / total) * 100}%`;
    bars[1]!.style.width = `${(t.pensionEmployer / total) * 100}%`;
  }

  const hol = o.latestHoliday;
  const holiday = h(
    "article",
    { className: "card" },
    h("div", { className: "label" }, "Holiday left"),
    hol
      ? [
          h(
            "div",
            { className: "value" },
            days.format(hol.totalDays),
            " ",
            h("small", null, "days"),
          ),
          h(
            "div",
            { className: "sub" },
            h("strong", null, days.format(hol.currentYearDays ?? 0)),
            ` from this holiday year${hol.holidayYear ? ` (${hol.holidayYear})` : ""}`,
            hol.carriedOverDays !== null
              ? [" + ", h("strong", null, days.format(hol.carriedOverDays)), " carried over"]
              : null,
          ),
          hol.feriefriDays !== null
            ? h(
                "div",
                { className: "sub" },
                h("strong", null, days.format(hol.feriefriDays)),
                " feriefridage (extra days off, separate from the above)",
              )
            : null,
          h(
            "div",
            { className: "sub" },
            `As of ${dateLabel(hol.asOf)}. Updates when days are taken.`,
          ),
        ]
      : [
          h("div", { className: "value" }, "—"),
          h(
            "div",
            { className: "sub" },
            "These payslips don't show a holiday-day balance (hourly-paid staff often get holiday pay instead of days).",
          ),
        ],
  );
  return h("section", { className: "cards", "aria-label": "Summary" }, bank, tax, pension, holiday);
}

function th(text: string, num = false): HTMLElement {
  return h("th", { scope: "col", className: num ? "num" : undefined }, text);
}
function td(text: string | Node, num = false): HTMLElement {
  return h("td", { className: num ? "num" : undefined }, text);
}

function monthlyPanel(o: Overview): HTMLElement {
  const legend = h(
    "ul",
    { className: "legend" },
    ...SERIES.map((d) => h("li", null, h("i", { className: d.cls }), d.name)),
  );
  const rows = o.slips.map((p) =>
    h(
      "tr",
      null,
      td(monthLabel(p.month)),
      td(p.bank ? money(p.bank.amount) : "—", true),
      td(p.tax ? money(p.tax.total) : "—", true),
      td(money(p.pension.employee), true),
      td(money(p.pension.employer), true),
      td(money(p.pension.total), true),
      td(p.holidayPay === null ? "—" : money(p.holidayPay), true),
      h("td", { className: "num total" }, money(slipTotal(p))),
      td(p.bank?.date ? dateLabel(p.bank.date) : "—"),
      td(p.holiday ? days.format(p.holiday.totalDays) : "—", true),
    ),
  );
  const t = o.totals;
  const table = h(
    "table",
    null,
    h("caption", null, "Month by month"),
    h(
      "thead",
      null,
      h(
        "tr",
        null,
        th("Month"),
        th("To bank", true),
        th("Tax", true),
        th("Pension: you", true),
        th("Pension: employer", true),
        th("Pension total", true),
        th("Holiday pay", true),
        th("Total", true),
        th("Paid on"),
        th("Holiday days left", true),
      ),
    ),
    h("tbody", null, ...rows),
    o.slips.length > 1
      ? h(
          "tfoot",
          null,
          h(
            "tr",
            null,
            td("Total"),
            td(money(t.bank), true),
            td(money(t.tax), true),
            td(money(t.pensionEmployee), true),
            td(money(t.pensionEmployer), true),
            td(money(t.pensionTotal), true),
            td(money(t.holidayPay), true),
            td(money(t.all), true),
            td(""),
            td(""),
          ),
        )
      : null,
  );
  const anyMoney = o.slips.some((p) => SERIES.some((d) => d.value(p) > 0));
  return h(
    "section",
    { className: "panel", "aria-labelledby": "chart-h" },
    h(
      "div",
      { className: "panel-head" },
      h("h2", { id: "chart-h" }, "Where each month's pay went"),
      h("p", null, "Hover or focus a bar for the details."),
    ),
    legend,
    anyMoney ? chart(o.slips) : h("p", null, "Nothing to chart yet."),
    h("div", { className: "table-wrap" }, table),
  );
}

function slipDetails(entry: Entry): HTMLElement {
  const { payslip, summary } = entry;
  const lineRows = payslip.specifikation.map((it) =>
    h(
      "tr",
      null,
      td(it.code),
      h("td", { className: "desc" }, it.description, it.tag ? ` (${it.tag})` : ""),
      td(it.grundlag !== undefined ? plain.format(it.grundlag) : "", true),
      td(it.enheder !== undefined ? plain.format(it.enheder) : "", true),
      td(it.sats !== undefined ? plain.format(it.sats) : "", true),
      td(it["beløb"] !== undefined ? plain.format(it["beløb"]) : "", true),
      td(it.extra !== undefined ? plain.format(it.extra) : "", true),
    ),
  );
  const pensionRows = summary.pension.rows.map((r) =>
    h(
      "tr",
      null,
      td(r.code),
      h("td", { className: "desc" }, r.description),
      td(r.kind === "employee" ? "You" : "Employer"),
      td(money(r.amount), true),
    ),
  );

  const download = h(
    "button",
    { type: "button", className: "btn btn-quiet" },
    "Download parsed data (JSON)",
  );
  download.addEventListener("click", () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(payslip, null, 2)], { type: "application/json" }),
    );
    const a = h("a", { href: url, download: `${payslip.source.replace(/\.pdf$/i, "")}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  return h(
    "details",
    { className: "slip" },
    h(
      "summary",
      null,
      h("strong", null, monthLabel(summary.month)),
      h("span", null, periodLabel(summary)),
      h("span", { className: "file" }, summary.source),
      summary.warnings.length
        ? h("span", { className: "warn-badge" }, `${summary.warnings.length} to check`)
        : null,
    ),
    h(
      "div",
      { className: "slip-body" },
      summary.warnings.length
        ? h("ul", { className: "warnings" }, ...summary.warnings.map((w) => h("li", null, w)))
        : null,
      pensionRows.length
        ? h(
            "div",
            { className: "table-wrap" },
            h(
              "table",
              null,
              h("caption", null, "Pension contributions"),
              h(
                "thead",
                null,
                h("tr", null, th("Code"), th("Row"), th("Paid by"), th("Amount", true)),
              ),
              h("tbody", null, ...pensionRows),
            ),
          )
        : null,
      h(
        "div",
        { className: "table-wrap" },
        h(
          "table",
          null,
          h("caption", null, "Payslip lines"),
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              th("Code"),
              th("Description"),
              th("Basis", true),
              th("Units", true),
              th("Rate", true),
              th("Amount", true),
              th("Other", true),
            ),
          ),
          h("tbody", null, ...lineRows),
        ),
      ),
      payslip._unparsed?.length
        ? h(
            "div",
            { className: "unparsed" },
            h("p", null, "Lines that could not be read:"),
            h(
              "ul",
              null,
              ...payslip._unparsed.map((u) =>
                h("li", null, h("code", null, u.text), u.reason ? ` — ${u.reason}` : ""),
              ),
            ),
          )
        : null,
      h("div", { className: "slip-actions" }, download),
    ),
  );
}

/** Headlines that get the scramble effect: card titles, section headings, table captions. */
const HEADLINES = ".card .label, h2, caption";

// --- render ----------------------------------------------------------------------------------------------

function render(): void {
  hideTip();
  const errBox = $("errors");
  errBox.replaceChildren(
    ...errors.map((e) => h("li", null, h("b", null, e.file), ": ", e.message)),
  );

  const results = $("results");
  $("clear-btn").hidden = entries.length === 0;
  if (!entries.length) {
    results.hidden = true;
    results.replaceChildren();
    return;
  }
  const overview = buildOverview(entries.map((e) => e.summary));
  const bySummary = new Map(entries.map((e) => [e.summary, e]));
  results.replaceChildren(
    cards(overview),
    monthlyPanel(overview),
    h(
      "section",
      { "aria-labelledby": "details-h" },
      h("h2", { id: "details-h" }, "Payslip details"),
      h("div", { style: undefined }, ...overview.slips.map((p) => slipDetails(bySummary.get(p)!))),
    ),
  );
  results.hidden = false;
  scrambleHeadlines(results, HEADLINES);
}

// --- wiring ------------------------------------------------------------------------------------------------

const dropzone = $("dropzone");
const input = $<HTMLInputElement>("file-input");
input.addEventListener("change", () => {
  void addFiles(fromFiles(input.files ?? []));
  input.value = "";
});
for (const ev of ["dragenter", "dragover"]) {
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add("over");
  });
}
for (const ev of ["dragleave", "drop"])
  dropzone.addEventListener(ev, () => dropzone.classList.remove("over"));
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  void addFiles(fromFiles(e.dataTransfer?.files ?? []));
});
// dropping outside the zone must not navigate away to the PDF
for (const ev of ["dragover", "drop"]) window.addEventListener(ev, (e) => e.preventDefault());

scrambleHeadlines(document, "h1");

$("demo-btn").addEventListener("click", () => void addFiles(demoFiles()));
$("clear-btn").addEventListener("click", () => {
  entries = [];
  errors = [];
  $("status").textContent = "Cleared.";
  render();
});
