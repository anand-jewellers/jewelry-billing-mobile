import type { InvoiceDetail, InvoiceItem } from '../types/invoices';
import type { Metal, Purity, TaxSetting } from '../types/settings';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const round3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const SIMPLE = ['cash', 'card', 'upi'];

export function invoiceToHeldData(
    inv: InvoiceDetail,
    metals: Metal[],
    purities: Purity[],
    taxSettings: TaxSetting[]
) {
    const hasSplitGst =
        inv.charges.some((c) => c.charge_name === 'CGST' && c.amount > 0) &&
        inv.charges.some((c) => c.charge_name === 'SGST' && c.amount > 0);

    const items: InvoiceItem[] = inv.items.map((it: any) => {
        const metal = metals.find((m) => m.name === it.metal_name);
        const purity = purities.find(
            (p) => p.name === it.purity_name && (!metal || (p as any).metal_id === metal.id)
        );
        const taxable = round2(it.total - it.tax_amount);
        const pct = it.tax_amount > 0 && taxable > 0 ? round2((it.tax_amount / taxable) * 100) : 0;
        const setting = pct > 0 ? taxSettings.find((t) => Number(t.tax_percentage) === pct) : undefined;

        return {
            id: it.id,
            product_id: it.product_id,
            product_code: it.product_code,
            name: it.product_name,
            metal_id: metal?.id ?? null,
            purity_id: purity?.id ?? null,
            category_id: null,
            quantity: it.quantity,
            gross_weight: it.gross_weight,
            stone_weight: it.stone_weight,
            other_weight: Math.max(round3(it.gross_weight - it.stone_weight - it.net_weight), 0),
            net_weight: it.net_weight,
            metal_rate: it.metal_rate,
            metal_value: it.metal_value,
            making_charge_type: it.making_charge_type,
            making_charge_value: it.making_charge_value,
            making_charge_amount: it.making_charge_amount,
            value_added_charges: (it.value_added_charges ?? []).map((c: any) => ({
                id: c.id,
                charge_type_id: '',
                name: c.charge_name,
                calculation_type: c.calculation_type,
                value: c.value,
                amount: c.amount,
            })),
            item_discount: it.discount ?? 0,
            taxable_amount: taxable,
            tax_setting_id: setting?.id ?? null,
            tax_percentage: pct,
            cgst_percentage: pct > 0 && hasSplitGst ? pct / 2 : 0,
            sgst_percentage: pct > 0 && hasSplitGst ? pct / 2 : 0,
            igst_percentage: pct > 0 && !hasSplitGst ? pct : 0,
            tax_amount: it.tax_amount,
            total_amount: it.total,
            huid: null,
            gst_enabled: true,
            remark: it.remark ?? '',
            stone_id: it.stone_id ?? null,
            stone_name:
                it.stone_name ||
                ((it.product_stones ?? []).map((s: any) => s.name).join(', ') || null),
        } as InvoiceItem;
    });

    // ---- payments ----
    const splits = inv.payment_splits ?? [];
    const orderAdvance = splits.find((s) => s.reference === 'Advance' && s.mode !== 'advance');
    const advExtra = splits.filter((s) => s.mode === 'advance').reduce((t, s) => t + s.amount, 0);
    const chit = splits.filter((s) => s.mode === 'chit_fund').reduce((t, s) => t + s.amount, 0);
    const credit = splits.filter((s) => s.mode === 'credit').reduce((t, s) => t + s.amount, 0);
    const paidRows = splits.filter(
        (s) => s.amount > 0 && !['advance', 'chit_fund', 'credit'].includes(s.mode) && s.reference !== 'Advance'
    );
    const paidSum = paidRows.reduce((t, s) => t + s.amount, 0);

    let paymentChoice: string = '';
    let partMode = '';
    let partPaidText = '';
    let multiRows: { id: string; mode: string; amountText: string }[] = [];

    if (credit > 0) {
        paymentChoice = 'part';
        partMode = SIMPLE.includes(paidRows[0]?.mode) ? paidRows[0].mode : '';
        partPaidText = paidSum > 0 ? String(paidSum) : '';
    } else if (paidRows.length > 1) {
        paymentChoice = 'multi';
        multiRows = paidRows.map((s) => ({ id: s.id, mode: s.mode, amountText: String(s.amount) }));
    } else if (paidRows.length === 1 && SIMPLE.includes(paidRows[0].mode)) {
        paymentChoice = paidRows[0].mode;
    }

    return {
        customerName: inv.customer_id ? inv.customer_name : '',
        customerPhone: inv.customer_mobile ?? '',
        remark: '',
        resolvedCustomerId: inv.customer_id ?? null,
        items,
        exchangeItems: inv.exchange_items ?? [],
        exchangeTotal: inv.exchange_total ?? 0,
        discountAmount: String(inv.invoice_discount ?? 0),
        paymentChoice,
        multiRows,
        partMode,
        partPaidText,
        paymentMode: '',
        paymentSplits: [],
        paymentSplitsTouched: Boolean(paymentChoice),
        stage: 'building' as const,
        gstEnabled: items.some((i) => i.tax_amount > 0),
        advanceAmount: orderAdvance?.amount ?? 0,
        advanceMode: orderAdvance?.mode ?? 'cash',
        orderId: null,
        advanceOn: advExtra > 0,
        advanceText: advExtra > 0 ? String(advExtra) : '',
        chitOn: chit > 0,
        chitText: chit > 0 ? String(chit) : '',
    };
}