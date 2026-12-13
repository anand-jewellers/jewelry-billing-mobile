// src/lib/api/reports.ts
//
// Sales report (dashboard) + Full Report (INV + REP + ORD + CP) in one file.
//
// FULL REPORT PERFORMANCE / SCALE
//  - Everything is fetched in ONE parallel round.
//  - The dashboard's already-loaded sales report is reused (`prefetched`).
//  - `.in('invoice_id', ids)` is split into chunks, so the request URL never
//    gets too long when a range has hundreds of bills.
//  - Range queries are paged (Supabase returns max 1000 rows per request),
//    so large ranges are no longer silently cut off.
//  - repair_orders is queried once and split in memory.

import { supabase } from '../supabaseClient';
import type { DateFilterValue } from '../../components/ui/DateFilter';
import type { PaymentMode } from '../../types/invoices';
import { displayNetWeight } from '../exchangeGold';

// ===========================================================================
// PART 1: SALES REPORT (dashboard)
// ===========================================================================

export interface ReportRange {
  fromDate: string;
  toDate: string;
  label: string;
}

function toYMD(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function resolveRange(value: DateFilterValue): ReportRange {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  switch (value.mode) {
    case 'today':
      return { fromDate: toYMD(today), toDate: toYMD(today), label: 'Today' };
    case 'week': {
      const day = today.getDay();
      const diffToMonday = (day + 6) % 7;
      const start = new Date(today);
      start.setDate(today.getDate() - diffToMonday);
      return { fromDate: toYMD(start), toDate: toYMD(today), label: 'This Week' };
    }
    case 'month': {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      return { fromDate: toYMD(start), toDate: toYMD(today), label: 'This Month' };
    }
    case 'particular': {
      const d = value.date ?? today;
      return { fromDate: toYMD(d), toDate: toYMD(d), label: `Date: ${toYMD(d)}` };
    }
    case 'custom': {
      const start = value.startDate ?? today;
      const end = value.endDate ?? start;
      return { fromDate: toYMD(start), toDate: toYMD(end), label: `${toYMD(start)} to ${toYMD(end)}` };
    }
  }
}

/** Amount paid on one bill in one payment mode. */
export interface PayPart {
  mode: string;   // raw key: 'cash', 'upi', ...
  label: string;  // 'Cash', 'UPI', ...
  amount: number;
}

export interface ReportInvoiceRow {
  id: string;
  invoice_number: string;
  invoice_date: string;
  created_at?: string | null; // time the bill was saved (used for the billed time)
  grand_total: number;
  paid_amount: number;
  balance_amount: number;
  discount_amount: number;
  payment_status: string;
  payment_mode: PaymentMode;
  status: string;
  customer_name: string;
  product_codes: string[];
  payment_summary: string; // e.g. "Cash", or "Cash + UPI" for split bills
  payment_parts: PayPart[]; // per-mode amounts actually paid on this bill
}

export interface PaymentBreakdownSlice {
  mode: string;
  label: string;
  amount: number;
  color: string;
}

export interface ReportSummary {
  range: ReportRange;
  totalSales: number;
  totalInvoices: number;
  totalCollected: number;
  totalDiscount: number;   // replaces totalPending
  invoices: ReportInvoiceRow[];
  paymentBreakdown: PaymentBreakdownSlice[];
}

// Fixed label + color per payment mode so the chart stays visually consistent
// across every date range instead of colors shuffling as data changes.
const PAYMENT_MODE_META: Record<string, { label: string; color: string }> = {
  cash: { label: 'Cash', color: '#1E8E3E' },
  upi: { label: 'UPI', color: '#7C3AED' },
  card: { label: 'Card', color: '#2563EB' },
  bank_transfer: { label: 'Bank Transfer', color: '#EA8C00' },
  cheque: { label: 'Cheque', color: '#6B7280' },
};

interface SplitRow {
  invoice_id: string;
  payment_mode: string;
  amount: number;
}

// Only these invoice statuses count in reports.
export const REPORT_INVOICE_STATUSES = ['unpaid', 'partially_paid', 'paid'];

export async function getSalesReport(range: ReportRange): Promise<ReportSummary> {
  const { data, error } = await supabase
    .from('invoices')
    .select(
      'id, invoice_number, invoice_date, created_at, grand_total, paid_amount, balance_amount, invoice_discount, payment_status, payment_mode, status, customer:customers(name), invoice_items(product_code, discount)'
    )
    .in('status', REPORT_INVOICE_STATUSES)   // final bills only
    .is('cancelled_at', null)                // skip cancelled / deleted bills
    .gte('invoice_date', range.fromDate)
    .lte('invoice_date', range.toDate)
    .order('invoice_date', { ascending: false });

  if (error) throw error;

  const invoices: ReportInvoiceRow[] = (data ?? []).map((row: any) => ({
    id: row.id,
    invoice_number: row.invoice_number,
    invoice_date: row.invoice_date,
    created_at: row.created_at ?? null,
    grand_total: row.grand_total ?? 0,
    paid_amount: row.paid_amount ?? 0,
    balance_amount: row.balance_amount ?? 0,
    discount_amount:
      (row.invoice_discount ?? 0) +
      (row.invoice_items ?? []).reduce((s: number, item: any) => s + (item.discount ?? 0), 0),
    payment_status: row.payment_status,
    payment_mode: (row.payment_mode ?? 'cash') as PaymentMode,
    status: row.status,
    customer_name: row.customer?.name ?? 'Walk-in Customer',
    product_codes: (row.invoice_items ?? [])
      .map((item: any) => item.product_code)
      .filter(Boolean),
    payment_summary: '',
    payment_parts: [],
  }));

  // For invoices paid across multiple modes, invoices.payment_mode is just
  // the literal marker 'split' (see derivePaymentMode in api/invoices.ts) —
  // meaningless for a per-mode chart. The real breakdown lives in
  // invoice_payment_splits, keyed by invoice_id (same table getInvoiceById
  // reads). Fetch every split row for invoices in this range in one batch,
  // then use those rows wherever they exist; an invoice with no split rows
  // (a genuine single-mode payment, or legacy data predating the splits
  // table) falls back to its own payment_mode/paid_amount exactly as before.
  const invoiceIds = invoices.map((inv) => inv.id);
  const splitsByInvoice = new Map<string, SplitRow[]>();

  if (invoiceIds.length) {
    const { data: splitRows, error: splitsErr } = await supabase
      .from('invoice_payment_splits')
      .select('invoice_id, payment_mode, amount')
      .in('invoice_id', invoiceIds);

    if (splitsErr) {
      // Table may not exist yet on older DBs — degrade to "no splits" rather
      // than breaking the whole dashboard.
      console.warn('[getSalesReport] invoice_payment_splits not available:', splitsErr);
    } else {
      for (const row of (splitRows ?? []) as SplitRow[]) {
        const list = splitsByInvoice.get(row.invoice_id) ?? [];
        list.push(row);
        splitsByInvoice.set(row.invoice_id, list);
      }
    }
  }

  const modeLabel = (m: string) => PAYMENT_MODE_META[m]?.label ?? m;
  for (const inv of invoices) {
    const splits = (splitsByInvoice.get(inv.id) ?? []).filter((s) => s.amount > 0);

    if (splits.length) {
      // add up rows of the same mode (e.g. two cash rows -> one Cash amount)
      const byMode = new Map<string, number>();
      for (const s of splits) byMode.set(s.payment_mode, (byMode.get(s.payment_mode) ?? 0) + s.amount);
      inv.payment_parts = Array.from(byMode.entries()).map(([mode, amount]) => ({
        mode,
        label: modeLabel(mode),
        amount,
      }));
    } else if (inv.paid_amount > 0) {
      inv.payment_parts = [{ mode: inv.payment_mode, label: modeLabel(inv.payment_mode), amount: inv.paid_amount }];
    }

    inv.payment_summary = inv.payment_parts.length
      ? inv.payment_parts.map((p) => p.label).join(' + ')
      : modeLabel(inv.payment_mode);
  }

  // Sum *collected* amount per payment method — this is what a "how much
  // cash/UPI/card did we actually take in" chart should reflect, not
  // grand_total (which could include an unpaid balance).
  const totalsByMode = new Map<string, number>();
  for (const inv of invoices) {
    const splits = splitsByInvoice.get(inv.id);
    if (splits && splits.length) {
      for (const s of splits) {
        if (!s.amount || s.amount <= 0) continue;
        const prev = totalsByMode.get(s.payment_mode) ?? 0;
        totalsByMode.set(s.payment_mode, prev + s.amount);
      }
    } else {
      const prev = totalsByMode.get(inv.payment_mode) ?? 0;
      totalsByMode.set(inv.payment_mode, prev + inv.paid_amount);
    }
  }

  const paymentBreakdown: PaymentBreakdownSlice[] = Array.from(totalsByMode.entries())
    .filter(([, amount]) => amount > 0)
    .map(([mode, amount]) => ({
      mode,
      label: PAYMENT_MODE_META[mode]?.label ?? mode,
      amount,
      color: PAYMENT_MODE_META[mode]?.color ?? '#999999',
    }))
    .sort((a, b) => b.amount - a.amount);

  return {
    range,
    totalSales: invoices.reduce((s, r) => s + r.grand_total, 0),
    totalInvoices: invoices.length,
    totalCollected: invoices.reduce((s, r) => s + r.paid_amount, 0),
    totalDiscount: invoices.reduce((s, r) => s + r.discount_amount, 0),
    invoices,
    paymentBreakdown,
  };
}

function rangeToIso(range: ReportRange) {
  return {
    fromIso: new Date(`${range.fromDate}T00:00:00`).toISOString(),
    toIso: new Date(`${range.toDate}T23:59:59.999`).toISOString(),
  };
}

// Same rule as the Full Report PDF: a repair counts if it was received
// OR delivered inside the range, so the dashboard and the PDF always agree.
export async function countRepairsInRange(range: ReportRange): Promise<number> {
  const { fromIso, toIso } = rangeToIso(range);
  const { count, error } = await supabase
    .from('repair_orders')
    .select('id', { count: 'exact', head: true })
    .or(
      `and(created_at.gte.${fromIso},created_at.lte.${toIso}),` +
      `and(delivered_at.gte.${fromIso},delivered_at.lte.${toIso})`
    );
  if (error) throw error;
  return count ?? 0;
}

export async function countOrdersInRange(range: ReportRange): Promise<number> {
  const { fromIso, toIso } = rangeToIso(range);
  const { count, error } = await supabase
    .from('customer_orders')
    .select('id', { count: 'exact', head: true })
    .gte('created_at', fromIso)
    .lte('created_at', toIso);
  if (error) throw error;
  return count ?? 0;
}

// Customers added (created) inside the selected range.
export async function countCustomersInRange(range: ReportRange): Promise<number> {
  const { fromIso, toIso } = rangeToIso(range);
  const { count, error } = await supabase
    .from('customers')
    .select('id', { count: 'exact', head: true })
    .gte('created_at', fromIso)
    .lte('created_at', toIso);
  if (error) throw error;
  return count ?? 0;
}

// ===========================================================================
// PART 2: FULL REPORT (INV + REP + ORD + CP as one flat list of rows)
// ===========================================================================

export type LineKind = 'inv' | 'rep' | 'ord' | 'cp';

export interface ReportLine {
  kind: LineKind;
  billNo: string;
  time: string;        // billed time like "02:23 PM" ('' = none)
  date: string;        // ISO or YYYY-MM-DD (sorting)
  customer: string;
  metal: string;
  product: string;
  weight: string;      // already formatted ('' = none)
  weightNum: number;   // numeric WT, used for the totals
  loc: string;         // remarks
  oldMetal: string;
  oldWeight: string;
  oldWeightNum: number; // numeric Old WT, used for the totals
  paid: number | null; // null = no amount on this row (multi-item bills)
  flow: 'in' | 'out';  // in = received from customer, out = paid to customer
  firstOfBill: boolean;
  payMode: string;     // payment method of the amount in `paid` ('' = none)
  payParts: PayPart[]; // per-mode amounts for the `paid` value ([] = none)
}

export interface FullReport {
  range: ReportRange;
  lines: ReportLine[];
  totals: {
    invoiceCount: number;
    repairCount: number;
    orderCount: number;
    purchaseCount: number;
    invoiceSales: number;
    invoiceReceived: number;
    repairReceived: number;
    orderReceived: number;
    totalReceived: number;
    purchasePaidOut: number;
    invoicePayout: number; // money paid to customers on bills where old gold > new bill
    netCash: number;
  };
}

const num = (v: any) => Number(v) || 0;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
// 2.500 -> "2.5 g", 10 -> "10 g", 4.22 -> "4.22 g"
const plainNum = (n: number) => String(Number(n.toFixed(3)));
const w3 = (n: number) => `${plainNum(n)} g`;

/** "02:23 PM" in the device's local time. '' for date-only or invalid values. */
function fmtTime12(value?: string | null): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  let h = d.getHours();
  const m = String(d.getMinutes()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${m} ${ampm}`;
}

/** "CP-2026..." stays as is; "1023" becomes "REP-1023". */
function billLabel(prefix: string, no: unknown): string {
  const s = String(no ?? '').trim();
  if (!prefix) return s;
  if (!s) return prefix;
  return s.toUpperCase().startsWith(prefix + '-') ? s : `${prefix}-${s}`;
}

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k) ?? [];
    list.push(r);
    m.set(k, list);
  }
  return m;
}

const REMARK_KEYS = ['remarks', 'remark', 'notes', 'note', 'narration', 'comments'];
const EXCHANGE_TABLE = 'invoice_exchange_items';
// in case the old-gold items are stored as JSON on the invoice row itself
const EXCHANGE_JSON_KEYS = ['exchange_items', 'old_items', 'exchange_gold', 'old_gold_items', 'exchange'];

function pickText(row: any, keys: string[]): string {
  for (const k of keys) {
    const v = row?.[k];
    if (v != null && String(v).trim()) return String(v).trim();
  }
  return '';
}

const MODE_LABELS: Record<string, string> = {
  cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank Transfer', cheque: 'Cheque',
};
const modeText = (v: unknown) => {
  const s = String(v ?? '').trim();
  return s ? (MODE_LABELS[s.toLowerCase()] ?? s) : '';
};

/** One payment mode + amount as a PayPart list ([] when there is no amount). */
const singlePart = (rawMode: unknown, amount: number): PayPart[] => {
  if (amount <= 0) return [];
  const raw = String(rawMode ?? '').trim();
  return [{ mode: raw.toLowerCase() || 'unknown', label: modeText(raw) || 'Not specified', amount }];
};

// ---------------------------------------------------------------------------
// Old metal (gold / silver) for exchange rows
//
// Exchange rows are saved with a purity_id but no metal name, so the metal is
// looked up from purities -> metals. Without this every old item was labelled
// "Old gold" and silver was counted as gold.
// ---------------------------------------------------------------------------
interface PurityMeta {
  name: string;
  metal: string;
}

async function loadPurityMeta(): Promise<Map<string, PurityMeta>> {
  const map = new Map<string, PurityMeta>();
  try {
    const [pur, met] = await Promise.all([
      supabase.from('purities').select('*'),
      supabase.from('metals').select('id, name'),
    ]);
    if (pur.error) throw pur.error;
    if (met.error) throw met.error;
    const metalName = new Map((met.data ?? []).map((m: any) => [m.id, String(m.name ?? '')]));
    for (const p of (pur.data ?? []) as any[]) {
      map.set(p.id, { name: String(p.name ?? ''), metal: metalName.get(p.metal_id) ?? '' });
    }
  } catch (e) {
    console.warn('[fullReport] purity lookup failed', e);
  }
  return map;
}

function oldMetalLabel(ex: any, purities: Map<string, PurityMeta>): string {
  const meta = ex?.purity_id ? purities.get(ex.purity_id) : undefined;
  const purity =
    pickText(ex, ['purity_name', 'purity_label', 'purity', 'claimed_purity']) || meta?.name || '';
  let metal = pickText(ex, ['metal_name', 'metal', 'metal_type']) || meta?.metal || '';
  // last resort: the description / purity text says "silver"
  if (!metal && /silver/i.test(`${ex?.description ?? ''} ${purity}`)) metal = 'Silver';
  // don't print "Silver Silver 925"
  if (metal && purity.toLowerCase().includes(metal.toLowerCase())) metal = '';
  return `${metal} ${purity}`.trim() || 'Old gold';
}

function oldWeightValue(ex: any): number {
  const gross = num(ex?.gross_weight ?? ex?.weight);
  if (gross > 0) {
    return displayNetWeight({ gross_weight: gross, stone_weight: num(ex?.stone_weight) });
  }
  return num(ex?.net_weight);
}

// ---------------------------------------------------------------------------
// Query helpers for large ranges
// ---------------------------------------------------------------------------
const IN_CHUNK = 60;       // ids per .in() request (keeps the URL short)
const IN_CONCURRENCY = 6;  // chunk requests running at the same time
const PAGE_SIZE = 1000;    // Supabase max rows per request

/** Run `fn` over `items` with at most `limit` running at once, keep order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => PromiseLike<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** select * from table where column in (ids), in chunks. Never throws: returns the error. */
async function selectInChunks(
  table: string,
  column: string,
  ids: string[]
): Promise<{ data: any[]; error: { message: string } | null }> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) chunks.push(ids.slice(i, i + IN_CHUNK));

  const results = await mapLimit<string[], { data: any[] | null; error: { message: string } | null }>(
    chunks,
    IN_CONCURRENCY,
    (c) => supabase.from(table).select('*').in(column, c) as unknown as PromiseLike<{
      data: any[] | null;
      error: { message: string } | null;
    }>
  );
  const failed = results.find((r) => r.error);
  return {
    data: results.flatMap((r) => r.data ?? []),
    error: failed?.error ? { message: failed.error.message } : null,
  };
}

/** Fetch every page of a range query (Supabase caps one response at 1000 rows). */
async function fetchAllPages(
  build: (from: number, to: number) => PromiseLike<any>
): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const res: { data: any[] | null; error: any } = await build(from, from + PAGE_SIZE - 1);
    if (res.error) throw res.error;
    const rows = res.data ?? [];
    out.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Invoice details (items + remarks + old-gold rows)
// ---------------------------------------------------------------------------
interface InvoiceDetails {
  itemsByInv: Map<string, any[]>;
  exchByInv: Map<string, any[]>;
  remarksByInv: Map<string, string>;
  exchTotalByInv: Map<string, number>;
}

async function fetchInvoiceDetails(invoiceIds: string[]): Promise<InvoiceDetails> {
  let itemsByInv = new Map<string, any[]>();
  const exchByInv = new Map<string, any[]>();
  const remarksByInv = new Map<string, string>();
  const exchTotalByInv = new Map<string, number>();

  if (!invoiceIds.length) return { itemsByInv, exchByInv, remarksByInv, exchTotalByInv };

  const [items, invRows, exchRows] = await Promise.all([
    selectInChunks('invoice_items', 'invoice_id', invoiceIds),
    selectInChunks('invoices', 'id', invoiceIds),
    selectInChunks(EXCHANGE_TABLE, 'invoice_id', invoiceIds),
  ]);

  if (items.error) console.warn('[fullReport] invoice_items failed', items.error.message);
  itemsByInv = groupBy(items.data, (r: any) => r.invoice_id);

  // Invoice-level remarks, and old-gold items if stored as JSON on the invoice
  if (invRows.error) console.warn('[fullReport] invoices failed', invRows.error.message);
  for (const r of invRows.data) {
    remarksByInv.set(r.id, pickText(r, REMARK_KEYS));
    exchTotalByInv.set(r.id, num(r.exchange_total));
    for (const k of EXCHANGE_JSON_KEYS) {
      if (Array.isArray(r[k]) && r[k].length) {
        exchByInv.set(r.id, r[k]);
        break;
      }
    }
  }

  // Old-gold rows from their own table (JSON on the invoice wins if present)
  if (exchRows.error) console.warn(`[fullReport] ${EXCHANGE_TABLE} failed`, exchRows.error.message);
  groupBy(exchRows.data, (r: any) => r.invoice_id).forEach((rows, id) => {
    if (!exchByInv.has(id)) exchByInv.set(id, rows);
  });

  return { itemsByInv, exchByInv, remarksByInv, exchTotalByInv };
}

/**
 * @param range      date range of the report
 * @param prefetched the sales report the dashboard already loaded for the SAME range
 *                   (skips one full re-fetch). Optional.
 */
export async function getFullReport(range: ReportRange, prefetched?: ReportSummary): Promise<FullReport> {
  const fromIso = new Date(`${range.fromDate}T00:00:00`).toISOString();
  const toIso = new Date(`${range.toDate}T23:59:59.999`).toISOString();
  const fromMs = new Date(fromIso).getTime();
  const toMs = new Date(toIso).getTime();
  const inRange = (v: unknown): boolean => {
    if (!v) return false;
    const t = new Date(String(v)).getTime();
    return t >= fromMs && t <= toMs;
  };

  const lines: ReportLine[] = [];

  // ------------------------------------------------------------------
  // ONE parallel round. Invoice details start as soon as the invoice ids
  // are known (instantly when `prefetched` is given).
  // ------------------------------------------------------------------
  const salesPromise: Promise<ReportSummary> = prefetched
    ? Promise.resolve(prefetched)
    : getSalesReport(range);
  const detailsPromise = salesPromise.then((s) => fetchInvoiceDetails(s.invoices.map((i) => i.id)));

  const [sales, details, repData, ordData, cpData, purities] = await Promise.all([
    salesPromise,
    detailsPromise,
    // created in range OR delivered in range: one query instead of two
    fetchAllPages((f, t) =>
      supabase
        .from('repair_orders')
        .select('*')
        .or(
          `and(created_at.gte.${fromIso},created_at.lte.${toIso}),` +
          `and(delivered_at.gte.${fromIso},delivered_at.lte.${toIso})`
        )
        .order('created_at', { ascending: true })
        .range(f, t)
    ),
    fetchAllPages((f, t) =>
      supabase
        .from('customer_orders')
        .select('*, customer:customers(name)')
        .gte('created_at', fromIso)
        .lte('created_at', toIso)
        .order('created_at', { ascending: true })
        .range(f, t)
    ),
    fetchAllPages((f, t) =>
      supabase
        .from('cash_purchases')
        .select('*')
        .gte('created_at', fromIso)
        .lte('created_at', toIso)
        .order('created_at', { ascending: true })
        .range(f, t)
    ),
    loadPurityMeta(),
  ]);

  const { itemsByInv, exchByInv, remarksByInv, exchTotalByInv } = details;
  const repCreated = repData.filter((r) => inRange(r.created_at));
  const repDelivered = repData.filter((r) => inRange(r.delivered_at));

  // ------------------------------------------------------------------
  // 1) INVOICES
  // ------------------------------------------------------------------
  let invoicePayout = 0;

  for (const inv of sales.invoices) {
    const items = itemsByInv.get(inv.id) ?? [];
    const exch = exchByInv.get(inv.id) ?? [];
    const invRemarks = remarksByInv.get(inv.id) ?? '';
    const n = Math.max(items.length, exch.length, 1);

    // Net bill = new total - old gold/silver. Negative => the shop pays the
    // customer (plus any advance / chit fund the customer had already given).
    // Same figure as "PAY TO CUSTOMER" on the printed invoice.
    const exchTotal = exchTotalByInv.get(inv.id) || exch.reduce((s, e) => s + num(e.amount), 0);
    const netBill = round2(num(inv.grand_total) - exchTotal);
    const prepaid = inv.payment_parts
      .filter((p) => p.mode === 'advance' || p.mode === 'chit_fund')
      .reduce((s, p) => s + p.amount, 0);
    const payout = netBill < 0 ? round2(prepaid - netBill) : 0;
    invoicePayout += payout;

    for (let i = 0; i < n; i++) {
      const it = items[i];
      const ex = exch[i];

      const name = it ? String(it.product_name ?? it.name ?? '') : '';
      const code = it?.product_code ? String(it.product_code) : '';
      const product = [name, code && `(${code})`].filter(Boolean).join(' ') || (code || '—');
      const wt = it ? num(it.net_weight ?? it.gross_weight ?? it.weight) : 0;
      const oldWt = ex ? oldWeightValue(ex) : 0;

      // invoice remarks on the first row, item remarks on their own row
      const loc = [i === 0 ? invRemarks : '', it ? pickText(it, REMARK_KEYS) : '']
        .filter(Boolean)
        .join(' · ');

      lines.push({
        kind: 'inv',
        billNo: String(inv.invoice_number ?? '').trim(),
        time: i === 0 ? fmtTime12(inv.created_at) : '',
        date: inv.invoice_date,
        customer: inv.customer_name,
        metal: it ? String(it.metal_name ?? it.metal ?? '').trim() || '—' : '—',
        product,
        weight: wt > 0 ? w3(wt) : '',
        weightNum: wt,
        loc,
        oldMetal: ex ? oldMetalLabel(ex, purities) : '',
        oldWeight: oldWt > 0 ? w3(oldWt) : '',
        oldWeightNum: oldWt,
        paid: i === 0 ? (payout > 0 ? payout : inv.paid_amount) : null,
        flow: payout > 0 ? 'out' : 'in',
        firstOfBill: i === 0,
        payMode: i === 0 ? (payout > 0 ? 'Pay to Customer' : inv.payment_summary) : '',
        payParts:
          i === 0
            ? payout > 0
              ? [{ mode: 'payout', label: 'Pay to Customer', amount: payout }]
              : inv.payment_parts
            : [],
      });
    }
  }

  // ------------------------------------------------------------------
  // 2) REPAIRS: advance when received, balance when delivered
  // ------------------------------------------------------------------
  let repairReceived = 0;
  const repairIds = new Set<string>();

  for (const r of repCreated) {
    repairIds.add(r.id);
    const advance = num(r.advance);
    repairReceived += advance;
    const advMode = pickText(r, ['advance_payment_mode', 'advance_mode', 'payment_mode']);
    lines.push({
      kind: 'rep',
      billNo: billLabel('REP', r.receipt_no),
      time: fmtTime12(r.created_at),
      date: r.created_at,
      customer: r.customer_name ?? '',
      metal: '—',
      product: String(r.item ?? ''),
      weight: r.weight != null && num(r.weight) > 0 ? w3(num(r.weight)) : '',
      weightNum: num(r.weight),
      loc: String(r.remarks ?? ''),
      oldMetal: '',
      oldWeight: '',
      oldWeightNum: 0,
      paid: advance,
      flow: 'in',
      firstOfBill: true,
      payMode: modeText(advMode),
      payParts: singlePart(advMode, advance),
    });
  }

  for (const r of repDelivered) {
    repairIds.add(r.id);
    const finalPay = num(r.final_payment);
    if (finalPay <= 0) continue;
    repairReceived += finalPay;
    lines.push({
      kind: 'rep',
      billNo: billLabel('REP', r.receipt_no),
      time: fmtTime12(r.delivered_at),
      date: r.delivered_at,
      customer: r.customer_name ?? '',
      metal: '—',
      product: String(r.item ?? ''),
      weight: r.weight != null && num(r.weight) > 0 ? w3(num(r.weight)) : '',
      weightNum: 0, // already counted on the advance row
      loc: `Delivered, balance${r.final_payment_mode ? ` (${r.final_payment_mode})` : ''}`,
      oldMetal: '',
      oldWeight: '',
      oldWeightNum: 0,
      paid: finalPay,
      flow: 'in',
      firstOfBill: true,
      payMode: modeText(r.final_payment_mode),
      payParts: singlePart(r.final_payment_mode, finalPay),
    });
  }

  // ------------------------------------------------------------------
  // 3) CUSTOMER ORDERS: advance received when the order was placed
  // ------------------------------------------------------------------
  let orderReceived = 0;
  for (const o of ordData) {
    const adv = num(o.advance_amount);
    orderReceived += adv;
    const wMin = num(o.weight_min);
    const wMax = o.weight_max != null ? num(o.weight_max) : 0;
    const ordMode = pickText(o, ['advance_payment_mode', 'advance_mode', 'payment_mode']);
    lines.push({
      kind: 'ord',
      billNo: billLabel('ORD', o.order_number),
      time: fmtTime12(o.created_at),
      date: o.created_at,
      customer: o.customer?.name ?? '',
      metal: `${o.metal ?? ''} ${o.purity ?? ''}`.trim() || '—',
      product: String(o.category ?? ''),
      weight:
        wMin > 0
          ? wMax > 0 && wMax !== wMin
            ? `${plainNum(wMin)}-${plainNum(wMax)} g`
            : w3(wMin)
          : '',
      weightNum: wMin,
      loc: [o.notes, o.due_date ? `Due ${o.due_date}` : ''].filter(Boolean).join(' · '),
      oldMetal: '',
      oldWeight: '',
      oldWeightNum: 0,
      paid: adv,
      flow: 'in',
      firstOfBill: true,
      payMode: modeText(ordMode),
      payParts: singlePart(ordMode, adv),
    });
  }

  // ------------------------------------------------------------------
  // 4) CASH PURCHASES: money paid OUT to the customer
  // ------------------------------------------------------------------
  let purchasePaidOut = 0;
  for (const p of cpData) {
    const paid = num(p.paid_amount ?? p.total_amount);
    purchasePaidOut += paid;
    const items: any[] = Array.isArray(p.items) && p.items.length ? p.items : [null];
    const cpMode = pickText(p, ['payment_mode', 'paid_mode', 'pay_mode']);

    items.forEach((it, i) => {
      const oldWt = it
        ? displayNetWeight({ gross_weight: num(it.gross_weight), stone_weight: num(it.stone_weight) })
        : 0;
      lines.push({
        kind: 'cp',
        billNo: billLabel('CP', p.receipt_no),
        time: i === 0 ? fmtTime12(p.created_at) : '',
        date: p.created_at,
        customer: p.customer_name ?? '',
        metal: '—',
        product: it ? String(it.name ?? '') : '',
        weight: '',
        weightNum: 0,
        loc: i === 0 ? String(p.remarks ?? '') : '',
        oldMetal: it ? `${it.metal_name ?? ''} ${it.purity_name ?? ''}`.trim() : '',
        oldWeight: it ? w3(oldWt) : '',
        oldWeightNum: oldWt,
        paid: i === 0 ? paid : null,
        flow: 'out',
        firstOfBill: i === 0,
        payMode: i === 0 ? modeText(cpMode) : '',
        payParts: i === 0 ? singlePart(cpMode, paid) : [],
      });
    });
  }

  // Order: INV, REP, ORD, CP. Within a group: oldest first, keep a bill's rows together.
  const kindOrder: Record<LineKind, number> = { inv: 0, rep: 1, ord: 2, cp: 3 };
  const indexed = lines.map((l, idx) => ({ l, idx }));
  indexed.sort(
    (a, b) =>
      kindOrder[a.l.kind] - kindOrder[b.l.kind] ||
      String(a.l.date).localeCompare(String(b.l.date)) ||
      a.idx - b.idx
  );

  const totalReceived = sales.totalCollected + repairReceived + orderReceived;

  return {
    range,
    lines: indexed.map((x) => x.l),
    totals: {
      invoiceCount: sales.totalInvoices,
      repairCount: repairIds.size,
      orderCount: ordData.length,
      purchaseCount: cpData.length,
      invoiceSales: sales.totalSales,
      invoiceReceived: sales.totalCollected,
      repairReceived,
      orderReceived,
      totalReceived,
      purchasePaidOut,
      invoicePayout,
      netCash: totalReceived - purchasePaidOut - invoicePayout,
    },
  };
}