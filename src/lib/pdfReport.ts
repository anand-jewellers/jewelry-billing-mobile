// src\lib\pdfReport.ts

import { Platform } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing'; // run: npx expo install expo-sharing
import {
  getFullReport,
  type ReportRange,
  type ReportSummary,
  type FullReport,
  type LineKind,
  type ReportLine,
} from './api/reports';
import { getCompanySettings } from './api/settings';
import { companyToShopDetails, ShopDetails } from './invoicePdf';

// A4 PORTRAIT in CSS points (must match what Android prints on)
const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;

// On phones: render the PDF to a file and open the share sheet (Save / WhatsApp / Print...).
// This is much more reliable than Print.printAsync for long reports on Android.
// Set to false to go back to the system print preview.
const USE_SHARE_SHEET = true;

// Test switch: set to false to print the report without the logo (makes the HTML much smaller).
const INCLUDE_LOGO = true;

// Android's PDF writer fails now and then ("error occurred while writing the PDF data"),
// usually on the 2nd run after the share sheet was used. Retry after a short pause.
async function createPdfFile(html: string): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const { uri } = await withTimeout(
        Print.printToFileAsync({ html, width: PAGE_WIDTH, height: PAGE_HEIGHT }),
        60000,
        'The PDF is too large to create. Try a shorter date range.'
      );
      return uri;
    } catch (e: any) {
      lastErr = e;
      console.log(`[pdf] printToFile attempt ${attempt} failed:`, String(e?.message ?? e));
      if (String(e?.message ?? '').includes('too large')) throw e; // timeout: don't retry
      await new Promise((r) => setTimeout(r, 700 * attempt));
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Helpers to make sure nothing can hang forever
// ---------------------------------------------------------------------------
function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

// Shop details rarely change: keep them for 10 minutes instead of fetching every time.
const SHOP_TTL_MS = 10 * 60 * 1000;
let shopCache: { shop: ShopDetails; at: number } | null = null;

async function loadShop(): Promise<ShopDetails> {
  if (shopCache && Date.now() - shopCache.at < SHOP_TTL_MS) return shopCache.shop;
  const settings = await withTimeout(getCompanySettings(), 8000, 'settings timeout').catch(() => null);
  const shop = companyToShopDetails(settings);
  // only cache when the settings really loaded
  if (settings) shopCache = { shop, at: Date.now() };
  return shop;
}

// Remote logo -> base64 data URI, so the print engine never waits on the network.
// Cached per URL. Any failure or timeout returns '' (PDF is printed without logo).
const logoCache = new Map<string, string>();

async function logoToDataUri(url?: string | null): Promise<string> {
  if (!url) return '';
  if (url.startsWith('data:')) return url;
  const cached = logoCache.get(url);
  if (cached !== undefined) return cached;

  try {
    const dataUri = await withTimeout(
      (async () => {
        const res = await fetch(url);
        if (!res.ok) throw new Error('logo fetch failed');
        const blob = await res.blob();
        return await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(String(reader.result ?? ''));
          reader.onerror = () => reject(new Error('logo read failed'));
          reader.readAsDataURL(blob);
        });
      })(),
      4000,
      'logo timeout'
    );
    logoCache.set(url, dataUri);
    return dataUri;
  } catch {
    return ''; // don't cache failures, try again next time
  }
}

// ---------------------------------------------------------------------------
// HTML building
// ---------------------------------------------------------------------------
function inr(n: number): string {
  return `Rs. ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

// plain amount without "Rs." (used inside the Payment Mode cell)
const amt = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shopAddressLine(shop: ShopDetails): string {
  return [shop.address, shop.city, shop.state, shop.pincode].filter(Boolean).map(esc).join(', ');
}

const SECTIONS: { kind: LineKind; title: string; color: string; newTitle: string; oldTitle: string }[] = [
  { kind: 'inv', title: 'Invoices (INV)', color: '#1a2a5e', newTitle: 'New weight sold', oldTitle: 'Old weight received (exchange)' },
  { kind: 'rep', title: 'Repairs / Service (REP)', color: '#b45309', newTitle: 'Repair item weight', oldTitle: '' },
  { kind: 'ord', title: 'Customer Orders (ORD)', color: '#6d28d9', newTitle: 'Ordered weight', oldTitle: '' },
  { kind: 'cp', title: 'Cash Purchases - old gold / silver (CP)', color: '#b91c1c', newTitle: '', oldTitle: 'Old gold / silver bought' },
];

const sumOf = (rows: ReportLine[], f: (l: ReportLine) => number) => rows.reduce((a, l) => a + f(l), 0);
const w3 = (n: number) => (n > 0 ? `${Number(n.toFixed(3))} g` : '');

/** Total amount per payment mode for a set of rows, biggest first. */
const MODE_ORDER = ['cash', 'upi', 'card', 'bank_transfer', 'cheque', 'chit_fund', 'advance', 'credit'];
const modeRank = (m: string) => {
  const i = MODE_ORDER.indexOf(m);
  return i < 0 ? 99 : i;
};

// "chit_fund" -> "Chit Fund", "credit" -> "Credit" ("Cash", "UPI" stay as they are)
function prettyMode(label: string): string {
  if (!label.includes('_') && label !== label.toLowerCase()) return label;
  return label
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Total amount per payment mode for a set of rows, in a fixed order. */
function sumByMode(rows: ReportLine[]): { mode: string; label: string; amount: number }[] {
  const m = new Map<string, { label: string; amount: number }>();
  for (const l of rows) {
    for (const p of l.payParts) {
      const cur = m.get(p.mode) ?? { label: prettyMode(p.label), amount: 0 };
      cur.amount += p.amount;
      m.set(p.mode, cur);
    }
  }
  return Array.from(m.entries())
    .map(([mode, v]) => ({ mode, ...v }))
    .sort((a, b) => modeRank(a.mode) - modeRank(b.mode) || b.amount - a.amount);
}

// Gold / Silver / Other, from text like "Gold", "Gold 916", "Old gold", "Silver"
function metalGroup(text: string): string {
  const t = text.toLowerCase();
  if (t.includes('silver')) return 'Silver';
  if (t.includes('gold')) return 'Gold';
  return 'Other';
}

function weightsByMetal(
  rows: ReportLine[],
  metalOf: (l: ReportLine) => string,
  wtOf: (l: ReportLine) => number
): [string, number][] {
  const m = new Map<string, number>();
  for (const l of rows) {
    const wt = wtOf(l);
    if (wt <= 0) continue;
    const g = metalGroup(metalOf(l));
    m.set(g, (m.get(g) ?? 0) + wt);
  }
  return ['Gold', 'Silver', 'Other']
    .filter((g) => m.has(g))
    .map((g) => [g, m.get(g)!] as [string, number]);
}

const wtText = (n: number) => `${Number(n.toFixed(3))} g`;

function weightBlock(title: string, entries: [string, number][]): string {
  if (!title || !entries.length) return '';
  const total = entries.reduce((a, [, v]) => a + v, 0);
  return (
    `<div class="sumSub">${esc(title)}</div>` +
    entries.map(([m, v]) => `<div class="sumLine"><span>${esc(m)}</span><span>${wtText(v)}</span></div>`).join('') +
    (entries.length > 1
      ? `<div class="sumLine sumStrong"><span>Total</span><span>${wtText(total)}</span></div>`
      : '')
  );
}

// Column widths, shared by every section table
const COLGROUP = `
        <colgroup>
          <col class="cMetal" /><col class="cBill" /><col class="cProd" /><col class="cWt" />
          <col class="cLoc" /><col class="cOld" /><col class="cOldWt" /><col class="cPaid" /><col class="cMode" />
        </colgroup>`;

// Column names. Each section table has this in its <thead>, so it sits directly
// below the section title and repeats on every page the section continues onto.
const COLUMN_HEAD = `
    <tr class="colHead">
      <th>Metal</th><th>Bill No</th><th>Product Name</th><th class="num">Weight</th>
      <th>LOC (Remarks)</th><th>Old Metal</th><th class="num">Old WT</th><th class="num">Paid Amount</th><th>Payment Mode</th>
    </tr>`;

// span = how many rows this bill has (only used on the bill's first row)
function lineRow(l: ReportLine, span: number): string {
  const paid =
    l.paid == null
      ? ''
      : l.flow === 'out'
        ? `<span class="out">- ${inr(l.paid)}</span>`
        : inr(l.paid);

  // Bill No (+ small billed time), Paid Amount and Payment Mode are drawn once per bill, spanning all its rows
  const merged = l.firstOfBill
    ? `<td rowspan="${span}" class="merged"><div class="bill">${esc(l.billNo )}${l.time ? ` <span class="billTime">${esc(l.time)}</span>` : ''
    }</div></td>`
    : '';

  // e.g. "Cash: 5,000" / "UPI: 3,000" (falls back to the plain mode text)
  const modeCell = l.payParts.length
    ? l.payParts.map((p) => `<div>${esc(prettyMode(p.label))}: ${amt(p.amount)}</div>`).join('')
    : esc(l.payMode);

  const tail = l.firstOfBill
    ? `<td rowspan="${span}" class="num strong merged">${paid}</td>
       <td rowspan="${span}" class="merged">${modeCell}</td>`
    : '';

  // Column order: Metal | Bill No | Product | Weight | LOC | Old Metal | Old WT | Paid | Mode
  return `
    <tr class="${l.firstOfBill ? 'first' : ''}">
      <td>${esc(l.metal)}</td>
      ${merged}
      <td>${esc(l.product) || '—'}</td>
      <td class="num">${esc(l.weight)}</td>
      <td>${esc(l.loc)}</td>
      <td>${esc(l.oldMetal)}</td>
      <td class="num">${esc(l.oldWeight)}</td>
      ${tail}
    </tr>`;
}

// Count how many rows each bill has, then render with the right span
function renderRows(rows: ReportLine[]): string {
  return rows
    .map((l, i) => {
      let span = 1;
      if (l.firstOfBill) {
        while (i + span < rows.length && !rows[i + span].firstOfBill) span++;
      }
      return lineRow(l, span);
    })
    .join('');
}

// One section = its own title bar + its own table (column header in <thead>)
function sectionHtml(report: FullReport, s: (typeof SECTIONS)[number]): string {
  const rows = report.lines.filter((l) => l.kind === s.kind);
  if (!rows.length) return '';

  // ---- weights (Gold / Silver separate) ----
  const newW = weightBlock(s.newTitle, weightsByMetal(rows, (l) => l.metal, (l) => l.weightNum));
  const oldW = weightBlock(s.oldTitle, weightsByMetal(rows, (l) => l.oldMetal, (l) => l.oldWeightNum));
  const weightBox =
    newW || oldW
      ? `<div class="sumBox"><div class="sumHead" style="background:${s.color}">Weight summary</div>${newW}${oldW}</div>`
      : '';

  // ---- payments ----
  // "in"  = received from the customer
  // "out" = paid to the customer (cash purchases, and invoices where old gold > new bill)
  // credit = balance owed, not money received
  const inRows = rows.filter((l) => l.flow === 'in');
  const outRows = rows.filter((l) => l.flow === 'out');
  const sumIn = sumOf(inRows, (l) => l.paid ?? 0);
  const sumOut = sumOf(outRows, (l) => l.paid ?? 0);

  const modesIn = sumByMode(inRows);
  const credit = modesIn.find((m) => m.mode === 'credit');
  const received = modesIn.filter((m) => m.mode !== 'credit');
  const modesOut = sumByMode(outRows);

  const red = (n: number) => `<span class="out">- ${inr(n)}</span>`;
  const sline = (label: string, value: string) =>
    `<div class="sumLine"><span>${esc(label)}</span><span>${value}</span></div>`;

  const payBox = `
    <div class="sumBox">
      <div class="sumHead" style="background:${s.color}">Payment summary</div>
      ${received.map((m) => sline(m.label, inr(m.amount))).join('')}
      ${inRows.length ? `<div class="sumLine sumTotal"><span>Total received</span><span>${inr(sumIn)}</span></div>` : ''}
      ${modesOut.map((m) => sline(m.label, red(m.amount))).join('')}
      ${outRows.length ? `<div class="sumLine sumTotal"><span>Total paid out</span><span>${red(sumOut)}</span></div>` : ''}
      ${inRows.length && outRows.length ? `<div class="sumLine sumStrong"><span>Net</span><span>${inr(sumIn - sumOut)}</span></div>` : ''}
      ${credit ? `<div class="sumLine sumNote"><span>Credit (balance, not received)</span><span>${inr(credit.amount)}</span></div>` : ''}
    </div>`;

  return `
    <div class="secTitle" style="background:${s.color}">${esc(s.title)}</div>
    <table class="data">
      ${COLGROUP}
      <thead>
        ${COLUMN_HEAD}
      </thead>
      <tbody>
        ${renderRows(rows)}
        <tr class="summaryRow"><td colspan="9">
          <div class="sumGrid">${weightBox}${payBox}</div>
        </td></tr>
      </tbody>
    </table>`;
}

// Overall table at the very bottom: Received / Paid out / Net for every payment mode
function modeSummaryHtml(report: FullReport): string {
  const received = sumByMode(report.lines.filter((l) => l.flow === 'in')).filter((m) => m.mode !== 'credit');
  const paidOut = sumByMode(report.lines.filter((l) => l.flow === 'out'));
  const modes = new Map<string, string>();
  [...received, ...paidOut].forEach((m) => modes.set(m.mode, m.label));
  if (!modes.size) return '';

  const rec = new Map(received.map((m) => [m.mode, m.amount]));
  const out = new Map(paidOut.map((m) => [m.mode, m.amount]));
  let tr = 0;
  let to = 0;

  const rows = Array.from(modes.entries())
    .map(([mode, label]) => {
      const r = rec.get(mode) ?? 0;
      const o = out.get(mode) ?? 0;
      tr += r;
      to += o;
      return `<tr><td>${esc(label)}</td><td>${inr(r)}</td><td>${o ? `<span class="out">- ${inr(o)}</span>` : inr(0)}</td><td>${inr(r - o)}</td></tr>`;
    })
    .join('');

  return `
    <table class="modeSummary">
      <tr><th>Payment mode</th><th>Received</th><th>Paid out</th><th>Net</th></tr>
      ${rows}
      <tr class="grand"><td>Total</td><td>${inr(tr)}</td><td><span class="out">- ${inr(to)}</span></td><td>${inr(tr - to)}</td></tr>
    </table>`;
}

// logoSrc: already a data URI (or '' for no logo)
function buildReportHtml(report: FullReport, shop: ShopDetails, logoSrc: string): string {
  const t = report.totals;
  const addressLine = shopAddressLine(shop);
  const contactLine = [shop.phone ? `Ph: ${esc(shop.phone)}` : '', esc(shop.email ?? ''), esc(shop.website ?? '')]
    .filter(Boolean)
    .join(' &nbsp;·&nbsp; ');
  const regLine = [shop.gstin ? `GSTIN: ${esc(shop.gstin)}` : '', shop.pan ? `PAN: ${esc(shop.pan)}` : '']
    .filter(Boolean)
    .join(' &nbsp;·&nbsp; ');
  const formattedRange = `${report.range.fromDate} to ${report.range.toDate}`;
  const showDateRange = report.range.label !== formattedRange;

  // Each section is: title bar, then its table with the column header right below the title
  const body = SECTIONS.map((s) => sectionHtml(report, s))
    .filter(Boolean)
    .join('');

  return `
  <html>
    <head>
      <meta charset="utf-8" />
      <title>${esc(shop.name)} — Full Report</title>
      <style>
        @page { size: A4 portrait; margin: 0; }
        * { box-sizing: border-box; font-family: -apple-system, Helvetica, Arial, sans-serif; }
        html, body { width: 210mm; margin: 0; padding: 0; }
        body { padding: 0 7mm; color: #1a1a2e; -webkit-print-color-adjust: exact; print-color-adjust: exact; }

        /* OUTER table: its <thead> (the shop header) repeats on EVERY page.
           Everything else (counter cards, sections, summary) lives in its one body cell and flows across pages. */
        table.page { width: 100%; border-collapse: collapse; }
        table.page > thead { display: table-header-group; }
        table.page > tfoot { display: table-footer-group; }
        table.page > thead > tr > td,
        table.page > tbody > tr > td,
        table.page > tfoot > tr > td { padding: 0; border: none; vertical-align: top; }
        .pageBottom { height: 10mm; }

        .header { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;
          border-bottom: 2px solid #1a2a5e; padding-bottom: 10px; margin-bottom: 10px; padding-top: 8mm; background: #fff; }
        .companyBlock { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
        .companyLogo { width: 48px; height: 48px; object-fit: contain; border-radius: 6px; flex-shrink: 0; }
        .company { font-size: 18px; font-weight: 700; color: #1a2a5e; }
        .companyDetail { font-size: 10.5px; color: #555; margin-top: 2px; line-height: 1.5; }
        .reportMeta { text-align: right; font-size: 11.5px; color: #555; flex-shrink: 0; }
        .reportMeta .title { font-size: 15px; font-weight: 700; color: #1a2a5e; margin-bottom: 2px; }

        /* Counter cards: page 1 only (they are in the body, not in the repeating header) */
        .cards { display: flex; gap: 6px; }
        .firstPageCards { margin-bottom: 4px; }
        .card { flex: 1; border-radius: 6px; padding: 5px 8px; color: #fff; }
        .card .cl { font-size: 8px; text-transform: uppercase; letter-spacing: .3px; }
        .card .cv { font-size: 14px; font-weight: 700; margin-top: 1px; }

        /* Section title bar: always directly above its column header */
        .secTitle { color: #fff; font-weight: 700; font-size: 10px; padding: 5px 6px; margin-top: 14px;
          break-after: avoid; page-break-after: avoid; }

        /* One table per section: its column header row repeats on every page of that section */
        table.data { width: 100%; border-collapse: collapse; font-size: 9px; table-layout: fixed; }
        table.data thead { display: table-header-group; }
        table.data tr { page-break-inside: avoid; break-inside: avoid; }
        table.data th { background: #f0f2f8; text-align: left; padding: 5px 3px; border: 1px solid #ccc;
          font-size: 8px; text-transform: uppercase; color: #444; }
        table.data td { padding: 4px 3px; border: 1px solid #eee; vertical-align: top; word-break: break-word; }
        table.data tr.first td { border-top: 1px solid #cfd4e2; }
        col.cMetal { width: 7%; } col.cBill { width: 17%; } col.cProd { width: 14%; } col.cWt { width: 8%; }
        col.cLoc { width: 11%; } col.cOld { width: 9%; } col.cOldWt { width: 8%; } col.cPaid { width: 11%; } col.cMode { width: 15%; }

        tr.colHead { break-after: avoid; page-break-after: avoid; }
        table.data tr.summaryRow td { border: none; padding: 6px 0 0 0; }
        .sumGrid { display: flex; gap: 8px; align-items: flex-start; }
        .sumBox { flex: 1; border: 1px solid #d9dce8; border-radius: 4px; overflow: hidden; font-size: 9px; break-inside: avoid; }
        .sumHead { color: #fff; font-weight: 700; font-size: 9px; text-transform: uppercase; padding: 4px 8px; }
        .sumSub { background: #f0f2f8; font-weight: 700; font-size: 8.5px; text-transform: uppercase; color: #444; padding: 3px 8px; }
        .sumLine { display: flex; justify-content: space-between; padding: 3px 8px; border-top: 1px solid #eee; }
        .sumStrong { font-weight: 700; background: #fafafa; }
        .sumTotal { font-weight: 700; font-size: 10px; background: #f6f7fb; border-top: 2px solid #ccc; }
        .sumNote { color: #777; font-size: 8.5px; }
        .bill { font-weight: 700; color: #1a2a5e; }
        .billTime { font-size: 9px; font-weight: 600; color: #777; white-space: nowrap; margin-left: 6px; }
        .small { font-size: 8px; color: #777; margin-top: 1px; }
        .num { text-align: right; }
        .strong { font-weight: 700; }
        .out { color: #b91c1c; }

        .modeSummary { width: 100%; border-collapse: collapse; font-size: 9px; margin-top: 10px; page-break-inside: avoid; break-inside: avoid; }
        .modeSummary th { background: #0f766e; color: #fff; padding: 5px 6px; text-align: right; font-size: 8px; text-transform: uppercase; }
        .modeSummary th:first-child { text-align: left; }
        .modeSummary td { padding: 4px 6px; border: 1px solid #e5e5e5; text-align: right; }
        .modeSummary td:first-child { text-align: left; font-weight: 700; }
        .modeSummary tr.grand td { background: #f6f7fb; font-weight: 700; border-top: 2px solid #ccc; }

        .empty { text-align: center; color: #999; font-size: 10px; padding: 16px 0; }

        .footer { margin-top: 14px; font-size: 10px; color: #999; text-align: center;
          border-top: 1px solid #eee; padding-top: 8px; }
      </style>
    </head>
    <body>
      <table class="page">
        <!-- Repeats on every page: shop header -->
        <thead>
          <tr><td>
            <div class="header">
              <div class="companyBlock">
                ${logoSrc ? `<img class="companyLogo" src="${logoSrc}" />` : ''}
                <div>
                  <div class="company">${esc(shop.name)}</div>
                  ${addressLine ? `<div class="companyDetail">${addressLine}</div>` : ''}
                  ${contactLine ? `<div class="companyDetail">${contactLine}</div>` : ''}
                </div>
              </div>
              <div class="reportMeta">
                <div class="title">Full Report</div>
                <div>${esc(report.range.label)}</div>${showDateRange ? `<div>${esc(formattedRange)}</div>` : ''}
              </div>
            </div>
          </td></tr>
        </thead>
        <tfoot>
          <tr><td><div class="pageBottom"></div></td></tr>
        </tfoot>
        <tbody>
          <tr><td>
            <!-- Page 1 only: counter cards -->
            <div class="cards firstPageCards">
              <div class="card" style="background:#1a2a5e"><div class="cl">Invoices</div><div class="cv">${t.invoiceCount}</div></div>
              <div class="card" style="background:#b45309"><div class="cl">Repairs</div><div class="cv">${t.repairCount}</div></div>
              <div class="card" style="background:#6d28d9"><div class="cl">Orders</div><div class="cv">${t.orderCount}</div></div>
              <div class="card" style="background:#b91c1c"><div class="cl">Cash purchases</div><div class="cv">${t.purchaseCount}</div></div>
            </div>

            ${body || '<div class="empty">No entries in this period</div>'}
            ${body ? modeSummaryHtml(report) : ''}

            <div class="footer">Generated on ${new Date().toLocaleString('en-IN')}</div>
          </td></tr>
        </tbody>
      </table>
    </body>
  </html>`;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
export async function downloadSalesReportPdf(
  input: ReportSummary | ReportRange,
  shop?: ShopDetails
): Promise<void> {
  const isSummary = 'range' in input;
  const range: ReportRange = isSummary ? (input as ReportSummary).range : (input as ReportRange);

  // Timing log: shows exactly which step is slow (look for "[pdf]" in the Metro console)
  const t0 = Date.now();
  const lap = (label: string) => console.log(`[pdf] ${label}: ${Date.now() - t0} ms`);

  // Everything starts at the same time:
  //   shop settings (cached)  ->  logo (starts as soon as shop is known)
  //   report data             (reuses the dashboard's sales report when given)
  const shopPromise: Promise<ShopDetails> = (shop ? Promise.resolve(shop) : loadShop()).then((s) => {
    lap('shop ready');
    return s;
  });
  const logoPromise = shopPromise.then((s) => (INCLUDE_LOGO ? logoToDataUri(s.logoUrl) : '')).then((l) => {
    lap(`logo ready (${l ? 'yes' : 'none'})`);
    return l;
  });
  const reportPromise = withTimeout(
    getFullReport(range, isSummary ? (input as ReportSummary) : undefined),
    45000,
    'Report took too long. Check your internet and try again.'
  ).then((r) => {
    lap(`data ready (${r.lines.length} rows)`);
    return r;
  });

  const [resolvedShop, report, logoSrc] = await Promise.all([shopPromise, reportPromise, logoPromise]);

  const html = buildReportHtml(report, resolvedShop, logoSrc);
  lap(`html built (${Math.round(html.length / 1024)} KB)`);

  if (Platform.OS === 'web') {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.left = '-10000px';   // off-screen, but with a real size
    iframe.style.top = '0';
    iframe.style.width = '210mm';
    iframe.style.height = '297mm';
    iframe.style.border = 'none';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc) {
      document.body.removeChild(iframe);
      throw new Error('Could not prepare the PDF for printing.');
    }

    iframe.onload = () => {
      const win = iframe.contentWindow;
      if (!win) return;
      win.onafterprint = () => {
        if (iframe.parentNode) document.body.removeChild(iframe);
      };
      win.focus();
      win.print();
      setTimeout(() => {
        if (iframe.parentNode) document.body.removeChild(iframe);
      }, 60000);
    };

    doc.open();
    doc.write(html);
    doc.close();
    return;
  }

  if (USE_SHARE_SHEET) {
    // Render to a PDF file (with a hard time limit so the button can never stay stuck)
    const uri = await createPdfFile(html);
    lap('pdf file created');

    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(uri, {
        mimeType: 'application/pdf',
        UTI: 'com.adobe.pdf',
        dialogTitle: 'Full Report',
      });
    } else {
      throw new Error('Sharing is not available on this device.');
    }
    lap('share sheet closed');
    return;
  }

  await Print.printAsync({ html, width: PAGE_WIDTH, height: PAGE_HEIGHT });
  lap('print finished');
}