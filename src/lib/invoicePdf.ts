// src/lib/invoicePdf.ts
import { Platform } from 'react-native';
import type { InvoiceDetail, InvoiceItemDetail, ExchangeItemDetail } from '../types/invoices';
import type { CompanySettings } from '../types/settings';
import { getInvoiceById } from './api/invoices';
import { getCompanySettings, getInvoiceSettings, listPurities } from './api/settings';
import { displayNetWeight } from './exchangeGold';

// ===========================================================
// Small helpers
// ===========================================================

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const num = (n: unknown) => Number(n) || 0;

const fixed2 = (n: number) => num(n).toFixed(2);
const fixed3 = (n: number) => num(n).toFixed(3);
const plain = (n: number) => String(Number(num(n).toFixed(2)));
const pctText = (r: number) => `${Number(r.toFixed(2))}%`;

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDate(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '');
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const d = new Date(value);
  if (isNaN(d.getTime())) return esc(value);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`;
}

// 12-hour time like "03:45 PM". Returns '' for date-only values
// (so old bills with no time simply show the date).
function fmtTime(value?: string | null): string {
  if (!value) return '';
  // Plain "YYYY-MM-DD" has no time part
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${m} ${ampm}`;
}

function withRate(label: string, amount: number, base: number): string {
  if (!base || amount <= 0) return label;
  return `${label} @ ${pctText((amount / base) * 100)}`;
}

function metalAbbrev(name: string): string {
  const n = (name || '').trim().toLowerCase();
  if (n === 'gold') return 'Gold';
  if (n === 'silver') return 'SIL';
  if (n === 'platinum') return 'PLAT';
  return name || '';
}


// ---- Old gold: purity name + old % ----
// Id -> name map (916, 18K, ...). Includes hidden purities so old bills still resolve.
export async function loadPurityNameMap(): Promise<Record<string, string>> {
  try {
    const rows = await listPurities(undefined, true);
    return Object.fromEntries(rows.map((p) => [p.id, p.name]));
  } catch {
    return {};
  }
}

function exchangePurityName(e: any, names: Record<string, string> = {}): string {
  const direct = String(e?.purity_name ?? e?.purity_label ?? '').trim();
  if (direct) return direct;
  if (e?.purity_id && names[e.purity_id]) return names[e.purity_id];
  // Last resort for old rows: guess from the nominal percentage
  const p = num(e?.purity_percent);
  if (Math.abs(p - 91.6) < 0.05) return '916';
  if (Math.abs(p - 75) < 0.05) return '18K';
  if (Math.abs(p - 92.5) < 0.05) return '925';
  return '';
}

// The "Old %" entered on the bill (70, 80, 100 ...).
function exchangeOldPercent(e: any): number {
  if (e?.old_percent != null) return num(e.old_percent);
  const ded = num(e?.deduction_percent); // older rows only had the deduction
  return ded > 0 ? round2(100 - ded) : 0;
}


// ===========================================================
// Constants
// ===========================================================

const VA_CHARGE = 'Value Added Charge';
const STONE_CHARGE = 'Stone Charge';
// Diamond rows from a product are saved on the invoice item as charge lines
// named "Diamond <size>" (e.g. "Diamond 0.25 ct") — see invoiceCalc.ts.
const DIAMOND_CHARGE_PREFIX = 'Diamond';
const isDiamondCharge = (name: unknown) => String(name ?? '').startsWith(DIAMOND_CHARGE_PREFIX);
const LETTERHEAD_SPACE_PX = 110;
const EMPTY_CELL = '-';

// ===========================================================
// Shop details
// ===========================================================

export interface ShopDetails {
  name: string;
  logoUrl?: string | null;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  phone?: string;
  email?: string;
  gstin?: string;
  pan?: string;
  website?: string;
}

const DEFAULT_SHOP: ShopDetails = {
  name: 'Jewellery Shop',
};

export function companyToShopDetails(settings: CompanySettings | null | undefined): ShopDetails {
  if (!settings) return DEFAULT_SHOP;
  return {
    name: settings.company_name?.trim() || DEFAULT_SHOP.name,
    logoUrl: settings.logo_url ?? null,
    address: settings.address ?? undefined,
    city: settings.city ?? undefined,
    state: settings.state ?? undefined,
    pincode: settings.pincode ?? undefined,
    phone: settings.phone ?? undefined,
    email: settings.email ?? undefined,
    gstin: settings.gstin ?? undefined,
    pan: settings.pan ?? undefined,
    website: settings.website ?? undefined,
  };
}

function shopAddressLine(shop: ShopDetails): string {
  return [shop.address, shop.city, shop.state, shop.pincode].filter(Boolean).join(', ');
}

// ===========================================================
// Display config + page size
// ===========================================================

export type PrintSize = 'A4' | 'A5';
export type A5Orientation = 'landscape' | 'portrait';

interface InvoiceDisplayConfig {
  show_logo: boolean;
  show_header: boolean;   // NEW
  show_footer: boolean;   // NEW
  show_huid: boolean;
  show_weight: boolean;
  show_making_charges: boolean;
  show_value_added_charges: boolean;
  invoice_footer: string | null;
  terms_and_conditions: string | null;
  print_size: PrintSize;
  a5_orientation: A5Orientation;
  purity_names: Record<string, string>;
  show_qr: boolean;
  qrs: { url: string | null; name: string }[]; // always 3 slots: left, center, right
}

const DEFAULT_INVOICE_SETTINGS: InvoiceDisplayConfig = {
  show_logo: true,
  show_header: true,   // NEW
  show_footer: true,   // NEW
  show_huid: true,
  show_weight: true,
  show_making_charges: true,
  show_value_added_charges: true,
  invoice_footer: null,
  terms_and_conditions: null,
  print_size: 'A4',
  a5_orientation: 'landscape',
  purity_names: {},
  show_qr: true,
  qrs: [],
};

interface PageSpec {
  key: 'a4' | 'a5l' | 'a5p';
  css: string;     // value for @page size
  width: number;   // PDF points
  height: number;
  wMm: number;     // paper width in mm
}

export function getPageSpec(size?: PrintSize | null, orient?: A5Orientation | null): PageSpec {
  if (size === 'A5') {
    return orient === 'portrait'
      ? { key: 'a5p', css: '148mm 210mm', width: 420, height: 595, wMm: 148 }
      : { key: 'a5l', css: '210mm 148mm', width: 595, height: 420, wMm: 210 };
  }
  return { key: 'a4', css: 'A4', width: 595, height: 842, wMm: 210 };
}

// The HTML carries its own page size (meta tag), so any code that turns the
// HTML into a PDF can read it back without extra parameters.
export function pdfSizeFromHtml(html: string): { width: number; height: number } {
  const m = /name="pdf-page-size"\s+content="(\d+)x(\d+)"/.exec(html);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 595, height: 842 };
}

export interface PrintOptions {
  showHeader?: boolean;
  showFooter?: boolean;
}

const DEFAULT_PRINT_OPTIONS: PrintOptions = {};

// ===========================================================
// Figures shared by the template
// ===========================================================

interface TaxRow {
  label: string;
  amount: number;
}

function taxAmountOf(invoice: InvoiceDetail, kind: 'CGST' | 'SGST' | 'IGST'): number {
  const names = kind === 'IGST' ? ['IGST', 'GST'] : [kind];
  const fromCharges = (invoice.charges ?? []).find((c) =>
    names.includes(String(c.charge_name ?? '').trim().toUpperCase())
  )?.amount;
  const fallback = (invoice as any)[`${kind.toLowerCase()}_total`];
  return round2(num(fromCharges ?? fallback));
}

// An invoice is a GST invoice only if tax was actually charged on it.
export function isGstInvoice(invoice: InvoiceDetail): boolean {
  const hasTaxCharge = (invoice.charges ?? []).some(
    (c) =>
      ['CGST', 'SGST', 'IGST', 'GST'].includes(String(c.charge_name ?? '').trim().toUpperCase()) &&
      num(c.amount) > 0
  );
  return hasTaxCharge || num(invoice.tax_amount) > 0;
}

export function slipFigures(invoice: InvoiceDetail) {
  const items = invoice.items ?? [];
  const qtyOf = (i: InvoiceItemDetail) => Number(i.quantity) || 1;

  const grossWeight = round3(items.reduce((s, i) => s + num(i.gross_weight) * qtyOf(i), 0));
  const netWeight = round3(items.reduce((s, i) => s + num(i.net_weight) * qtyOf(i), 0));
  const lessWeight = round3(grossWeight - netWeight);

  const rate =
    items.length > 0 && items.every((i) => i.metal_rate === items[0].metal_rate) ? num(items[0].metal_rate) : null;

  const making = round2(items.reduce((s, i) => s + num(i.making_charge_amount), 0));

  const lineTotals: Record<string, number> = {};
  const lineRates: Record<string, number | null> = {};
  for (const item of items) {
    const qty = qtyOf(item);
    for (const c of item.value_added_charges ?? []) {
      lineTotals[c.charge_name] = round2((lineTotals[c.charge_name] ?? 0) + num(c.amount) * qty);
      const r = c.calculation_type === 'percentage' ? num(c.value) : null;
      if (!(c.charge_name in lineRates)) lineRates[c.charge_name] = r;
      else if (lineRates[c.charge_name] !== r) lineRates[c.charge_name] = null;
    }
  }

  const vaAmount = lineTotals[VA_CHARGE] ?? 0;
  const vaRate = lineRates[VA_CHARGE] ?? null;
  const stone = lineTotals[STONE_CHARGE] ?? 0;
  const otherCharges = Object.entries(lineTotals)
    .filter(([name, amount]) => name !== VA_CHARGE && name !== STONE_CHARGE && amount > 0)
    .sort(([a], [b]) => a.localeCompare(b));

  const subtotal = round2(num(invoice.subtotal));

  const taxRows: TaxRow[] = [];
  const cgst = taxAmountOf(invoice, 'CGST');
  const sgst = taxAmountOf(invoice, 'SGST');
  const igst = taxAmountOf(invoice, 'IGST');
  if (cgst > 0 && sgst > 0) {
    taxRows.push({ label: withRate('CGST', cgst, subtotal), amount: cgst });
    taxRows.push({ label: withRate('SGST', sgst, subtotal), amount: sgst });
  } else if (igst > 0) {
    taxRows.push({ label: withRate('GST', igst, subtotal), amount: igst });
  } else {
    if (cgst > 0) taxRows.push({ label: withRate('CGST', cgst, subtotal), amount: cgst });
    if (sgst > 0) taxRows.push({ label: withRate('SGST', sgst, subtotal), amount: sgst });
  }
  if (taxRows.length === 0 && num(invoice.tax_amount) > 0) {
    taxRows.push({ label: 'GST', amount: round2(num(invoice.tax_amount)) });
  }
  const taxTotal = round2(taxRows.reduce((s, t) => s + t.amount, 0));

  const discount = round2(num(invoice.invoice_discount));
  const grossTotal = Math.round(subtotal + taxTotal);
  const grand = round2(num(invoice.grand_total));
  const roundOff = round2(grand - (subtotal + taxTotal - discount));

  const exchangeItems: ExchangeItemDetail[] = invoice.exchange_items ?? [];
  const exchangeTotal = round2(num(invoice.exchange_total));
  const exchangeNetWeight = round3(exchangeItems.reduce((s, e) => s + displayNetWeight(e), 0));

  const netBillAmount = round2(grand - exchangeTotal);

  return {
    grossWeight, netWeight, lessWeight, rate,
    making, vaAmount, vaRate, stone, otherCharges,
    subtotal, taxRows, taxTotal, discount, grossTotal, grand, roundOff,
    paid: round2(num(invoice.paid_amount)),
    balance: round2(num(invoice.balance_amount)),
    exchangeItems, exchangeTotal, exchangeNetWeight, netBillAmount,
  };
}

// ===========================================================
// Tax invoice (A4 / A5)
// ===========================================================

const PAY_MODES = [
  { id: 'cash', label: 'CASH' },
  { id: 'card', label: 'CARD' },
  { id: 'upi', label: 'UPI' },
  // { id: 'bank_transfer', label: 'NEFT' },
  // { id: 'cheque', label: 'CHEQUE' },
];

export function buildInvoiceHtml(
  invoice: InvoiceDetail,
  shop: ShopDetails = DEFAULT_SHOP,
  display: Partial<InvoiceDisplayConfig> = {},
  options: PrintOptions = DEFAULT_PRINT_OPTIONS
): string {
  const cfg = { ...DEFAULT_INVOICE_SETTINGS, ...display };
  const page = getPageSpec(cfg.print_size, cfg.a5_orientation);
  // Explicit option wins; otherwise follow Invoice Settings (default: show)
  const showHeader = options.showHeader ?? cfg.show_header !== false;
  const showFooter = options.showFooter ?? cfg.show_footer !== false;
  const f = slipFigures(invoice);
  const gst = isGstInvoice(invoice);
  // Prefer a time inside invoice_date; otherwise use the save timestamp
  const billedTime =
    fmtTime(invoice.invoice_date) || fmtTime((invoice as any).created_at);

  // Gross column only when at least one item's gross differs from its net
  const showGrossCol =
    cfg.show_weight &&
    (invoice.items ?? []).some((i) => Math.abs(num(i.gross_weight) - num(i.net_weight)) > 0.0005);

  const itemRows = (invoice.items ?? [])
    .map((item, idx) => {
      const qty = Number(item.quantity) || 1;
      const lines = item.value_added_charges ?? [];
      const rate = num(item.metal_rate);

      const stoneAmt = round2(
        lines.filter((c) => c.charge_name === STONE_CHARGE).reduce((s, c) => s + num(c.amount), 0) * qty
      );

      const vaLine = lines.find((c) => c.charge_name === VA_CHARGE);
      let vaPercent = 0;
      if (vaLine) {
        if (vaLine.calculation_type === 'percentage') {
          vaPercent = num(vaLine.value);
        } else {
          const metalValue = num(item.net_weight) * qty * rate;
          vaPercent = metalValue > 0 ? ((num(vaLine.amount) * qty) / metalValue) * 100 : 0;
        }
      }
      const taxable = round2(num(item.total) - num(item.tax_amount));

      // "Ring - 916": item name followed by its purity name
      const purityLabel = String(item.purity_name ?? '').trim();
      const nameText =
        purityLabel && !String(item.product_name ?? '').toLowerCase().includes(purityLabel.toLowerCase())
          ? `${item.product_name} - ${purityLabel}`
          : String(item.product_name ?? '');

      const huid = (item as any).huid as string | undefined;
      const huidLine = cfg.show_huid && huid ? `<div class="sub">HUID: ${esc(huid)}</div>` : '';

      const diamondHtml = cfg.show_value_added_charges
        ? lines
          .filter((c) => isDiamondCharge(c.charge_name) && num(c.amount) > 0)
          .map((c) => `<div class="sub dia">${esc(c.charge_name)} : ${plain(num(c.amount) * qty)}</div>`)
          .join('')
        : '';

      // QTY column is gone, so show quantity next to the name when it is more than 1
      const qtyText = qty > 1 ? ` × ${qty}` : '';

      return `
      <tr>
        <td class="c">${idx + 1}</td>
                <td class="desc">${esc(nameText)}${qtyText}${huidLine}${diamondHtml}</td>
                ${showGrossCol
          ? `<td class="c">${Math.abs(num(item.gross_weight) - num(item.net_weight)) > 0.0005 ? fixed3(num(item.gross_weight) * qty) : EMPTY_CELL}</td>`
          : ''}
        ${cfg.show_weight ? `<td class="c">${fixed3(num(item.net_weight) * qty)}</td>` : ''}
                ${cfg.show_value_added_charges ? `<td class="c">${vaPercent > 0 ? pctText(vaPercent) : EMPTY_CELL}</td>` : ''}
        <td class="c">${plain(rate)}</td>
        ${cfg.show_making_charges ? `<td class="c">${num(item.making_charge_amount) > 0 ? plain(item.making_charge_amount) : EMPTY_CELL}</td>` : ''}
        ${cfg.show_value_added_charges ? `<td class="c">${stoneAmt > 0 ? plain(stoneAmt) : EMPTY_CELL}</td>` : ''}
        <td class="r">${fixed2(taxable)}</td>
      </tr>`;
    })
    .join('');

  // Grid: NO | DESCRIPTION | NET WT | V.Addn | RATE/GM | MC | SC | AMOUNT
  const headWeight =
    (showGrossCol ? '<th>GWT</th>' : '') + (cfg.show_weight ? '<th>NWT</th>' : '');
  const headVa = cfg.show_value_added_charges ? '<th>VA</th>' : '';
  const headMc = cfg.show_making_charges ? '<th>MC</th>' : '';
  const headStone = cfg.show_value_added_charges ? '<th>SC</th>' : '';

  // Portrait A5 is narrow, so it gets a different column split.
  const portrait = page.key === 'a5p';
  const w = showGrossCol
    ? portrait
      ? { no: 5, desc: 20, gw: 9, wt: 9, va: 8, rate: 10, mc: 8, sc: 8, amt: 13 }
      : { no: 4, desc: 23, gw: 11, wt: 11, va: 8, rate: 10, mc: 9, sc: 8, amt: 16 }
    : portrait
      ? { no: 6, desc: 23, gw: 0, wt: 13, va: 10, rate: 11, mc: 10, sc: 9, amt: 18 }
      : { no: 5, desc: 31, gw: 0, wt: 12, va: 9, rate: 10, mc: 9, sc: 8, amt: 15 };

  const colGroupHtml = `
    <colgroup>
      <col style="width: ${w.no}%;" />
      <col style="width: ${w.desc}%;" />
            ${showGrossCol ? `<col style="width: ${w.gw}%;" />` : ''}
      ${cfg.show_weight ? `<col style="width: ${w.wt}%;" />` : ''}
      ${cfg.show_value_added_charges ? `<col style="width: ${w.va}%;" />` : ''}
      <col style="width: ${w.rate}%;" />
      ${cfg.show_making_charges ? `<col style="width: ${w.mc}%;" />` : ''}
      ${cfg.show_value_added_charges ? `<col style="width: ${w.sc}%;" />` : ''}
      <col style="width: ${w.amt}%;" />
    </colgroup>`;

  const purchaseBillNo =
    (invoice as any).exchange_bill_no ?? (f.exchangeItems[0] as any)?.purchase_bill_no ?? '';

  // Old gold table widths (6 columns). Portrait A5 gets a narrower split.
  const xw = portrait
    ? { desc: 26, pur: 12, wt: 15, old: 12, rate: 15, amt: 20 }
    : { desc: 30, pur: 12, wt: 14, old: 12, rate: 14, amt: 18 };

  const exchangeSection = f.exchangeItems.length > 0
    ? `
    <table class="items exchGrid">
      <colgroup>
        <col style="width: ${xw.desc}%;" />
        <col style="width: ${xw.pur}%;" />
        <col style="width: ${xw.wt}%;" />
        <col style="width: ${xw.old}%;" />
        <col style="width: ${xw.rate}%;" />
        <col style="width: ${xw.amt}%;" />
      </colgroup>
      <thead>
        <tr>
          <th colspan="6" class="purchaseLabel">
            OLD GOLD EXCHANGE ${purchaseBillNo ? `&nbsp;·&nbsp; Ref Bill No: ${esc(purchaseBillNo)}` : ''}
          </th>
        </tr>
        <tr>
          <th style="text-align: left; padding-left: 4px;">DESCRIPTION</th>
          <th>PURITY</th>
          <th>NET WT</th>
          <th>OLD %</th>
          <th>RATE</th>
          <th>AMOUNT</th>
        </tr>
      </thead>
      <tbody>
        ${f.exchangeItems
      .map((e) => {
        const x = e as any;
        const purityName = exchangePurityName(x, cfg.purity_names);
        const oldPct = exchangeOldPercent(x);
        return `
          <tr>
            <td class="desc">${esc(e.description || 'Old Gold')}</td>
            <td class="c">${purityName ? esc(purityName) : EMPTY_CELL}</td>
            <td class="c">${fixed3(displayNetWeight(e))}</td>
            <td class="c">${oldPct > 0 ? pctText(oldPct) : EMPTY_CELL}</td>
            <td class="c">${plain(e.rate_per_gram)}</td>
            <td class="r">${fixed2(e.amount)}</td>
          </tr>`;
      })
      .join('')}
        <tr class="exchTotalRow">
          <td colspan="2" class="r" style="font-weight: 700;">Exchange Total Weight:</td>
          <td class="c" style="font-weight: 700;">${fixed3(f.exchangeNetWeight)}</td>
          <td colspan="2" class="r" style="font-weight: 700;">Total:</td>
          <td class="r" style="font-weight: 700;">${fixed2(f.exchangeTotal)}</td>
        </tr>
      </tbody>
    </table>`
    : '';

  const addressLine = shopAddressLine(shop);
  const contactLine = [shop.phone ? `Ph: ${esc(shop.phone)}` : '', esc(shop.email ?? ''), esc(shop.website ?? '')]
    .filter(Boolean)
    .join(' &nbsp;·&nbsp; ');
  const regLine = [shop.gstin && gst ? `GSTIN: ${esc(shop.gstin)}` : '', shop.pan ? `PAN: ${esc(shop.pan)}` : '']
    .filter(Boolean)
    .join(' &nbsp;·&nbsp; ');

  const hasLogo = !!(cfg.show_logo && shop.logoUrl);
  const headerHtml = showHeader
    ? `
        <div class="hdr ${hasLogo ? '' : 'noLogo'}">
      ${hasLogo ? `<img class="logo" src="${esc(shop.logoUrl)}" />` : ''}
      <div class="hdrText">
        <div class="company">${esc(shop.name)}</div>
        ${addressLine ? `<div class="companyDetail">${esc(addressLine)}</div>` : ''}
        ${contactLine ? `<div class="companyDetail">${contactLine}</div>` : ''}
        
      </div>
    </div>`
    : `<div style="height:${LETTERHEAD_SPACE_PX}px"></div>`;

  // Thank-you box at the bottom. Uses the "Invoice Footer" text from Invoice
  // Settings if one is set, otherwise a default note with the shop name.
  const thanksText =
    (cfg.invoice_footer || '').trim() ||
    `Thank you for visiting`;

  // Hidden when printing on letterhead (header and footer = No), same as the header.
  // The spacer pushes the box to the bottom of the page.
  const qrSlots = [0, 1, 2].map((i) => cfg.qrs?.[i] ?? { url: null, name: '' });
  const hasQr = !!(cfg.show_qr && qrSlots.some((q) => q.url));
  const qrPos = ['left', 'center', 'right'];
  const qrHtml = hasQr
    ? `<div class="qrRow">${qrSlots
      .map(
        (q, i) => `
        <div class="qrCell ${qrPos[i]}">
          ${q.url ? `<img class="qr" src="${esc(q.url)}" />` : ''}
          ${q.url && q.name ? `<div class="qrName">${esc(q.name)}</div>` : ''}
        </div>`
      )
      .join('')}</div>`
    : '';

  // Spacer pushes QR + footer box to the bottom. QR sits above the footer box, on the left.
  // The QR still prints when the footer is off (letterhead paper).
  const footerHtml =
    showFooter || hasQr
      ? `<div class="grow"></div>${qrHtml}${showFooter ? `<div class="thanksBox">${esc(thanksText)}</div>` : ''}`
      : '';

  const rateEntries = Array.from(
    new Map((invoice.items ?? []).map((i) => [i.metal_name, num(i.metal_rate)])).entries()
  )
    .map(([name, rate]) => `${esc(metalAbbrev(name))} : ${plain(rate)}`)
    .join(' ');

  const totalsRows = [
    `<tr><td class="l"></td><td class="v dashTop">${fixed2(f.subtotal)}</td></tr>`,
    ...f.taxRows.map((t) => `<tr><td class="l">${esc(t.label)}</td><td class="v">${fixed2(t.amount)}</td></tr>`),
    f.discount > 0 ? `<tr><td class="l">Discount</td><td class="v">-${fixed2(f.discount)}</td></tr>` : '',
    Math.abs(f.roundOff) >= 0.005 ? `<tr><td class="l">Round Off</td><td class="v">${fixed2(f.roundOff)}</td></tr>` : '',
    `<tr class="grand"><td class="l">TOTAL</td><td class="v">${fixed2(f.grand)}</td></tr>`,
  ].join('');

  // ---------------------------------------------------------
  // Payment structure
  //   New total - old gold = net bill
  //   net bill - advance - chit fund = amount to pay
  //   amount to pay - received (cash/card/upi...) = balance due
  //
  // The balance is worked out from the saved payment rows, so invoices saved
  // with a wrong balance_amount column still print the right figures.
  // ---------------------------------------------------------
  const allSplits = (invoice.payment_splits ?? []).filter((s) => num(s.amount) > 0);
  const hasSplits = allSplits.length > 0;

  const isChit = (s: any) => s.mode === 'chit_fund';
  const isAdvance = (s: any) => s.mode === 'advance' || s.reference === 'Advance';
  const isPrepaid = (s: any) => isChit(s) || isAdvance(s);

  const advanceTotal = round2(
    allSplits.filter((s) => !isChit(s) && isAdvance(s)).reduce((t, s) => t + num(s.amount), 0)
  );
  const chitTotal = round2(allSplits.filter(isChit).reduce((t, s) => t + num(s.amount), 0));
  const prepaidTotal = round2(advanceTotal + chitTotal);

  // Money received at billing, per mode (cash / card / upi ...). Advance, chit
  // fund and the unpaid "credit" part are not counted here.
  const receivedByMode: Record<string, number> = {};
  for (const s of allSplits) {
    if (isPrepaid(s) || s.mode === 'credit') continue;
    receivedByMode[s.mode] = round2((receivedByMode[s.mode] ?? 0) + num(s.amount));
  }
  // Older invoices without split rows: one mode + paid_amount
  const legacyMode = (invoice as any).payment_mode ?? 'cash';
  if (!hasSplits && f.paid > 0) receivedByMode[legacyMode] = f.paid;

  const receivedTotal = round2(Object.values(receivedByMode).reduce((t, v) => t + v, 0));

  const customerGetsMoney = f.netBillAmount < 0;
  const amountToPay = customerGetsMoney ? 0 : round2(Math.max(0, f.netBillAmount - prepaidTotal));
  const balanceDue = customerGetsMoney ? 0 : round2(Math.max(0, amountToPay - receivedTotal));
  const payout = round2(Math.max(0, prepaidTotal - f.netBillAmount));
  // When the shop pays the customer, "receivedTotal" is really money PAID OUT.
  // Whatever is left of the payout is still due to the customer (pay later).
  const paidOut = customerGetsMoney ? receivedTotal : 0;
  const payoutDue = customerGetsMoney ? round2(Math.max(0, payout - paidOut)) : 0;

  const modeCells = PAY_MODES.map((m) => {
    const amt = receivedByMode[m.id] ?? 0;
    return `
      <div class="mode">
        <div class="modeLabel">${m.label} :</div>
        <div class="modeAmt">${amt > 0 ? fixed2(amt) : ''}</div>
      </div>`;
  }).join('');

  const sumRow = (label: string, value: string, cls = '') =>
    `<tr class="${cls}"><td class="l">${label}</td><td class="v">${value}</td></tr>`;

  // When the shop pays the customer: show the figures BEFORE the discount,
  // then the discount, then the amount actually paid.
  const nettBeforeDiscount = round2(f.netBillAmount + f.discount);
  const newTotalShown = customerGetsMoney ? round2(f.grand + f.discount) : f.grand;

  const summaryRows = customerGetsMoney
    ? [
      // Shop pays the customer: same order as the thermal bill
      sumRow('NEW TOTAL', fixed2(newTotalShown)),
      f.exchangeTotal > 0 ? sumRow('OLD GOLD TOTAL', `-${fixed2(f.exchangeTotal)}`) : '',
      sumRow('NETT (C.R)', fixed2(nettBeforeDiscount)),
      f.discount > 0 ? sumRow('DISCOUNT', fixed2(f.discount)) : '',
      f.discount < 0 ? sumRow('ADJUSTMENT', `-${fixed2(-f.discount)}`) : '',
      sumRow('FINAL PAY', fixed2(payout), 'strong'),
      paidOut > 0 ? sumRow('PAID TO CUSTOMER', fixed2(paidOut)) : '',
      payoutDue > 0 ? sumRow('DUE (PAY LATER)', fixed2(payoutDue), 'strong due') : '',
    ].join('')
    : [
      sumRow('NEW TOTAL', fixed2(f.grand)),
      f.exchangeTotal > 0 ? sumRow('OLD GOLD TOTAL', `-${fixed2(f.exchangeTotal)}`) : '',
      sumRow('NET BILL AMOUNT', fixed2(f.netBillAmount)),
      advanceTotal > 0 ? sumRow('ADVANCE', `-${fixed2(advanceTotal)}`) : '',
      chitTotal > 0 ? sumRow('CHIT FUND', `-${fixed2(chitTotal)}`) : '',
      prepaidTotal > 0 ? sumRow('AMOUNT TO PAY', fixed2(amountToPay)) : '',
      receivedTotal > 0 ? sumRow('RECEIVED AMOUNT', fixed2(receivedTotal)) : '',
      sumRow('BALANCE DUE', fixed2(balanceDue), balanceDue > 0 ? 'strong due' : 'strong'),
    ].join('');

  return `
  <html>
  <head>
    <meta charset="utf-8" />
    <meta name="pdf-page-size" content="${page.width}x${page.height}" />
    <style>
      @page { size: ${page.css}; margin: 0; }
      * { box-sizing: border-box; }
            html { margin: 0; padding: 0; }
            body { margin: 0; padding: 24px 36px; font-family: 'Times New Roman', Times, serif; font-size: 13px; color: #000; display: flex; flex-direction: column; min-height: 99vh; ${page.key === 'a4' ? '' : `width: ${page.wMm}mm; max-width: ${page.wMm}mm; overflow-x: hidden;`} }
      .grow { flex: 1 0 14px; }
                      .hdr { position: relative; display: flex; align-items: center; justify-content: center; border: 1.5px solid #000; padding: 8px 10px; margin-bottom: 10px; text-align: center; min-height: 80px; }
      .logo { position: absolute; left: 8px; top: 8px; width: 64px; height: 64px; object-fit: contain; }
      .hdrText { flex: 1; padding: 0 76px; }
      .hdr.noLogo .hdrText { padding: 0; }
      .company { font-size: 28px; font-weight: 700; line-height: 1.15; }
      .companyDetail { font-size: 12.5px; font-weight: 700; margin-top: 3px; line-height: 1.4; }
      .topBox { display: flex; border: 1.5px solid #000; }
      .cust { flex: 1.1; padding: 6px 10px; border-right: 1.5px solid #000; }
      .custName { font-weight: 700; font-size: 14px; }
      .meta { flex: 1; padding: 6px 10px; font-weight: 700; font-size: 13.5px; line-height: 1.35; }

      table.items { width: 100%; border-collapse: collapse; border: 1.5px solid #000; table-layout: fixed; }
      table.items th, table.items td { border: 1px solid #000; padding: 4px 2px; vertical-align: top; font-size: 12.5px; font-weight: 700; }
      table.items th { font-size: 12px; border-bottom: 1.5px solid #000; text-align: center; }

      table.items.exchGrid { margin-top: 10px; border: 1.5px solid #000; }
      .purchaseLabel { text-align: left; font-weight: 700; font-size: 13px; padding: 5px 6px !important; border-bottom: 1.5px solid #000 !important; background-color: #fcfcfc; }

      .c { text-align: center; white-space: nowrap; }
      .r { text-align: right; white-space: nowrap; padding-right: 4px; }
      .desc { text-align: left; padding-left: 4px; overflow-wrap: anywhere; word-break: break-word; }
      .bold { font-weight: 700; }
      .sub { font-size: 10px; margin-top: 1px; font-weight: normal; }
      .sub.dia { font-weight: 700; font-size: 10.5px; }

      .below { display: flex; justify-content: space-between; align-items: flex-start; margin-top: 8px; }
      .ng { font-size: 12px; font-weight: 700; padding-left: 55px; margin-top: 6px; }

      table.tot { width: 280px; border-collapse: collapse; }
      table.tot td { padding: 2px 0; font-size: 13px; }
      table.tot td.l { text-align: right; padding-right: 20px; font-weight: 700; }
      table.tot td.v { text-align: right; padding-right: 6px; width: 110px; font-weight: 700; }
      table.tot td.dashTop { border-top: 1.5px dashed #000; padding-top: 4px; }
      table.tot tr.grand td { font-weight: 700; padding-top: 4px; }

      .payDash { border-top: 1.5px dashed #000; margin-top: 36px; }
      .pay { display: flex; justify-content: space-between; align-items: flex-start; padding: 8px 0 0; }
      .modesBox { flex: 1; padding-right: 16px; }
      .payTitle { font-weight: 700; font-size: 12px; margin-bottom: 6px; text-decoration: underline; }
      .modes { display: flex; flex-wrap: wrap; gap: 10px 22px; }
      .modeLabel { font-weight: 700; font-size: 13px; }
      .modeAmt { font-weight: 700; margin-top: 12px; font-size: 13px; min-height: 14px; }
      table.sum { width: 300px; border-collapse: collapse; }
      table.sum td { padding: 2px 0; font-size: 13px; font-weight: 700; }
      table.sum td.l { text-align: left; padding-right: 12px; }
      table.sum td.v { text-align: right; padding-right: 4px; width: 110px; }
      table.sum tr.strong td { border-top: 1px solid #000; padding-top: 4px; font-size: 14px; }
      table.sum tr.due td { color: #b00020; }
      .terms { margin-top: 24px; font-size: 10.5px; border-top: 1px solid #999; padding-top: 8px; white-space: pre-line; }
      .footer { margin-top: 16px; font-size: 11px; text-align: center; border-top: 1px solid #999; padding-top: 10px; white-space: pre-line; }
                  .thanksBox { margin-top: 0; border: 1.5px solid #000; padding: 8px 12px; text-align: center; font-size: 13px; font-weight: 700; white-space: pre-line; page-break-inside: avoid; }
                        .qrRow { display: grid; grid-template-columns: 1fr 1fr 1fr; margin-bottom: 6px; page-break-inside: avoid; }
      .qrCell { display: flex; flex-direction: column; min-width: 0; }
      .qrCell.left   { align-items: flex-start; text-align: left; }
.qrCell.center { align-items: center;     text-align: center; }
.qrCell.right  { align-items: flex-end;   text-align: right; }
.qrName { font-size: 11px; font-weight: 700; margin-top: 3px; max-width: 100%; overflow-wrap: anywhere; }
.a5p .qrName, .a5l .qrName { font-size: 10px; }
      .qr { width: 90px; height: 90px; object-fit: contain; }
      .a5l .qr, .a5p .qr { width: 70px; height: 70px; }

      /* Never split a row / block across pages, repeat the header on a new page */
      table.items tr { page-break-inside: avoid; }
      table.items thead { display: table-header-group; }
      .below, .pay, .exchGrid { page-break-inside: avoid; }

      /* ---------- A5 landscape (210 x 148 mm) ----------
         Selectors use the class only (no "body.") so they also work on web,
         where the body is turned into a div. */
            .a5l { padding: 7mm 10mm; }
      .a5l table.items th, .a5l table.items td { font-size: 11.5px; padding: 3px 1px; }
      .a5l .company { font-size: 18px; }
            .a5l .hdr { padding: 6px 8px; margin-bottom: 8px; min-height: 66px; }
      .a5l .logo { left: 6px; top: 6px; width: 54px; height: 54px; }
      .a5l .hdrText { padding: 0 62px; }
      .a5l .payDash { margin-top: 16px; }
                  .a5l .thanksBox { padding: 5px 10px; font-size: 11.5px; }

      /* ---------- A5 portrait (148 x 210 mm) - narrower, smaller type ---------- */
      .a5p { padding: 16px 20px; font-size: 11px; }
            .a5p .hdr { padding: 6px 8px; margin-bottom: 8px; min-height: 66px; }
      .a5p .logo { left: 6px; top: 6px; width: 54px; height: 54px; margin: 0; }
      .a5p .hdrText { padding: 0 62px; }
      .a5p .company { font-size: 16px; }
      .a5p .companyDetail { font-size: 11.5px; }
      .a5p .custName { font-size: 12px; }
      .a5p .meta { font-size: 11px; }
      .a5p table.items th, .a5p table.items td { font-size: 10px; padding: 3px 1px; letter-spacing: -0.2px; }
      .a5p table.items th { font-size: 9px; }
      .a5p .c, .a5p .r { white-space: normal; }
      .a5p .sub { font-size: 8.5px; }
      .a5p .ng { padding-left: 20px; font-size: 10.5px; }
      .a5p table.tot { width: 220px; }
      .a5p table.sum { width: 230px; }
      .a5p table.tot td, .a5p table.sum td { font-size: 11px; }
      .a5p table.tot td.v, .a5p table.sum td.v { width: 85px; }
      .a5p .payDash { margin-top: 16px; }
      .a5p .modes { gap: 6px 12px; }
      .a5p .modeLabel, .a5p .modeAmt { font-size: 11px; }
      .a5p .modeAmt { margin-top: 6px; }
             .a5p .thanksBox { padding: 5px 8px; font-size: 10.5px; }

      /* Never let text spill out of a cell */
      table.items td, table.items th { overflow-wrap: anywhere; word-break: break-word; }
    </style>
  </head>
  <body class="${page.key}">
    ${headerHtml}

    <div class="topBox">
      <div class="cust">
        <div class="custName">Mr./Ms.${esc(invoice.customer_name)}</div>
        ${invoice.customer_mobile ? `<div>${esc(invoice.customer_mobile)}</div>` : ''}
        ${invoice.customer_address ? `<div>${esc(invoice.customer_address)}</div>` : ''}
        ${invoice.customer_gstin && gst ? `<div>GSTIN: ${esc(invoice.customer_gstin)}</div>` : ''}
      </div>
      <div class="meta">
  ${gst ? `<div>SALES &nbsp;Bill No : ${esc(invoice.invoice_number)}</div>` : ''}
  <div>Date : ${fmtDate(invoice.invoice_date)}${billedTime ? ` &nbsp;${billedTime}` : ''}</div>
</div>
    </div>

    <table class="items">
      ${colGroupHtml}
      <thead>
        <tr>
          <th>NO</th>
          <th style="text-align:left; padding-left: 4px;">DESCRIPTION</th>
          ${headWeight}${headVa}<th>RATE/GM</th>${headMc}${headStone}
          <th>AMOUNT</th>
        </tr>
      </thead>
      <tbody>${itemRows}</tbody>
    </table>

    <div class="below">
      <div class="ng">${cfg.show_weight ? `NG-${fixed3(f.netWeight)} gms` : ''}</div>
      <table class="tot">${totalsRows}</table>
    </div>

    ${exchangeSection}

    <div class="payDash"></div>
    <div class="pay">
      <div class="modesBox">
      <div class="payTitle">${customerGetsMoney ? 'PAID TO CUSTOMER' : 'PAYMENT RECEIVED'}</div>
        <div class="modes">${modeCells}</div>
      </div>
      <table class="sum">${summaryRows}</table>
    </div>

     ${footerHtml}

  </body>
  </html>`;
}

// ===========================================================
// End-to-end: fetch fresh data → build HTML → render PDF → share
// ===========================================================

async function urlToDataUri(url: string | null): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return url;
    const blob = await res.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch {
    return url; // fall back to the normal URL
  }
}


async function loadInvoiceHtml(
  invoiceId: string,
  options: PrintOptions
): Promise<{ html: string; invoiceNumber: string }> {
  const [invoice, companySettings, invoiceSettings, purityNames] = await Promise.all([
    getInvoiceById(invoiceId),
    getCompanySettings(),
    getInvoiceSettings().catch(() => null),
    loadPurityNameMap(),
  ]);

  const shop = companyToShopDetails(companySettings);

  const display = {
    ...(invoiceSettings
      ? {
        show_logo: invoiceSettings.show_logo,
        show_header: invoiceSettings.show_header ?? true,   // NEW
        show_footer: invoiceSettings.show_footer ?? true,   // NEW
        show_huid: invoiceSettings.show_huid,
        show_weight: invoiceSettings.show_weight,
        show_making_charges: invoiceSettings.show_making_charges,
        show_value_added_charges: invoiceSettings.show_value_added_charges,
        invoice_footer: invoiceSettings.invoice_footer,
        terms_and_conditions: invoiceSettings.terms_and_conditions,
        print_size: invoiceSettings.print_size ?? 'A4',
        a5_orientation: invoiceSettings.a5_orientation ?? 'landscape',
        show_qr: invoiceSettings.show_qr ?? true,
        qrs: [
          { url: invoiceSettings.qr_image_url ?? null, name: invoiceSettings.qr_name ?? '' },
          { url: invoiceSettings.qr_image_url_2 ?? null, name: invoiceSettings.qr_name_2 ?? '' },
          { url: invoiceSettings.qr_image_url_3 ?? null, name: invoiceSettings.qr_name_3 ?? '' },
        ],
      }
      : {}),
    purity_names: purityNames,
  };

  if (Array.isArray((display as any).qrs)) {
    (display as any).qrs = await Promise.all(
      (display as any).qrs.map(async (q: { url: string | null; name: string }) => ({
        ...q,
        url: await urlToDataUri(q.url),
      }))
    );
  }

  const html = buildInvoiceHtml(invoice, shop, display, options);

  return { html, invoiceNumber: invoice.invoice_number };
}

async function renderPdf(html: string): Promise<{ uri: string; base64: string | null }> {
  const Print = await import('expo-print');
  const { width, height } = pdfSizeFromHtml(html);
  const { uri, base64 } = await Print.printToFileAsync({ html, base64: true, width, height });
  return { uri, base64: base64 ?? null };
}

export async function generateInvoicePdf(
  invoiceId: string,
  _variant: 'a4' = 'a4',
  options: PrintOptions = DEFAULT_PRINT_OPTIONS
): Promise<{ uri: string }> {
  const { html } = await loadInvoiceHtml(invoiceId, options);
  const { uri } = await renderPdf(html);
  return { uri };
}

function getFileSystem(): any {
  try {
    return require('expo-file-system/legacy');
  } catch {
    return require('expo-file-system');
  }
}

async function writeBase64ToDest(base64: string, fileName: string): Promise<string> {
  const FS = getFileSystem();
  const dir: string | undefined = FS.documentDirectory ?? FS.cacheDirectory;
  if (!dir) throw new Error('No writable directory available.');
  const dest = `${dir}${fileName}`;
  try {
    await FS.deleteAsync(dest, { idempotent: true });
  } catch { }
  await FS.writeAsStringAsync(dest, base64, { encoding: FS.EncodingType.Base64 });
  return dest;
}

export async function sharePdfFromHtml(
  html: string,
  fileBaseName: string,
  _variant: 'a4' = 'a4'
): Promise<void> {
  const safeName = fileBaseName.replace(/[^\w.-]+/g, '_') || 'invoice';

  try {
    const { uri, base64 } = await renderPdf(html);

    const shareUri = base64
      ? await writeBase64ToDest(base64, `${safeName}.pdf`)
      : uri;

    const Sharing = await import('expo-sharing');
    const available = await Sharing.isAvailableAsync();
    if (!available) throw new Error('Sharing is not available on this device.');

    await Sharing.shareAsync(shareUri, {
      mimeType: 'application/pdf',
      dialogTitle: `Invoice ${fileBaseName}`,
      UTI: 'com.adobe.pdf',
    });
  } catch (e) {
    console.warn('PDF share failed, falling back to the print dialog', e);
    await printHtml(html);
  }
}

let lastPrintStart = 0;

// 'share' = open the share sheet with the exact-size PDF (default, no crash).
// 'html'  = old system print dialog from the HTML (does not use the PDF file).
// const ANDROID_PRINT_MODE: 'share' | 'html' = 'share';

// Keeps the most recent rendered PDF so the print tap doesn't re-render it.
let lastPdfHtml: string | null = null;
let lastPdfPromise: Promise<string> | null = null;

export function prepareHtmlPdf(html: string): Promise<string> {
  if (lastPdfHtml === html && lastPdfPromise) return lastPdfPromise;
  lastPdfHtml = html;
  const { width, height } = pdfSizeFromHtml(html);
  const p = import('expo-print')
    .then((Print) => Print.printToFileAsync({ html, width, height }))
    .then((r) => r.uri);
  lastPdfPromise = p;
  p.catch(() => {
    if (lastPdfPromise === p) { lastPdfHtml = null; lastPdfPromise = null; }
  });
  return p;
}

export async function printHtml(html: string, _variant: 'a4' = 'a4'): Promise<void> {
  // ---------------- Native (Android / iOS) ----------------
  if (Platform.OS !== 'web') {
    // Ignore only quick double taps, never block forever
    const now = Date.now();
    if (now - lastPrintStart < 3000) return;
    lastPrintStart = now;

    const Print = await import('expo-print');

    try {
      if (Platform.OS === 'ios') {
        // iOS can print the exact-size PDF file
        const uri = await prepareHtmlPdf(html);
        await Print.printAsync({ uri });
      } else {
        // Android: open the system print dialog straight from the HTML.
        // (printAsync with a PDF uri crashes on Android.)
        await Print.printAsync({ html });
      }
    } catch (e: any) {
      // A print dialog is already open: ignore the extra tap
      if (String(e?.message ?? '').includes('already in progress')) return;
      throw e;
    }
    return;
  }

  // ---------------- Web ----------------
  const doc = (globalThis as any).document;
  if (!doc) throw new Error('Printing is not available here.');

  const { width: ptW } = pdfSizeFromHtml(html);
  const pxW = Math.round((ptW * 96) / 72); // A4 = 794, A5 landscape = 794, A5 portrait = 560

  await new Promise<void>((resolve, reject) => {
    const iframe = doc.createElement('iframe');
    // Real page width (not 0x0) so the layout is calculated correctly before printing.
    iframe.style.cssText = `position:fixed;left:-10000px;top:0;width:${pxW}px;height:1200px;border:0;visibility:hidden;`;
    const cleanup = () => setTimeout(() => iframe.remove(), 1000);

    iframe.onload = () => {
      try {
        const win = iframe.contentWindow;
        win.focus();
        win.onafterprint = cleanup;
        win.print();
        resolve();
      } catch (e) {
        cleanup();
        reject(e);
      }
    };

    iframe.srcdoc = html;
    doc.body.appendChild(iframe);
  });
}

export async function shareInvoicePdf(
  invoiceId: string,
  _variant: 'a4' = 'a4',
  options: PrintOptions = DEFAULT_PRINT_OPTIONS
): Promise<void> {
  const { html, invoiceNumber } = await loadInvoiceHtml(invoiceId, options);

  if (Platform.OS === 'web') {
    await printHtml(html);
    return;
  }

  await sharePdfFromHtml(html, invoiceNumber);
}

export async function printInvoice(
  invoiceId: string,
  _variant: 'a4' = 'a4',
  options: PrintOptions = DEFAULT_PRINT_OPTIONS
): Promise<void> {
  const { html } = await loadInvoiceHtml(invoiceId, options);
  await printHtml(html);
}

// Label printing (100mm x 15mm) — unrelated to the invoice slips, kept as is.
export async function printLabelsNative(html: string) {
  const Print = await import('expo-print');
  // 100mm x 15mm in PDF points (1mm = 2.8346pt)
  const { uri } = await Print.printToFileAsync({ html, width: 284, height: 43 });
  const Sharing = await import('expo-sharing');
  await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf' });
}