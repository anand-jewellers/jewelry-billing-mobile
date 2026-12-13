import { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, ScrollView, Platform, StyleSheet } from 'react-native';
import { Plus, X } from 'lucide-react-native';
import { colors, spacing } from '../../theme';
import { CollapsibleCard } from '../ui/CollapsibleCard';
import { MultiSelectField } from '../ui/MultiSelectField';

export type MultiRow = {
  key: string; name: string; brand: string; hsn: string; huid: string;
  size: string; design: string;
  gross: number; stone: number; other: number; net: number;
  va: number; making: number;
};

const DEFAULT_VA = 13;
const MAKING_PER_GRAM = 100;
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const FIELDS = [
  { key: 'name', label: 'Product name', num: false, common: true },
  { key: 'brand', label: 'Brand', num: false, common: true },
  { key: 'hsn', label: 'HSN code', num: true, common: true },
  { key: 'va', label: 'Value added %', num: true, common: true },
  { key: 'making', label: 'Making charge ₹', num: true, common: false },
  { key: 'stone', label: 'Stone wt (g)', num: true, common: false },
  { key: 'other', label: 'Other wt (g)', num: true, common: false },
  { key: 'huid', label: 'HUID', num: false, common: false },
  { key: 'size', label: 'Size', num: false, common: false },
  { key: 'design', label: 'Design no.', num: false, common: false },
] as const;
type FK = (typeof FIELDS)[number]['key'];
type Vals = Record<FK, string>;

// Dropdown options for the "Common for all products" selector.
const FIELD_OPTIONS = FIELDS.map((f) => ({ id: f.key as string, label: f.label }));

// Grid layout. Up to FIT_COLS columns always fit the screen. With more columns,
// mobile / tablet scroll sideways (fixed widths) and web squeezes them to fit.
const FIT_COLS = 5;
const COL_W = { idx: 24, name: 120, weight: 84, dyn: 84, del: 28 };
const COL_GAP = 6;

// Short column headings for the grid.
const SHORT: Record<FK, string> = {
  name: 'Name', brand: 'Brand', hsn: 'HSN', va: 'VA %', making: 'Making',
  stone: 'Stone', other: 'Other', huid: 'HUID', size: 'Size', design: 'Design',
};

// Text shown in a grid cell for a given field.
const cellText = (r: MultiRow, k: FK): string => {
  switch (k) {
    case 'va': return r.va ? `${r.va}%` : '—';
    case 'making': return r.making ? `₹${r.making}` : '—';
    case 'stone': return r.stone ? r.stone.toFixed(3) : '—';
    case 'other': return r.other ? r.other.toFixed(3) : '—';
    default: return r[k] || '—';
  }
};

const blank = (): Vals => ({
  name: '', brand: '', hsn: '', va: '', making: '',
  stone: '', other: '', huid: '', size: '', design: '',
});

type Props = {
  rows: MultiRow[];
  onChange: (rows: MultiRow[]) => void;
  is916: boolean;
  onError: (msg: string) => void;
};

export function MultiProductSection({ rows, onChange, is916, onError }: Props) {
  const [common, setCommon] = useState<Record<FK, boolean>>(
    () => Object.fromEntries(FIELDS.map((f) => [f.key, f.common])) as Record<FK, boolean>
  );
  const [shared, setShared] = useState<Vals>(blank());   // values for common fields
  const [draft, setDraft] = useState<Vals>(blank());     // values for per-product fields
  const [gross, setGross] = useState('');

  // Refs for the "New product" inputs, so Tab / Enter can move focus.
  const inputRefs = useRef<Record<string, TextInput | null>>({});
  const setRef = (id: string) => (el: TextInput | null) => {
    inputRefs.current[id] = el;
  };
  const vaEdited = useRef(false);
  const makingEdited = useRef(false);

  const get = (k: FK) => (common[k] ? shared[k] : draft[k]);
  const set = (k: FK, v: string) => {
    if (k === 'va') vaEdited.current = true;
    if (k === 'making') makingEdited.current = true;
    (common[k] ? setShared : setDraft)((p) => ({ ...p, [k]: v }));
  };

  const grossNum = parseFloat(gross) || 0;
  const stoneNum = parseFloat(get('stone')) || 0;
  const otherNum = parseFloat(get('other')) || 0;
  const net = Math.max(grossNum - stoneNum - otherNum, 0);

  // 91.6 default for VA %
  useEffect(() => {
    if (vaEdited.current) return;
    const va = is916 ? String(DEFAULT_VA) : '';
    setShared((p) => ({ ...p, va }));
    setDraft((p) => ({ ...p, va }));
  }, [is916]);

  // 91.6 default for making charge (per-product mode only)
  useEffect(() => {
    if (common.making || makingEdited.current) return;
    const mc = is916 && net > 0 ? String(round2(net * MAKING_PER_GRAM)) : '';
    setDraft((p) => (p.making === mc ? p : { ...p, making: mc }));
  }, [is916, net, common.making]);

  // Dropdown selection -> common flags.
  const commonIds = FIELDS.filter((f) => common[f.key]).map((f) => f.key as string);

  function onCommonChange(ids: string[]) {
    setCommon(
      Object.fromEntries(FIELDS.map((f) => [f.key, ids.includes(f.key)])) as Record<FK, boolean>
    );
  }

  function addRow() {
    const name = get('name').trim();
    if (!name) return onError('Enter the product name');
    if (grossNum <= 0) return onError('Enter gross weight');
    if (stoneNum + otherNum > grossNum) return onError('Stone + other weight is more than gross weight');

    const row: MultiRow = {
      key: `r${Date.now()}${rows.length}`,
      name,
      brand: get('brand').trim(),
      hsn: get('hsn').trim(),
      huid: get('huid').trim(),
      size: get('size').trim(),
      design: get('design').trim(),
      gross: grossNum, stone: stoneNum, other: otherNum, net,
      va: parseFloat(get('va')) || 0,
      making: parseFloat(get('making')) || 0,
    };
    onChange([...rows, row]);

    // Clear the per-product fields. A per-product VA goes back to its default
    // (13 for 91.6, else empty) so the next product starts fresh. A common VA
    // is left alone because it is meant to stay the same.
    const defaultVa = is916 ? String(DEFAULT_VA) : '';
    setDraft({ ...blank(), va: common.va ? draft.va : defaultVa });
    if (!common.va) vaEdited.current = false;
    setGross('');
    makingEdited.current = false;

    // Back to gross weight, ready for the next product.
    // (small delay so the cleared value is rendered before focusing)
    setTimeout(() => inputRefs.current.gross?.focus(), 50);
  }

  const commonFields = FIELDS.filter((f) => common[f.key]);
  const perFields = FIELDS.filter((f) => !common[f.key]);
  const totalNet = rows.reduce((s, r) => s + r.net, 0);

  // Grid: #, Name, Weight are fixed. Then one column per per-product
  // (non-common) field. Name is already fixed, so it is skipped.
  const dynamicFields = FIELDS.filter((f) => !common[f.key] && f.key !== 'name');
  const totalCols = 3 + dynamicFields.length;
  const scrollGrid = Platform.OS !== 'web' && totalCols > FIT_COLS;
  const colW = (w: number, flex: number) => (scrollGrid ? { width: w } : { flex });
  const gridWidth =
    COL_W.idx + COL_W.name + COL_W.weight + dynamicFields.length * COL_W.dyn + COL_W.del +
    COL_GAP * (totalCols + 1);

  // Keyboard order for the "New product" card:
  //   gross -> each per-product field (in order) -> Enter on the last one adds the row.
  const order: string[] = ['gross', ...perFields.map((f) => f.key)];

  function focusNextOrAdd(id: string) {
    const next = order[order.indexOf(id) + 1];
    if (next) inputRefs.current[next]?.focus();
    else addRow();
  }

  // chained = true for inputs inside the "New product" card (Tab/Enter flow).
  // Inputs inside the "Common" card just behave like normal fields.
  const renderInput = (f: (typeof FIELDS)[number], chained = false) => {
    const isLast = order[order.length - 1] === f.key;
    return (
      <View key={f.key} style={styles.field}>
        <Text style={styles.label}>{f.label}</Text>
        <TextInput
          ref={chained ? setRef(f.key) : undefined}
          style={styles.input}
          placeholder={f.num ? '0' : f.label}
          placeholderTextColor={colors.textMuted}
          keyboardType={f.num ? 'decimal-pad' : 'default'}
          value={get(f.key)}
          onChangeText={(v) => set(f.key, v)}
          {...(chained
            ? {
                returnKeyType: isLast ? 'done' : 'next',
                blurOnSubmit: false,
                onSubmitEditing: () => focusNextOrAdd(f.key),
              }
            : {})}
        />
      </View>
    );
  };

  const gridTable = (
    <>
      <View style={[styles.gridRow, styles.gridHead]}>
        <Text style={[styles.th, { width: COL_W.idx }]}>#</Text>
        <Text style={[styles.th, colW(COL_W.name, 1.5)]}>Name</Text>
        <Text style={[styles.th, styles.right, colW(COL_W.weight, 1)]}>Net Weight</Text>
        {dynamicFields.map((f) => (
          <Text key={f.key} style={[styles.th, styles.right, colW(COL_W.dyn, 1)]} numberOfLines={1}>
            {SHORT[f.key]}
          </Text>
        ))}
        <View style={{ width: COL_W.del }} />
      </View>

      {rows.map((r, i) => (
        <View key={r.key} style={styles.gridRow}>
          <Text style={[styles.td, { width: COL_W.idx }]}>{i + 1}</Text>
          <Text style={[styles.td, colW(COL_W.name, 1.5)]} numberOfLines={1}>{r.name}</Text>
          <View style={[{ alignItems: 'flex-end' }, colW(COL_W.weight, 1)]}>
            <Text style={styles.td}>{r.net.toFixed(3)}</Text>
            <Text style={styles.subTd}>G {r.gross.toFixed(3)}</Text>
          </View>
          {dynamicFields.map((f) => (
            <Text key={f.key} style={[styles.td, styles.right, colW(COL_W.dyn, 1)]} numberOfLines={1}>
              {cellText(r, f.key)}
            </Text>
          ))}
          <TouchableOpacity
            style={{ width: COL_W.del, alignItems: 'center' }}
            hitSlop={8}
            onPress={() => onChange(rows.filter((x) => x.key !== r.key))}
          >
            <X size={16} color="#DC2626" />
          </TouchableOpacity>
        </View>
      ))}
    </>
  );

  return (
    <>
      {/* Which fields are common (collapsible, dropdown multi-select) */}
      <CollapsibleCard
        title="Common for all products"
        hint="Select the fields that are the same for every product."
        summary={commonFields.length ? commonFields.map((f) => f.label).join(', ') : 'Nothing common'}
      >
        <MultiSelectField
          options={FIELD_OPTIONS}
          values={commonIds}
          onChange={onCommonChange}
          placeholder="Select common fields"
        />
        {commonFields.length > 0 && (
          <View style={{ marginTop: spacing.md }}>{commonFields.map((f) => renderInput(f))}</View>
        )}
      </CollapsibleCard>

      {/* New product entry */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>New product</Text>
        <View style={[styles.field, { marginTop: spacing.sm }]}>
          <Text style={styles.label}>Gross weight (g) *</Text>
          <TextInput
            ref={setRef('gross')}
            style={styles.input}
            placeholder="0.000"
            placeholderTextColor={colors.textMuted}
            keyboardType="decimal-pad"
            value={gross}
            onChangeText={setGross}
            returnKeyType={order.length > 1 ? 'next' : 'done'}
            blurOnSubmit={false}
            onSubmitEditing={() => focusNextOrAdd('gross')}
          />
        </View>
        {perFields.map((f) => renderInput(f, true))}
        <View style={styles.netBanner}>
          <Text style={styles.netLabel}>Net weight</Text>
          <Text style={styles.netValue}>{net.toFixed(3)} g</Text>
        </View>
        <TouchableOpacity style={styles.addBtn} onPress={addRow}>
          <Plus size={16} color="#fff" />
          <Text style={styles.addBtnText}>Add</Text>
        </TouchableOpacity>
      </View>

      {/* Grid */}
      <View style={styles.card}>
        <View style={styles.gridTitleRow}>
          <Text style={styles.cardTitle}>Products to save ({rows.length})</Text>
          <Text style={styles.hint}>Net {totalNet.toFixed(3)} g</Text>
        </View>
        {rows.length === 0 ? (
          <Text style={styles.empty}>Nothing added yet.</Text>
        ) : scrollGrid ? (
          <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator>
            <View style={{ minWidth: gridWidth }}>{gridTable}</View>
          </ScrollView>
        ) : (
          gridTable
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1,
    borderColor: colors.border, padding: spacing.md, marginBottom: spacing.md,
  },
  cardTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  hint: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  field: { marginBottom: spacing.sm },
  label: { fontSize: 12, fontWeight: '600', color: colors.textMuted, marginBottom: 6 },
  input: {
    borderWidth: 1, borderColor: colors.border, borderRadius: 10,
    paddingVertical: 11, paddingHorizontal: spacing.md, fontSize: 15,
    color: colors.text, backgroundColor: colors.background,
  },
  netBanner: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    backgroundColor: '#FFFBEB', borderRadius: 10, borderWidth: 1, borderColor: '#FDE68A',
    paddingVertical: 10, paddingHorizontal: spacing.md,
  },
  netLabel: { fontSize: 13, fontWeight: '600', color: '#92400E' },
  netValue: { fontSize: 17, fontWeight: '800', color: '#92400E' },
  addBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: colors.primary, borderRadius: 12, paddingVertical: 12, marginTop: spacing.md,
  },
  addBtnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  gridTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  gridRow: {
    flexDirection: 'row', alignItems: 'center', paddingVertical: 8,
    borderBottomWidth: 1, borderBottomColor: colors.border, gap: COL_GAP,
  },
  gridHead: { marginTop: spacing.sm },
  th: { fontSize: 11, fontWeight: '700', color: colors.textMuted },
  td: { fontSize: 13, color: colors.text },
  subTd: { fontSize: 10, color: colors.textMuted },
  right: { textAlign: 'right' },
  empty: { color: colors.textMuted, fontSize: 12, fontStyle: 'italic', marginTop: spacing.sm },
});