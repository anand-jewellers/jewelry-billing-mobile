// app/(tabs)/invoices/[id].tsx
//
// Invoice detail screen: customer, every product (weights, stone, diamond,
// making / value-added charges, tax), old gold exchange and a full payment summary.

import { useEffect, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, ActivityIndicator, Pressable, Alert, Platform } from 'react-native';
import { useLocalSearchParams, router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { ArrowLeft, Printer, MessageCircle, ChevronDown, ChevronUp } from 'lucide-react-native';
import { ComponentGuard } from '../../../src/components/ComponentGuard';
import { colors, spacing, radius } from '../../../src/theme';
import { getInvoiceById } from '../../../src/lib/api/invoices';
import { getCompanySettings, getInvoiceSettings } from '../../../src/lib/api/settings';
import {
  buildInvoiceHtml,
  companyToShopDetails,
  loadPurityNameMap,
  prepareHtmlPdf,
  printHtml,
  sharePdfFromHtml,
  type ShopDetails,
} from '../../../src/lib/invoicePdf';
import {
  shareInvoiceOnWhatsApp,
  reviewUrlFromCompany,
  createInvoicePdfFile,
  createInvoicePdfBlobWeb,
  preloadHtml2PdfWeb,
} from '../../../src/lib/whatsappShare';
import type { InvoiceDetail, InvoiceItemDetail } from '../../../src/types/invoices';
import { displayNetWeight } from '../../../src/lib/exchangeGold';
import { getConnectedPrinter, disconnectActive } from '../../../src/lib/thermalPrint/printerService';
import { printThermalReceiptDirect } from '../../../src/lib/thermalPrint/escposReceipt';

const WHATSAPP_GREEN = '#25D366';
const GREEN = '#137333';
const GREEN_BG = '#E6F4EA';
const AMBER = '#B06000';
const AMBER_BG = '#FEF7E0';
const RED = '#C5221F';
const RED_BG = '#FCE8E6';
const STONE_BG = '#F5F0FF';
const STONE_FG = '#6B3FA0';
const DIAMOND_BG = '#EAF4FB';
const DIAMOND_FG = '#1D6FA5';

// Charge names saved on invoice item lines
const VA_CHARGE = 'Value Added Charge';
const STONE_CHARGE = 'Stone Charge';
const isDiamondCharge = (name: unknown) => String(name ?? '').startsWith('Diamond');
const diamondWeightText = (name: unknown) => String(name ?? '').replace(/^Diamond\s*/i, '').trim();

const num = (v: unknown) => Number(v) || 0;

function money(v: number): string {
  const sign = v < 0 ? '-' : '';
  return `${sign}₹${Math.abs(num(v)).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

const grams = (v: number) => `${num(v).toFixed(3)} g`;

function formatRate(amount: number, base: number): string {
  if (!base || amount <= 0) return '';
  const rate = (amount / base) * 100;
  return ` (${rate % 1 === 0 ? rate.toFixed(0) : rate.toFixed(1)}%)`;
}

const RATE_LABELED_CHARGE_NAMES = new Set(['CGST', 'SGST', 'IGST', 'GST']);

const PAYMENT_LABELS: Record<string, string> = {
  cash: 'Cash',
  card: 'Card',
  upi: 'UPI',
  bank_transfer: 'Bank Transfer',
  cheque: 'Cheque',
  credit: 'Due',
  advance: 'Advance',
  chit_fund: 'Chit Fund',
  split: 'Split',
};

function splitLabel(mode: string, reference?: string | null): string {
  const base = PAYMENT_LABELS[mode] ?? mode.replace('_', ' ');
  if (reference === 'Advance' && mode !== 'advance') return `Advance (${base})`;
  return base;
}

// ===========================================================
// Screen
// ===========================================================

export default function InvoiceDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [invoice, setInvoice] = useState<InvoiceDetail | null>(null);
  const [shop, setShop] = useState<ShopDetails | undefined>(undefined);
  const [reviewUrl, setReviewUrl] = useState<string | null>(null);
  const [displayConfig, setDisplayConfig] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [waSharing, setWaSharing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [printingReceipt, setPrintingReceipt] = useState(false);
  const [purityNames, setPurityNames] = useState<Record<string, string>>({});

  // Web: load the PDF library early so the share tap stays within the browser's user-gesture window
  useEffect(() => {
    preloadHtml2PdfWeb();
  }, []);

  useEffect(() => {
    if (!id) return;
    Promise.all([
      getInvoiceById(id),
      getCompanySettings(),
      getInvoiceSettings().catch(() => null),
      loadPurityNameMap(),
    ])
      .then(([invoiceData, companySettings, invoiceSettings, names]) => {
        setPurityNames(names);
        setInvoice(invoiceData);
        setShop(companyToShopDetails(companySettings));
        setReviewUrl(reviewUrlFromCompany(companySettings));
        if (invoiceSettings) {
          setDisplayConfig({
            show_logo: invoiceSettings.show_logo,
            show_header: invoiceSettings.show_header ?? true,
            show_footer: invoiceSettings.show_footer ?? true,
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
          });
        }
      })
      .catch((e) => Alert.alert('Error', e.message ?? 'Could not load invoice.'))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    if (!invoice || !shop || Platform.OS === 'web') return;
    const html = buildInvoiceHtml(invoice, shop, { ...displayConfig, purity_names: purityNames });
    prepareHtmlPdf(html).catch(() => { });
  }, [invoice, shop, displayConfig, purityNames]);

  const handleWhatsAppShare = async () => {
    if (!invoice || waSharing) return;
    setWaSharing(true);
    try {
      const html = buildInvoiceHtml(invoice, shop, { ...displayConfig, purity_names: purityNames });
      await shareInvoiceOnWhatsApp({
        invoice,
        shopName: shop?.name ?? null,
        reviewUrl,
        getPdfUri: () => createInvoicePdfFile(html, invoice.invoice_number),
        getPdfBlob: () => createInvoicePdfBlobWeb(html),
        sharePdfFallback: async () => {
          if (Platform.OS === 'web') {
            await printHtml(html);
            return;
          }
          await sharePdfFromHtml(html, invoice.invoice_number, 'a4');
        },
      });
    } catch (e: any) {
      Alert.alert('Could not share on WhatsApp', e?.message ?? 'Unknown error');
    } finally {
      setWaSharing(false);
    }
  };

  const handlePrintA4 = async () => {
    if (!invoice || printing) return;
    setPrinting(true);
    try {
      const html = buildInvoiceHtml(invoice, shop, { ...displayConfig, purity_names: purityNames });
      await printHtml(html);
    } catch (e: any) {
      Alert.alert('Could not generate PDF', e?.message ?? 'Unknown error');
    } finally {
      setPrinting(false);
    }
  };

  const handleThermalPrint = async () => {
    if (!invoice || printingReceipt) return;
    if (Platform.OS === 'web') {
      Alert.alert('Not available', 'Receipt printing works only in the mobile app.');
      return;
    }
    setPrintingReceipt(true);
    try {
      const printer = await getConnectedPrinter();
      try {
        await printThermalReceiptDirect(printer, invoice, shop ?? companyToShopDetails(null), displayConfig);
      } finally {
        await disconnectActive();
      }
    } catch (e: any) {
      Alert.alert('Could not print receipt', e?.message ?? 'Unknown error');
    } finally {
      setPrintingReceipt(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (!invoice) {
    return (
      <View style={styles.center}>
        <Text style={styles.emptyText}>Invoice not found.</Text>
      </View>
    );
  }

  // ---- Tax lines: show CGST + SGST together, or IGST alone ----
  const hasSplitGst =
    invoice.charges.some((c) => c.charge_name === 'CGST' && c.amount > 0) &&
    invoice.charges.some((c) => c.charge_name === 'SGST' && c.amount > 0);
  const visibleCharges = invoice.charges.filter(
    (c) => !(hasSplitGst && (c.charge_name === 'IGST' || c.charge_name === 'GST'))
  );
  const taxCharges = visibleCharges.filter((c) => RATE_LABELED_CHARGE_NAMES.has(c.charge_name));

  const exchangeItems = invoice.exchange_items ?? [];
  const exchangeTotal = num(invoice.exchange_total);

  // ---- Charges roll-up across all items (information only) ----
  const sumItems = (fn: (i: InvoiceItemDetail) => number) => invoice.items.reduce((t, i) => t + fn(i), 0);
  const qtyOf = (i: InvoiceItemDetail) => num(i.quantity) || 1;
  const rollup = {
    metal: sumItems((i) => num(i.metal_value)),
    making: sumItems((i) => num(i.making_charge_amount)),
    va: sumItems((i) =>
      i.value_added_charges
        .filter((c) => c.charge_name === VA_CHARGE)
        .reduce((t, c) => t + num(c.amount) * qtyOf(i), 0)
    ),
    stone: sumItems((i) =>
      i.value_added_charges
        .filter((c) => c.charge_name === STONE_CHARGE)
        .reduce((t, c) => t + num(c.amount) * qtyOf(i), 0)
    ),
    diamond: sumItems((i) =>
      i.value_added_charges
        .filter((c) => isDiamondCharge(c.charge_name))
        .reduce((t, c) => t + num(c.amount) * qtyOf(i), 0)
    ),
    other: sumItems((i) =>
      i.value_added_charges
        .filter((c) => c.charge_name !== VA_CHARGE && c.charge_name !== STONE_CHARGE && !isDiamondCharge(c.charge_name))
        .reduce((t, c) => t + num(c.amount) * qtyOf(i), 0)
    ),
    itemDiscount: sumItems((i) => num(i.discount)),
  };

  // ---- Payment breakdown ----
  const splits = invoice.payment_splits ?? [];
  const prepaidRows = splits.filter(
    (s) => s.amount > 0 && (s.mode === 'advance' || s.mode === 'chit_fund' || s.reference === 'Advance')
  );
  const paidNowRows = splits.filter(
    (s) =>
      s.amount > 0 &&
      s.mode !== 'credit' &&
      s.mode !== 'advance' &&
      s.mode !== 'chit_fund' &&
      s.reference !== 'Advance'
  );

  const balanceDue = num(invoice.balance_amount);
  const paidTotal = num(invoice.paid_amount);
  const payState: 'paid' | 'partial' | 'unpaid' =
    balanceDue <= 0.01 ? 'paid' : paidTotal > 0 || prepaidRows.length > 0 || exchangeTotal > 0 ? 'partial' : 'unpaid';
  const netPayable = num(invoice.grand_total) - exchangeTotal;
  const roundOff =
    Math.round(
      (num(invoice.grand_total) -
        (num(invoice.subtotal) + num(invoice.tax_amount) - num(invoice.invoice_discount))) * 100
    ) / 100;
  const prepaidSum = prepaidRows.reduce((t, s) => t + s.amount, 0);
  const payoutToCustomer = Math.max(0, Math.round((prepaidSum - netPayable) * 100) / 100);
  const paidNowSum = paidNowRows.reduce((t, s) => t + s.amount, 0);
  const receivedAmount = splits.length > 0 ? paidNowSum : paidTotal;
  const hasReceivedMoney = receivedAmount > 0.01;

  const pill =
    payState === 'paid'
      ? { bg: GREEN_BG, fg: GREEN, label: 'Paid' }
      : payState === 'partial'
        ? { bg: AMBER_BG, fg: AMBER, label: 'Part paid' }
        : { bg: RED_BG, fg: RED, label: 'Unpaid' };

  const customerName = invoice.customer_name || 'Walk-in Customer';
  const initial = customerName.trim().charAt(0).toUpperCase() || '?';

  return (
    <View style={styles.screen}>
      <View style={styles.topBar}>
        <Pressable onPress={() => router.back()} hitSlop={8}>
          <ArrowLeft size={22} color={colors.textPrimary} />
        </Pressable>

        {/* "EDITED" label: on-screen only, never printed */}
        <View style={styles.titleWrap}>
          <Text style={styles.topBarTitle}>{invoice.invoice_number}</Text>
          {invoice.is_edited && (
            <View style={styles.editedBadge}>
              <Text style={styles.editedBadgeText}>EDITED</Text>
            </View>
          )}
        </View>

        <ComponentGuard pageKey="invoices.edit">
          <Pressable
            style={styles.editBtn}
            onPress={() => router.push(`/invoices/new?editId=${invoice.id}` as never)}
          >
            <Ionicons name="create-outline" size={20} color={colors.textPrimary} />
            <Text style={styles.editBtnText}>Edit</Text>
          </Pressable>
        </ComponentGuard>
      </View>

      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 220 }}>
        {/* ---------- Summary header ---------- */}
        <View style={styles.hero}>
          <View style={{ flex: 1 }}>
            <Text style={styles.heroLabel}>Grand total</Text>
            <Text style={styles.heroAmount}>{money(invoice.grand_total)}</Text>
            <Text style={styles.heroMeta}>
              {new Date(invoice.invoice_date).toLocaleDateString('en-IN', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
              })}
              {'  ·  '}
              {invoice.items.length} item{invoice.items.length === 1 ? '' : 's'}
            </Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <View style={[styles.statusPill, { backgroundColor: pill.bg }]}>
              <Text style={[styles.statusPillText, { color: pill.fg }]}>{pill.label}</Text>
            </View>
            {balanceDue > 0.01 && <Text style={styles.heroDue}>Due {money(balanceDue)}</Text>}
          </View>
        </View>

        {/* ---------- Customer ---------- */}
        <Text style={styles.sectionTitle}>Customer</Text>
        <View style={styles.block}>
          <View style={styles.customerRow}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{initial}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.customerName}>{customerName}</Text>
              {invoice.customer_mobile ? <Text style={styles.mutedLine}>{invoice.customer_mobile}</Text> : null}
            </View>
          </View>
          {invoice.customer_address ? <KV label="Address" value={invoice.customer_address} /> : null}
          {invoice.customer_gstin ? <KV label="GSTIN" value={invoice.customer_gstin} /> : null}
          <KV
            label="Invoice date"
            value={new Date(invoice.invoice_date).toLocaleDateString('en-IN')}
          />
          {invoice.is_edited && invoice.edited_at ? (
            <KV label="Edited on" value={new Date(invoice.edited_at).toLocaleString('en-IN')} />
          ) : null}
          <KV label="Status" value={`${String(invoice.status).replace('_', ' ')} · ${pill.label.toLowerCase()}`} />
        </View>

        {invoice.remark ? (
          <View style={[styles.block, styles.remarkBlock]}>
            <Text style={styles.remarkLabel}>Remark</Text>
            <Text style={styles.remarkText}>{invoice.remark}</Text>
          </View>
        ) : null}

        {/* ---------- Items ---------- */}
        <Text style={styles.sectionTitle}>Items ({invoice.items.length})</Text>
        {invoice.items.map((item, idx) => (
          <ItemCard key={item.id} item={item} index={idx} />
        ))}

        {/* ---------- Old gold exchange ---------- */}
        {exchangeItems.length > 0 && (
          <>
            <Text style={styles.sectionTitle}>Old gold exchange ({exchangeItems.length})</Text>
            {exchangeItems.map((e, idx) => (
              <ExchangeCard key={e.id} item={e} index={idx} />
            ))}
            <View style={styles.exchangeTotalRow}>
              <Text style={styles.exchangeTotalLabel}>Old gold total</Text>
              <Text style={styles.exchangeTotalValue}>{money(exchangeTotal)}</Text>
            </View>
          </>
        )}

        {/* ---------- Charges + payment summary (one card) ---------- */}
        <Text style={styles.sectionTitle}>Summary</Text>
        <View style={styles.block}>
          <DRow label="Metal value" value={money(rollup.metal)} />
          {rollup.making > 0 && <DRow label="Making charges" value={money(rollup.making)} />}
          {rollup.va > 0 && <DRow label="Value added charges" value={money(rollup.va)} />}
          {rollup.stone > 0 && <DRow label="Stone charges" value={money(rollup.stone)} />}
          {rollup.diamond > 0 && <DRow label="Diamond charges" value={money(rollup.diamond)} />}
          {rollup.other > 0 && <DRow label="Other charges" value={money(rollup.other)} />}
          {rollup.itemDiscount > 0 && <DRow label="Item discounts" value={money(-rollup.itemDiscount)} />}
          <View style={styles.rule} />
          <DRow label="Taxable amount" value={money(invoice.subtotal)} />
          {taxCharges.map((c) => (
            <DRow
              key={c.id}
              label={`${c.charge_name}${formatRate(c.amount, invoice.subtotal)}`}
              value={money(c.amount)}
            />
          ))}
          {num(invoice.invoice_discount) > 0 && (
            <DRow label="Discount" value={money(-num(invoice.invoice_discount))} negative />
          )}
          {Math.abs(roundOff) > 0.004 && <DRow label="Round off" value={money(roundOff)} />}
          <View style={styles.rule} />
          <DRow label="Grand total" value={money(invoice.grand_total)} bold />

          {exchangeTotal > 0 && (
            <>
              <DRow label="Old gold exchange" value={money(-exchangeTotal)} negative />
              <View style={styles.rule} />
              <DRow label="Net payable" value={money(netPayable)} bold />
            </>
          )}

          {(prepaidRows.length > 0 || paidNowRows.length > 0) && <View style={styles.rule} />}

          {prepaidRows.map((s) => (
            <DRow key={s.id} label={splitLabel(s.mode, s.reference)} value={money(-s.amount)} />
          ))}
          {paidNowRows.map((s) => (
            <DRow key={s.id} label={`Paid · ${splitLabel(s.mode, s.reference)}`} value={money(s.amount)} />
          ))}

          <View style={styles.rule} />
          {hasReceivedMoney && <DRow label="Total received" value={money(receivedAmount)} bold />}

          {payoutToCustomer > 0.01 ? (
            <View style={[styles.balanceBox, { backgroundColor: RED_BG }]}>
              <Text style={[styles.balanceLabel, { color: RED }]}>Pay to customer</Text>
              <Text style={[styles.balanceValue, { color: RED }]}>{money(payoutToCustomer)}</Text>
            </View>
          ) : balanceDue > 0.01 ? (
            <View style={[styles.balanceBox, { backgroundColor: RED_BG }]}>
              <Text style={[styles.balanceLabel, { color: RED }]}>Balance due</Text>
              <Text style={[styles.balanceValue, { color: RED }]}>{money(balanceDue)}</Text>
            </View>
          ) : (
            <View style={[styles.balanceBox, { backgroundColor: GREEN_BG }]}>
              <Text style={[styles.balanceLabel, { color: GREEN }]}>Balance due</Text>
              <Text style={[styles.balanceValue, { color: GREEN }]}>{money(0)}</Text>
            </View>
          )}
        </View>
      </ScrollView>

      <View style={styles.footer}>
        <Pressable
          style={({ pressed }) => [styles.whatsappBtn, (pressed || waSharing) && styles.footerBtnDisabled]}
          onPress={handleWhatsAppShare}
          disabled={waSharing}
        >
          {waSharing ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <>
              <MessageCircle size={18} color="#fff" />
              <Text style={styles.footerBtnText}>Share on WhatsApp</Text>
            </>
          )}
        </Pressable>

        <View style={styles.footerRow}>
          <Pressable
            style={[styles.footerBtn, printing && styles.footerBtnDisabled]}
            onPress={handlePrintA4}
            disabled={printing}
          >
            <Printer size={18} color="#fff" />
            <Text style={styles.footerBtnText}>Final Bill</Text>
          </Pressable>
          <Pressable
            style={[styles.footerBtn, printingReceipt && styles.footerBtnDisabled]}
            onPress={handleThermalPrint}
            disabled={printingReceipt}
          >
            <Printer size={18} color="#fff" />
            <Text style={styles.footerBtnText}>{printingReceipt ? 'Printing…' : 'Thermal Bill'}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

// ===========================================================
// One product, fully broken down
// ===========================================================

function ItemCard({ item, index }: { item: InvoiceItemDetail; index: number }) {
  const [open, setOpen] = useState(false);
  const qty = num(item.quantity) || 1;
  const gross = num(item.gross_weight) * qty;
  const less = num(item.stone_weight) * qty;
  const net = num(item.net_weight) * qty;
  const isPiece = net === 0 && num(item.metal_rate) === 0;

  const lines = item.value_added_charges ?? [];
  const vaLine = lines.find((c) => c.charge_name === VA_CHARGE);
  const stoneLine = lines.find((c) => c.charge_name === STONE_CHARGE);
  const diamondLines = lines.filter((c) => isDiamondCharge(c.charge_name));
  const otherLines = lines.filter(
    (c) => c.charge_name !== VA_CHARGE && c.charge_name !== STONE_CHARGE && !isDiamondCharge(c.charge_name)
  );

  // Saved on the invoice item (edited bills) OR looked up from the product's
  // stones (product_stones -> stones) by getInvoiceById.
  const stoneNames = String((item as any).stone_name ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (stoneNames.length === 0) {
    const fromProduct = ((item as any).product_stones ?? []) as { name: string }[];
    fromProduct.forEach((s) => s?.name && stoneNames.push(s.name));
  }
  const hasStoneInfo = stoneNames.length > 0 || less > 0 || !!stoneLine;
  const hasDiamond = diamondLines.length > 0;

  const makingIsPercent = String(item.making_charge_type) === 'percentage';
  const taxAmount = num(item.tax_amount);
  const total = num(item.total);
  const taxable = total - taxAmount;

  return (
    <View style={styles.itemCard}>
      {/* Simple row: tap to open / close the full details */}
      <Pressable style={styles.itemHead} onPress={() => setOpen((v) => !v)} hitSlop={4}>
        <View style={{ flex: 1 }}>
          <Text style={styles.itemTitle}>
            {index + 1}. {item.product_name}
            {qty > 1 ? `  ×${qty}` : ''}
          </Text>
          <Text style={styles.itemSummary}>
            {`${item.metal_name ?? ''} ${item.purity_name ?? ''}`.trim()}
            {isPiece ? ' · Piece rate' : ` · Net ${grams(net)}`}
          </Text>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={styles.itemTotal}>{money(total)}</Text>
          {open ? (
            <ChevronUp size={18} color={colors.textMuted} style={{ marginTop: 4 }} />
          ) : (
            <ChevronDown size={18} color={colors.textMuted} style={{ marginTop: 4 }} />
          )}
        </View>
      </Pressable>

      {open && (
        <>
          <View style={styles.chipRow}>
            {item.product_code ? <Chip text={item.product_code} /> : null}
          </View>

          {/* Weights */}
          {!isPiece && (
            <View style={styles.statStrip}>
              <Stat label="Gross" value={grams(gross)} />
              <Stat label="Stone / less" value={grams(less)} />
              <Stat label="Net" value={grams(net)} strong />
            </View>
          )}

          <View style={styles.rows}>
            {isPiece ? (
              <DRow label="Pricing" value="Piece rate" />
            ) : (
              <>
                <DRow label="Rate / gram" value={money(item.metal_rate)} />
                <DRow label="Metal value" value={money(item.metal_value)} />
              </>
            )}

            {num(item.making_charge_amount) > 0 && (
              <DRow
                label={
                  makingIsPercent
                    ? `Making charge (${num(item.making_charge_value)}%)`
                    : String(item.making_charge_type) === 'per_gram'
                      ? `Making charge (₹${num(item.making_charge_value)}/g)`
                      : 'Making charge'
                }
                value={money(item.making_charge_amount)}
              />
            )}

            {vaLine && num(vaLine.amount) >= 0 && (
              <DRow
                label={
                  String(vaLine.calculation_type) === 'percentage'
                    ? `Value added (${num(vaLine.value)}%)`
                    : 'Value added'
                }
                value={money(num(vaLine.amount) * qty)}
              />
            )}

            {otherLines.map((c) => (
              <DRow key={c.id} label={c.charge_name} value={money(num(c.amount) * qty)} />
            ))}

            {num(item.discount) > 0 && <DRow label="Item discount" value={money(-num(item.discount))} negative />}
          </View>

          {/* Stone details */}
          {hasStoneInfo && (
            <View style={[styles.detailBox, { backgroundColor: STONE_BG }]}>
              <Text style={[styles.detailTitle, { color: STONE_FG }]}>Stone details</Text>
              {stoneNames.length > 0 && (
                <View style={styles.chipRow}>
                  {stoneNames.map((s) => (
                    <Chip key={s} text={s} bg="#fff" fg={STONE_FG} />
                  ))}
                </View>
              )}
              {less > 0 && <DRow label="Stone weight" value={grams(less)} />}
              {stoneLine && <DRow label="Stone charges" value={money(num(stoneLine.amount) * qty)} />}
            </View>
          )}

          {/* Diamond details */}
          {hasDiamond && (
            <View style={[styles.detailBox, { backgroundColor: DIAMOND_BG }]}>
              <Text style={[styles.detailTitle, { color: DIAMOND_FG }]}>Diamond details</Text>
              {diamondLines.map((c) => (
                <View key={c.id}>
                  <DRow label="Diamond weight" value={`${diamondWeightText(c.charge_name)}`.replace(/\s*ct$/i, '') + ' ct'} />
                  <DRow label="Diamond amount" value={money(num(c.amount) * qty)} />
                </View>
              ))}
            </View>
          )}

          {/* Totals */}
          <View style={styles.rows}>
            <View style={styles.rule} />
            {taxAmount > 0 && (
              <>
                <DRow label="Amount before GST" value={money(taxable)} />
                <DRow label="GST" value={money(taxAmount)} />
              </>
            )}
            <DRow label="Item total" value={money(total)} bold />
          </View>

          {item.remark ? (
            <View style={styles.itemRemark}>
              <Text style={styles.itemRemarkLabel}>LOC / Remark</Text>
              <Text style={styles.itemRemarkText}>{item.remark}</Text>
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}

// ===========================================================
// One old gold item: simple row, tap to open full details
// ===========================================================

function ExchangeCard({
  item: e,
  index,
}: {
  item: InvoiceDetail['exchange_items'][number];
  index: number;
}) {
  const [open, setOpen] = useState(false);
  const net = displayNetWeight(e);

  return (
    <View style={styles.itemCard}>
      <Pressable style={styles.itemHead} onPress={() => setOpen((v) => !v)} hitSlop={4}>
        <View style={{ flex: 1 }}>
          <Text style={styles.itemTitle}>
            {index + 1}. {e.description}
          </Text>
          <Text style={styles.itemSummary}>{`Net ${grams(net)} · ${money(e.rate_per_gram)}/g`}</Text>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={styles.itemTotal}>{money(e.amount)}</Text>
          {open ? (
            <ChevronUp size={18} color={colors.textMuted} style={{ marginTop: 4 }} />
          ) : (
            <ChevronDown size={18} color={colors.textMuted} style={{ marginTop: 4 }} />
          )}
        </View>
      </Pressable>

      {open && (
        <>
          <View style={styles.statStrip}>
            <Stat label="Gross" value={grams(e.gross_weight)} />
            <Stat label="Stone / dust" value={grams(e.stone_weight)} />
            <Stat label="Net" value={grams(net)} strong />
          </View>

          <View style={styles.rows}>
            <DRow label="Purity" value={`${num(e.purity_percent)}%`} />
            {num(e.old_percent) > 0 && <DRow label="Old percentage" value={`${num(e.old_percent).toFixed(2)}%`} />}
            {num(e.deduction_percent) > 0 && <DRow label="Deduction" value={`${num(e.deduction_percent)}%`} />}
            <DRow label="Rate / gram" value={money(e.rate_per_gram)} />
            <View style={styles.rule} />
            <DRow label="Amount" value={money(e.amount)} bold />
          </View>
        </>
      )}
    </View>
  );
}

// ===========================================================
// Small building blocks
// ===========================================================

function DRow({
  label,
  value,
  bold,
  negative,
}: {
  label: string;
  value: string;
  bold?: boolean;
  negative?: boolean;
}) {
  return (
    <View style={styles.dRow}>
      <Text style={[styles.dLabel, bold && styles.dBold]} numberOfLines={2}>
        {label}
      </Text>
      <Text style={[styles.dValue, bold && styles.dBold, negative && { color: RED }]}>{value}</Text>
    </View>
  );
}

function KV({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.kv}>
      <Text style={styles.kvLabel}>{label}</Text>
      <Text style={styles.kvValue}>{value}</Text>
    </View>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={[styles.statValue, strong && { color: colors.primary }]}>{value}</Text>
    </View>
  );
}

function Chip({ text, bg, fg }: { text: string; bg?: string; fg?: string }) {
  return (
    <View style={[styles.chip, bg ? { backgroundColor: bg } : null]}>
      <Text style={[styles.chipText, fg ? { color: fg } : null]}>{text}</Text>
    </View>
  );
}

// ===========================================================
// Styles
// ===========================================================

const R = radius?.md ?? 10;

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  emptyText: { color: colors.textMuted, fontSize: 14 },

  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface },
  topBarTitle: { fontSize: 16, fontWeight: '700', color: colors.textPrimary },
  titleWrap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  editedBadge: { backgroundColor: '#FFF4E5', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, borderWidth: 1, borderColor: '#F5C27A' },
  editedBadgeText: { color: '#8A5300', fontSize: 10, fontWeight: '800' },
  editBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingVertical: 6,
    paddingHorizontal: spacing.sm,
    minWidth: 64,
  },
  editBtnText: { fontSize: 10, color: colors.textPrimary, fontWeight: '700', marginTop: 2 },

  hero: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.primary, borderRadius: R + 4, padding: spacing.lg, marginBottom: spacing.md },
  heroLabel: { color: 'rgba(255,255,255,0.75)', fontSize: 12 },
  heroAmount: { color: '#fff', fontSize: 28, fontWeight: '800', marginTop: 2 },
  heroMeta: { color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 4 },
  heroDue: { color: '#fff', fontSize: 12, fontWeight: '700', marginTop: 8 },
  statusPill: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 14 },
  statusPillText: { fontSize: 12, fontWeight: '800' },

  block: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: R, padding: spacing.md, marginBottom: spacing.md },
  shopName: { fontSize: 15, fontWeight: '700', color: colors.textPrimary },
  mutedLine: { fontSize: 12, color: colors.textMuted, marginTop: 2 },

  sectionTitle: { fontSize: 15, fontWeight: '800', color: colors.textPrimary, marginTop: spacing.md, marginBottom: spacing.sm },

  customerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 8 },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#fff', fontWeight: '800', fontSize: 16 },
  customerName: { fontSize: 16, fontWeight: '700', color: colors.textPrimary },
  kv: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4, gap: 12 },
  kvLabel: { fontSize: 13, color: colors.textMuted },
  kvValue: { fontSize: 13, color: colors.textPrimary, fontWeight: '600', flexShrink: 1, textAlign: 'right', textTransform: 'capitalize' },

  remarkBlock: { backgroundColor: '#FFFBEB', borderColor: '#F5E3A3' },
  remarkLabel: { fontSize: 12, fontWeight: '700', color: AMBER, marginBottom: 4 },
  remarkText: { fontSize: 13, color: colors.textPrimary },

  itemCard: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: R, padding: spacing.md, marginBottom: spacing.md },
  itemHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  itemTitle: { fontSize: 15, fontWeight: '700', color: colors.textPrimary },
  itemTotal: { fontSize: 16, fontWeight: '800', color: colors.textPrimary },
  itemSummary: { fontSize: 12, color: colors.textMuted, marginTop: 4 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6, marginBottom: 2 },
  chip: { backgroundColor: '#F1F5F9', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3 },
  chipText: { fontSize: 11, fontWeight: '600', color: '#475569' },

  statStrip: { flexDirection: 'row', gap: 8, marginTop: spacing.md },
  stat: { flex: 1, backgroundColor: '#F8FAFC', borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10 },
  statLabel: { fontSize: 11, color: colors.textMuted },
  statValue: { fontSize: 14, fontWeight: '800', color: colors.textPrimary, marginTop: 2, fontVariant: ['tabular-nums'] },

  rows: { marginTop: spacing.sm },
  rule: { height: 1, backgroundColor: colors.border, marginVertical: 6 },
  dRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingVertical: 4, gap: 12 },
  dLabel: { flexShrink: 1, color: colors.textSecondary, fontSize: 14 },
  dValue: { color: colors.textPrimary, fontSize: 14, fontVariant: ['tabular-nums'] },
  dBold: { fontWeight: '800', fontSize: 15, color: colors.textPrimary },

  detailBox: { borderRadius: 10, padding: spacing.md, marginTop: spacing.sm },
  detailTitle: { fontSize: 13, fontWeight: '800', marginBottom: 4 },

  itemRemark: { marginTop: spacing.sm, backgroundColor: '#FFFBEB', borderRadius: 8, padding: 8 },
  itemRemarkLabel: { fontSize: 11, fontWeight: '700', color: AMBER },
  itemRemarkText: { fontSize: 13, color: colors.textPrimary, marginTop: 2 },

  exchangeTotalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 4, marginBottom: spacing.sm },
  exchangeTotalLabel: { fontSize: 14, fontWeight: '800', color: colors.textPrimary },
  exchangeTotalValue: { fontSize: 14, fontWeight: '800', color: colors.textPrimary },

  balanceBox: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderRadius: 10, paddingHorizontal: spacing.md, paddingVertical: 12, marginTop: spacing.sm },
  balanceLabel: { fontSize: 15, fontWeight: '800' },
  balanceValue: { fontSize: 18, fontWeight: '800' },

  footer: { gap: spacing.sm, padding: spacing.lg, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.background },
  footerRow: { flexDirection: 'row', gap: spacing.md },
  footerBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14, backgroundColor: colors.primary, borderRadius: R },
  whatsappBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14, backgroundColor: WHATSAPP_GREEN, borderRadius: R },
  footerBtnDisabled: { opacity: 0.6 },
  footerBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});