// src/lib/labelLayout.ts
// Single source of truth for the 100 x 15 mm label geometry (all units in mm).
// Used by BOTH the on-screen preview and the print HTML.
// @ts-ignore — jsbarcode ships no TS types; headless mode only
import JsBarcode from 'jsbarcode';
import { parseCarat, diamondChargeAmount } from './invoiceCalc';

export interface LabelData {
  barcode: string;
  productCode?: string | null;   // product_code, shown beside the category
  productName?: string | null;
  purity: string;
  huid?: string | null;
  category: string;
  grossWeight: number;
  netWeight: number;
  vaPercent?: number;              // VA %
  makingCharge?: number;           // MC amount
  stoneCharge?: number;            // SC amount
  diamondWeight?: number | string; // DWT (diamond size/weight text)
  diamondCharge?: number;          // diamond charges
  isPiece?: boolean;
  pieceRateName?: string | null;
}

export const LABEL_W_MM = 100;
export const LABEL_H_MM = 15;
export const PRINT_W_MM = 65;
// 'left'  -> printable (gummed) zone on the left, 35mm tail on the right
// 'right' -> printable zone on the right, tail on the left
export const PRINT_SIDE: 'left' | 'right' = 'left';
export const TAIL_X_MM = PRINT_SIDE === 'left' ? PRINT_W_MM : 0;
export const TAIL_W_MM = LABEL_W_MM - PRINT_W_MM;
// Font weight for ALL label text (preview + print).
// 400 = regular, 700 = bold.
export const LABEL_FONT_WEIGHT = 400;

const DOT_MM = 0.125;          // one printer dot at 203 dpi
const MIN_MODULE_DOTS = 2;     // 0.25mm
const MAX_MODULE_DOTS = 4;     // 0.5mm

// ---- Left block: barcode, digits, then "purity | huid" underneath ----
const BARS_X = 6.0;            // quiet zone left of the bars
const QUIET_R = 1.5;           // quiet zone right of the bars
const MAX_BARS_MM = 24;        // barcode width cap
const BAR_TOP = 2.9;
const BAR_H = 6.2;             // bars end at y = 8.2
const DIGITS_Y = 11.5;         // barcode number baseline
const DIGITS_SIZE = 2.3;
const ID_Y = 13.5;             // "18K | 23JO9P" baseline
const ID_MAX_SIZE = 2.0;

// ---- Right block: item details ----
const RIGHT_GAP_MM = 6.6;      // gap between left block and details
const RIGHT_PAD_MM = 0.9;      // keep clear of the printable edge
const MAX_ROW_H = 2.3;
const LINE_RATIO = 1.25;
const CHAR_W = 0.65;           // avg glyph width / font size (Arial bold), for fitting

export interface LabelText {
  x: number;
  y: number;
  size: number;
  text: string;
  anchor: 'start' | 'middle';
}

export interface LabelBars {
  pattern: string;   // CODE128 bits, '1' = bar
  xMm: number;
  topMm: number;
  heightMm: number;
  moduleMm: number;
}

export interface LabelLayout {
  barsPath: string;
  texts: LabelText[];
  moduleMm: number;
  // Raw bar data so the thermal-printer path can draw bars in whole dots.
  bars: LabelBars | null;
}

function encodeCode128(value: string): string | null {
  if (!value) return null;
  try {
    const data: any = {};
    JsBarcode(data, value, { format: 'CODE128', displayValue: false });
    return (data.encodings?.[0]?.data as string) ?? null;
  } catch (e) {
    console.warn('Barcode encoding failed', e);
    return null;
  }
}

const w3 = (v: number) => (Number(v) || 0).toFixed(3);
const num = (v?: number | null) => Number(v) || 0;
// 12.50 -> "12.5", 1500 -> "1500"
const trim = (v: number) => String(Number(num(v).toFixed(2)));
const r2 = (v: number) => Math.round(v * 100) / 100;

interface Row {
  left: string;
  right?: string;
  rightScale?: number;
  leftScale?: number;
  center?: boolean;   // draw in the middle of the right block
}

/**
 * SINGLE place that turns a product record (from getProductById) into label data.
 * Mirrors exactly what the product detail screen computes, so the single-print
 * and bulk-print labels are identical.
 * Returns null when the product has no barcode.
 */
export function productToLabelData(p: any): LabelData | null {
  if (!p?.barcode) return null;

  const charges: any[] = p.product_value_added_charges ?? [];
  const chargeVal = (name: string) =>
    Number(charges.find((c) => c.charge_name === name)?.value) || 0;

  const diamonds: any[] = p.product_diamonds ?? [];
  const totalDiamondWt = diamonds.reduce((s, d) => s + parseCarat(d.size), 0);
  const totalDiamondAmt = diamonds.reduce(
    (s, d) => s + diamondChargeAmount(d.size, d.amount),
    0
  );

  return {
    barcode: String(p.barcode),
    productCode: p.product_code ?? null,
    productName: p.product_name ?? null,
    purity: p.purities?.name ?? '',
    huid: p.huid ?? null,
    category: p.categories?.name ?? '',
    grossWeight: Number(p.gross_weight) || 0,
    netWeight: Number(p.net_weight) || 0,
    vaPercent: chargeVal('Value Added Charge'),
    makingCharge: chargeVal('Making Charge'),
    stoneCharge: chargeVal('Stone Charge'),
    diamondWeight: totalDiamondWt > 0 ? totalDiamondWt.toFixed(3) : '',
    diamondCharge: totalDiamondAmt,
    isPiece: /\bPR\b|piece\s*rate/i.test(String(p.purities?.name ?? '')),
    pieceRateName: p.piece_rate_name ?? null,
  };
}

export function buildLabelLayout(l: LabelData): LabelLayout {
  const x0 = PRINT_SIDE === 'left' ? 0 : LABEL_W_MM - PRINT_W_MM;
  const code = String(l.barcode ?? '');
  const pattern = encodeCode128(code);

  // Widest module (whole printer dots) that keeps the bars <= MAX_BARS_MM.
  let moduleMm = MIN_MODULE_DOTS * DOT_MM;
  let barsW = 0;
  if (pattern) {
    for (let dots = MAX_MODULE_DOTS; dots >= MIN_MODULE_DOTS; dots--) {
      moduleMm = dots * DOT_MM;
      barsW = pattern.length * moduleMm;
      if (barsW <= MAX_BARS_MM) break;
    }
  }

  const barsX = x0 + BARS_X;
  const leftBlockW = BARS_X + barsW + QUIET_R;
  const cx = barsX + barsW / 2; // centre of the left block

  let barsPath = '';
  if (pattern) {
    let i = 0;
    while (i < pattern.length) {
      if (pattern[i] === '1') {
        let j = i;
        while (j < pattern.length && pattern[j] === '1') j++;
        const w = (j - i) * moduleMm;
        barsPath += `M${w3(barsX + i * moduleMm)} ${BAR_TOP}h${w3(w)}v${BAR_H}h-${w3(w)}z`;
        i = j;
      } else {
        i++;
      }
    }
  }

  const texts: LabelText[] = [];

  // ---------- LEFT BLOCK ----------
  texts.push({ x: cx, y: DIGITS_Y, size: DIGITS_SIZE, text: code, anchor: 'middle' });

  const purity = String(l.purity ?? '').trim();
  const huidText = l.huid ? String(l.huid).trim().toUpperCase() : '';
  const idLine = huidText ? `${purity} | ${huidText}` : purity;
  if (idLine) {
    const idSize = r2(Math.min(ID_MAX_SIZE, (leftBlockW - 1) / (idLine.length * CHAR_W)));
    texts.push({ x: cx, y: ID_Y, size: idSize, text: idLine, anchor: 'middle' });
  }

  // ---------- RIGHT BLOCK ----------
  const rows: Row[] = [];
  const NWT_SCALE = 1.1;   // net weight font size relative to the other rows
  const code2 = String(l.productCode ?? '').trim().toUpperCase();
  const nameText = String(l.productName || l.category || '').trim().toUpperCase();
  const cat = nameText.slice(0, code2 ? 10 : 24);
  if (cat && code2) rows.push({ left: cat, right: code2 });
  else if (cat) rows.push({ left: cat });
  else if (code2) rows.push({ left: code2 });

  if (l.isPiece) {
    // Piece rate: no weights or charges, only the rate name (A, B, C ...)
    const pr = String(l.pieceRateName ?? '').trim().toUpperCase();
    if (pr) rows.push({ left: pr, center: true });
  } else {
    rows.push({
      left: `GWT:${w3(l.grossWeight)}`,
      right: `NWT:${w3(l.netWeight)}`,
      rightScale: NWT_SCALE,
    });

    if (num(l.vaPercent) > 0 || num(l.makingCharge) > 0) {
      rows.push({ left: `VA:${trim(num(l.vaPercent))}%`, right: `MC:${trim(num(l.makingCharge))}` });
    }

    if (num(l.stoneCharge) > 0) {
      rows.push({ left: `SC:${trim(num(l.stoneCharge))}` });
    }

    const dwt = String(l.diamondWeight ?? '').trim();
    if ((dwt && dwt !== '0') || num(l.diamondCharge) > 0) {
      rows.push({ left: `DWT:${dwt || '-'}`, right: `DC:${trim(num(l.diamondCharge))}` });
    }
  }
  const textX = barsX + barsW + QUIET_R + RIGHT_GAP_MM - 2.5;
  const avail = x0 + PRINT_W_MM - textX - RIGHT_PAD_MM;
  const maxRowH = Math.min(MAX_ROW_H, (LABEL_H_MM - 1.2) / rows.length);

  const pairs = rows.filter((r) => r.right);
  const singles = rows.filter((r) => !r.right);
  const maxL = Math.max(0, ...pairs.map((r) => r.left.length));
  // right text counts as wider when it is scaled up
  const maxR = Math.max(0, ...pairs.map((r) => r.right!.length * (r.rightScale ?? 1)));
  const maxSingle = Math.max(0, ...singles.map((r) => r.left.length * (r.leftScale ?? 1)));
  const pairChars = pairs.length ? maxL + maxR + 3 : 0;
  const widest = Math.max(pairChars, maxSingle, 1);

  const size = r2(Math.min(maxRowH * 0.8, avail / (widest * CHAR_W)));
  const rowH = Math.min(maxRowH, size * LINE_RATIO);
  const cw = size * CHAR_W;
  const pipeX = textX + (maxL + 1) * cw;
  const rightX = textX + (maxL + 2) * cw;

  const RIGHT_TOP_MARGIN_MM = 4;
  let yCursor = RIGHT_TOP_MARGIN_MM;
  const centerRows = rows.filter((r) => r.center);
  const normalRows = rows.filter((r) => !r.center);

  normalRows.forEach((row) => {
    const sc = row.leftScale ?? 1;
    const h = rowH * sc;
    const y = yCursor + h * 0.78;
    texts.push({ x: textX, y, size: r2(size * sc), text: row.left, anchor: 'start' });
    if (row.right) {
      const rSize = r2(size * (row.rightScale ?? 1));
      texts.push({ x: pipeX, y, size, text: '|', anchor: 'middle' });
      texts.push({ x: rightX, y, size: rSize, text: row.right, anchor: 'start' });
    }
    yCursor += h;
  });

  // Piece-rate name: big, centred horizontally and vertically in the right block
  if (centerRows.length) {
    const blockLeft = textX;
    const blockRight = x0 + PRINT_W_MM - RIGHT_PAD_MM;
    const cxRight = (blockLeft + blockRight) / 2.5;
    const PR_SIZE = 7;                 // mm font size; change to make it bigger / smaller
    const cyMid = LABEL_H_MM / 2;      // vertical middle of the label
    // baseline sits ~0.35 of the font size below the visual middle
    texts.push({
      x: cxRight,
      y: cyMid + PR_SIZE * 0.70,
      size: PR_SIZE,
      text: centerRows[0].left,
      anchor: 'middle',
    });
  }

  return {
    barsPath,
    texts,
    moduleMm,
    bars: pattern
      ? { pattern, xMm: barsX, topMm: BAR_TOP, heightMm: BAR_H, moduleMm }
      : null,
  };
}