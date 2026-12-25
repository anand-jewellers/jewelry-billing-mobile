// app/(tabs)/products/add.tsx
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  View, Text, TextInput, ScrollView, TouchableOpacity, Pressable, StyleSheet,
  ActivityIndicator, Modal, KeyboardAvoidingView, Platform,
} from 'react-native';
import { useRouter } from 'expo-router';
import { CheckCircle2, ChevronDown, ChevronUp, Plus, X } from 'lucide-react-native';
import { colors, spacing } from '../../../src/theme';
import { SelectField, SelectOption } from '../../../src/components/ui/SelectField';
import { MultiSelectField } from '../../../src/components/ui/MultiSelectField';
import { ErrorModal } from '../../../src/components/ui/ErrorModal';
import { CollapsibleCard } from '../../../src/components/ui/CollapsibleCard';
import { ModernToggle } from '../../../src/components/ui/ModernToggle';
import { ImagePickerGrid, PickedImage } from '../../../src/components/product/ImagePickerGrid';
import {
  MultiProductSection, savePieceRows, type MultiRow, type PieceRow,
} from '../../../src/components/product/MultiProductSection';
import {
  getMetals, getPurities, getCategories, getSubcategories, getStoneNames,
  createProduct, insertProductImages, saveProductCharges,
} from '../../../src/lib/products';
import {
  createCategory,
  createSubcategory,
  createStoneName,
  listPieceRates,
} from '../../../src/lib/api/settings';
import { uploadProductImageBase64 } from '../../../src/lib/storage';
import { useStaff } from '../../../src/context/StaffContext';
import { useNotifications } from '../../../src/context/NotificationContext';
import { PageGuard } from '../../../src/components/PageGuard';

// How long the "Product Saved" popup stays up before auto-navigating to the
// product list. A tap on "View Now" inside the popup skips the wait.
const SAVED_POPUP_AUTO_NAV_MS = 1500;

// Route to the product list screen.
const PRODUCT_LIST_ROUTE = '/products';

// Increase this if a header sits above the screen and the keyboard still
// covers the focused field a little (iOS only).
const KEYBOARD_VERTICAL_OFFSET = 0;

// Defaults applied when a 91.6 (22k) purity is selected.
// Both stay editable.
const DEFAULT_VA_PERCENT = 13;
const MAKING_PER_GRAM = 100; // 4 g -> 400, 5 g -> 500, 6 g -> 600

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// A purity "is 91.6" when its name says so (916, 91.6, 22k) or its
// percentage is ~91.6. This way any naming the shop uses is recognised.
function isPurity916(name?: string | null, percentage?: number | null): boolean {
  if (name && /916|91\.6|22\s*k/i.test(name)) return true;
  const pct = Number(percentage);
  return Number.isFinite(pct) && Math.abs(pct - 91.6) < 0.15;
}

function isPiecePurityName(name?: string | null): boolean {
  return !!name && /\bPR\b|piece\s*rate/i.test(name);
}

// Purity option = dropdown-style option + the percentage kept for the 91.6 check.
type PurityOption = SelectOption & { percentage: number | null };

// One row of diamond size + amount (only used when the metal is Diamond).
type DiamondRow = { key: string; size: string; amount: string };

// ---------- Small layout helpers ----------

function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <Text style={styles.cardTitle}>{title}</Text>
        {hint ? <Text style={styles.cardHint}>{hint}</Text> : null}
      </View>
      {children}
    </View>
  );
}

function Field({ label, children, style }: { label: string; children: ReactNode; style?: any }) {
  return (
    <View style={[styles.field, style]}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

// ---------- Small radio group (radio + text only, no background) ----------
function RadioGroup({
  options,
  value,
  onChange,
  disabled,
  emptyText,
}: {
  options: { id: string; label: string }[];
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
  emptyText?: string;
}) {
  if (options.length === 0) {
    return <Text style={styles.helperText}>{emptyText ?? 'No options'}</Text>;
  }
  return (
    <View style={[styles.radioWrap, disabled && { opacity: 0.5 }]}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <Pressable
            key={o.id}
            style={styles.radioItem}
            onPress={() => !disabled && onChange(o.id)}
            hitSlop={6}
          >
            <View style={[styles.radioOuter, on && styles.radioOuterOn]}>
              {on && <View style={styles.radioInner} />}
            </View>
            <Text style={[styles.radioLabel, on && styles.radioLabelOn]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// Exported screen: only renders the form (and runs its data loading)
// when the user has the 'products.add' permission.
export default function AddProductScreen() {
  return (
    <PageGuard pageKey="products.add">
      <AddProductScreenInner />
    </PageGuard>
  );
}

function AddProductScreenInner() {
  const router = useRouter();
  const { currentStaff } = useStaff();
  const { notify } = useNotifications();
  const [loadingMeta, setLoadingMeta] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedProduct, setSavedProduct] = useState<any>(null);
  const autoNavTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Single / Multiple mode
  const [multiMode, setMultiMode] = useState(false);
  const [multiRows, setMultiRows] = useState<MultiRow[]>([]);
  const multiNet = multiRows.reduce((s, r) => s + r.net, 0);

  // Once the user types their own VA % / making charge, the 91.6 auto-fill
  // must stop overwriting it.
  const vaEditedRef = useRef(false);
  const makingEditedRef = useRef(false);

  // Error modal state. errorInfo is intentionally NOT cleared on close so the
  // message stays mounted while the modal fades out; errorVisible drives it.
  const [errorInfo, setErrorInfo] = useState<{ title: string; message: string } | null>(null);
  const [errorVisible, setErrorVisible] = useState(false);

  function showError(message: string, title = 'Something went wrong') {
    setErrorInfo({ title, message });
    setErrorVisible(true);
  }

  const [metals, setMetals] = useState<SelectOption[]>([]);
  const [purities, setPurities] = useState<PurityOption[]>([]);
  const [categories, setCategories] = useState<SelectOption[]>([]);
  const [subcategories, setSubcategories] = useState<SelectOption[]>([]);

  const [productName, setProductName] = useState('');
  const [metalId, setMetalId] = useState<string | null>(null);
  const [purityId, setPurityId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [subcategoryId, setSubcategoryId] = useState<string | null>(null);
  const [brand, setBrand] = useState('');
  const [hasHuid, setHasHuid] = useState<'yes' | 'no'>('yes');
  const [huid, setHuid] = useState('HUID'); // default text, same idea as HSN '7113'
  const [designNumber, setDesignNumber] = useState('');
  const [hsnCode, setHsnCode] = useState('7113');
  const [size, setSize] = useState('');
  const [showMore, setShowMore] = useState(false);

  const [grossWeight, setGrossWeight] = useState('');
  const [stoneWeight, setStoneWeight] = useState('');
  const [otherWeight, setOtherWeight] = useState('');

  // Stones: a product can carry several (dropdown multi-select).
  const [stoneOptions, setStoneOptions] = useState<SelectOption[]>([]);
  const [stoneIds, setStoneIds] = useState<string[]>([]);

  // Amount (₹) per stone, keyed by stone id. Only shown when 2+ stones are
  // selected; the Stone Charge field then becomes the auto-calculated total.
  const [stoneAmounts, setStoneAmounts] = useState<Record<string, string>>({});

  // Diamond rows (size + amount). Shown only when the metal is Diamond.
  const [diamonds, setDiamonds] = useState<DiamondRow[]>([{ key: 'd0', size: '', amount: '' }]);

  // Per-product charges (rules, not frozen amounts — applied at invoice time).
  const [vacPercent, setVacPercent] = useState('');
  const [stoneChargeFixed, setStoneChargeFixed] = useState('');
  const [makingChargeFixed, setMakingChargeFixed] = useState('');

  const [images, setImages] = useState<PickedImage[]>([]);

  // Diamond detection: metal OR category whose name contains "diamond".
  // (e.g. Metal: Gold + Category: Diamond still shows the diamond size/rate rows.)
  const selectedMetalLabel = metals.find((m) => m.id === metalId)?.label ?? '';
  const selectedCategoryLabel = categories.find((c) => c.id === categoryId)?.label ?? '';
  const isDiamond =
    /diamond/i.test(selectedMetalLabel) || /diamond/i.test(selectedCategoryLabel);

  // Is the selected purity a 91.6 (22k) one?
  const selectedPurity = purities.find((p) => p.id === purityId);
  const is916 = isPurity916(selectedPurity?.label, selectedPurity?.percentage);

  const [pieceAmount, setPieceAmount] = useState('');
  const isPiece = isPiecePurityName(selectedPurity?.label);
  const [pieceRows, setPieceRows] = useState<PieceRow[]>([]);
  const pieceCount = pieceRows.reduce((s, r) => s + r.qty, 0);
  const pieceTotal = pieceRows.reduce((s, r) => s + r.qty * r.amount, 0);

  // Rates belong to one purity, so clear the list when the purity changes.
  useEffect(() => { setPieceRows([]); }, [purityId]);

  // Piece-rate master (A = 1000, B = 2000 ...) for the selected PR purity.
  const [pieceRates, setPieceRates] = useState<{ id: string; name: string; label: string; amount: number }[]>([]);
  const [pieceRateId, setPieceRateId] = useState<string | null>(null);

  useEffect(() => {
    setPieceRateId(null);
    setPieceAmount('');
    setPieceRates([]);
    if (!isPiece || !purityId) return;

    let cancelled = false;
    listPieceRates(purityId)
      .then((rows) => {
        if (cancelled) return;
        setPieceRates(
          rows.map((r) => ({
            id: r.id,
            name: r.name,
            label: `${r.name} (₹${Number(r.amount).toLocaleString('en-IN')})`,
            amount: Number(r.amount),
          }))
        );
      })
      .catch((e) => {
        if (!cancelled) showError(e.message ?? 'Failed to load piece rates');
      });
    return () => {
      cancelled = true;
    };
  }, [purityId, isPiece]);

  function selectPieceRate(id: string) {
    setPieceRateId(id);
    const found = pieceRates.find((r) => r.id === id);
    if (found) setPieceAmount(String(found.amount)); // still editable below
  }


  // ---------- Stone charge logic ----------
  // 0 or 1 stone  -> single "Stone Charge ₹" field, typed by the user.
  // 2+ stones     -> one amount field per stone name; Stone Charge = their sum.
  const multiStone = stoneIds.length >= 2;
  const stoneAmountTotal = stoneIds.reduce(
    (sum, id) => sum + (parseFloat(stoneAmounts[id]) || 0),
    0
  );
  const stoneChargeNum = multiStone ? stoneAmountTotal : parseFloat(stoneChargeFixed) || 0;

  useEffect(() => {
    (async () => {
      try {
        const [m, c, stones] = await Promise.all([
          getMetals(),
          getCategories(),
          getStoneNames(),
        ]);
        const metalList = m.map((x: any) => ({ id: x.id, label: x.name }));
        setMetals(metalList);
        setCategories(c.map((x: any) => ({ id: x.id, label: x.name })));
        setStoneOptions((stones ?? []).map((x: any) => ({ id: x.id, label: x.name })));

        // Start with Gold selected (its 91.6 purity is picked by the effect below).
        const gold = metalList.find((x: SelectOption) => /^gold$/i.test(x.label.trim()));
        if (gold) setMetalId(gold.id);
      } catch (e: any) {
        showError(e.message ?? 'Failed to load master data');
      } finally {
        setLoadingMeta(false);
      }
    })();
  }, []);

  // Load the purities of the selected metal, then auto-select the 91.6 one.
  useEffect(() => {
    setPurityId(null);
    setPurities([]);
    if (!metalId) return;

    let cancelled = false;
    getPurities(metalId)
      .then((rows: any[]) => {
        if (cancelled) return;
        const list: PurityOption[] = rows.map((x: any) => ({
          id: x.id,
          label: x.name,
          percentage: x.purity_percentage ?? null,
        }));
        setPurities(list);
        setPurityId(list.find((p) => isPurity916(p.label, p.percentage))?.id ?? null);
      })
      .catch((e) => {
        if (!cancelled) showError(e.message ?? 'Failed to load purities');
      });

    return () => {
      cancelled = true;
    };
  }, [metalId]);

  useEffect(() => {
    setSubcategoryId(null); setSubcategories([]);
    if (!categoryId) return;
    getSubcategories(categoryId)
      .then((s) => setSubcategories(s.map((x: any) => ({ id: x.id, label: x.name }))))
      .catch((e) => showError(e.message ?? 'Failed to load subcategories'));
  }, [categoryId]);

  useEffect(() => {
    return () => {
      if (autoNavTimer.current) clearTimeout(autoNavTimer.current);
    };
  }, []);

  const grossNum = parseFloat(grossWeight) || 0;
  const stoneNum = parseFloat(stoneWeight) || 0;
  const otherNum = parseFloat(otherWeight) || 0;
  const netWeight = Math.max(grossNum - stoneNum - otherNum, 0);

  // ---------- 91.6 defaults ----------
  //   Value added % -> 13 (cleared again for other purities)
  //   Making charge -> ₹100 per net gram, follows the weight (4 g = 400, 5 g = 500)
  // Both stop auto-updating as soon as the user types their own value.
  useEffect(() => {
    if (!vaEditedRef.current) {
      const va = is916 ? String(DEFAULT_VA_PERCENT) : '';
      setVacPercent((prev) => (prev === va ? prev : va));
    }
    if (!makingEditedRef.current) {
      const mc = is916 && netWeight > 0 ? String(round2(netWeight * MAKING_PER_GRAM)) : '';
      setMakingChargeFixed((prev) => (prev === mc ? prev : mc));
    }
  }, [is916, netWeight]);

  // ---------- Diamond row helpers ----------

  function addDiamondRow() {
    setDiamonds((prev) => [...prev, { key: `d${Date.now()}`, size: '', amount: '' }]);
  }
  function updateDiamondRow(key: string, patch: Partial<DiamondRow>) {
    setDiamonds((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }
  function removeDiamondRow(key: string) {
    setDiamonds((prev) => (prev.length > 1 ? prev.filter((r) => r.key !== key) : prev));
  }

  function validate(): string | null {
    if (!productName.trim()) return 'Product name is required';
    if (!metalId) return 'Select a metal';
    if (!purityId) return 'Select a purity';

    if (isPiece) {
      if (!(parseFloat(pieceAmount) > 0)) return 'Enter the total amount';
      return null;
    }

    if (!grossWeight || grossNum <= 0) return 'Enter gross weight';
    if (stoneNum + otherNum > grossNum) return 'Stone + other weight is more than gross weight';
    if (isDiamond) {
      const bad = diamonds.some(
        (d) => (d.size.trim() && !(parseFloat(d.amount) > 0)) || (!d.size.trim() && d.amount.trim())
      );
      if (bad) return 'Each diamond row needs both a size and an amount';
    }
    if (hasHuid === 'yes' && !huid.trim()) return 'Enter the HUID or select No';
    return null;
  }

  function goToProductList() {
    if (autoNavTimer.current) clearTimeout(autoNavTimer.current);
    router.replace(PRODUCT_LIST_ROUTE as never);
  }

  // ---------- Inline "Add New" handlers for the master-data dropdowns ----------

  // for piece rate multiple add i want to set quantity for each row and then save all rows at once for example i create a product name silver ring 22 with piece rate A and quantity 5 so it create 5 silver ring with A piece rate

  async function handleAddCategory(name: string): Promise<SelectOption> {
    const created = await createCategory({ name });
    const opt: SelectOption = { id: created.id, label: created.name };
    setCategories((prev) => [...prev, opt].sort((a, b) => a.label.localeCompare(b.label)));
    return opt;
  }

  async function handleAddSubcategory(name: string): Promise<SelectOption> {
    if (!categoryId) throw new Error('Select a category first');
    const created = await createSubcategory({ category_id: categoryId, name });
    const opt: SelectOption = { id: created.id, label: created.name };
    setSubcategories((prev) => [...prev, opt].sort((a, b) => a.label.localeCompare(b.label)));
    return opt;
  }

  async function handleAddStoneName(name: string): Promise<SelectOption> {
    const created = await createStoneName({ name });
    const opt: SelectOption = { id: created.id, label: created.name };
    setStoneOptions((prev) => [...prev, opt].sort((a, b) => a.label.localeCompare(b.label)));
    return opt;
  }

  async function handleSave() {
    const err = validate();
    if (err) { showError(err, 'Missing information'); return; }
    if (!currentStaff) {
      showError('Please log in again.', 'Session expired');
      return;
    }
    setSaving(true);
    try {
      // Per-stone amounts: with 2+ stones each uses its own field; with a
      // single stone its amount is simply the Stone Charge.
      const stonesPayload = isPiece
        ? []
        : stoneIds.map((id) => ({
          stone_id: id,
          amount: multiStone ? parseFloat(stoneAmounts[id]) || 0 : stoneChargeNum,
        }));

      const product = await createProduct({
        product_name: productName.trim(),
        category_id: categoryId,
        subcategory_id: subcategoryId,
        brand: isPiece ? undefined : brand || undefined,
        metal_id: metalId!,
        purity_id: purityId!,
        gross_weight: isPiece ? 0 : grossNum,
        stone_weight: isPiece ? 0 : stoneNum,
        other_weight: isPiece ? 0 : otherNum,
        net_weight: isPiece ? 0 : netWeight,
        hsn_code: hsnCode || undefined,
        huid: !isPiece && hasHuid === 'yes' ? huid.trim() || undefined : undefined,
        design_number: isPiece ? undefined : designNumber || undefined,
        size: isPiece ? undefined : size || undefined,
        piece_rate_name: isPiece
          ? pieceRates.find((r) => r.id === pieceRateId)?.name
          : undefined,
        stones: stonesPayload,
        diamonds: !isPiece && isDiamond
          ? diamonds
            .filter((d) => d.size.trim())
            .map((d) => ({ size: d.size.trim(), amount: parseFloat(d.amount) || 0 }))
          : [],
      }, currentStaff.id);

      if (images.length) {
        const uploaded = await Promise.all(
          images.map((img, idx) => uploadProductImageBase64(product.id, img.base64!, idx))
        );
        await insertProductImages(uploaded.map((u, idx) => ({
          product_id: product.id, storage_path: u.storagePath, is_primary: images[idx].isPrimary, sort_order: idx,
        })), currentStaff.id);
      }

      // Zero-value charges are skipped inside saveProductCharges.
      await saveProductCharges(
        product.id,
        isPiece
          ? [{ charge_name: 'Piece Rate Amount', calculation_type: 'fixed', value: parseFloat(pieceAmount) || 0 }]
          : [
            { charge_name: 'Value Added Charge', calculation_type: 'percentage', value: parseFloat(vacPercent) || 0 },
            { charge_name: 'Stone Charge', calculation_type: 'fixed', value: stoneChargeNum },
            { charge_name: 'Making Charge', calculation_type: 'fixed', value: parseFloat(makingChargeFixed) || 0 },
          ],
        currentStaff.id
      );

      // Notification failure must never block the success popup.
      try {
        await notify(
          'product',
          'New product added',
          `${product.product_name} (${product.product_code}) was added to inventory`
        );
      } catch (notifyError) {
        console.warn('Failed to send product notification', notifyError);
      }

      setSavedProduct(product);
      autoNavTimer.current = setTimeout(() => {
        router.replace(PRODUCT_LIST_ROUTE as never);
      }, SAVED_POPUP_AUTO_NAV_MS);
    } catch (e: any) {
      showError(e.message ?? 'Failed to save product', 'Could not save product');
    } finally {
      setSaving(false);
    }
  }


  async function handleSavePieces() {
    if (!currentStaff) { showError('Please log in again.', 'Session expired'); return; }
    if (!metalId || !purityId) { showError('Select metal and purity', 'Missing information'); return; }
    if (!pieceRows.length) { showError('Add at least one item to the list', 'Missing information'); return; }

    setSaving(true);
    try {
      await savePieceRows(
        pieceRows,
        {
          category_id: categoryId,
          subcategory_id: subcategoryId,
          metal_id: metalId,
          purity_id: purityId,
          hsn_code: hsnCode || undefined,
        },
        currentStaff.id
      );

      try {
        await notify('product', 'New products added', `${pieceCount} products were added to inventory`);
      } catch (e) {
        console.warn('Failed to send product notification', e);
      }

      setPieceRows([]);
      router.replace(PRODUCT_LIST_ROUTE as never);
    } catch (e: any) {
      showError(e.message ?? 'Failed to save', 'Could not save products');
    } finally {
      setSaving(false);
    }
  }

  // ---------- Save all rows from the multiple-products grid ----------
  async function handleSaveMultiple() {
    if (!currentStaff) { showError('Please log in again.', 'Session expired'); return; }
    if (!metalId) { showError('Select a metal', 'Missing information'); return; }
    if (!purityId) { showError('Select a purity', 'Missing information'); return; }
    if (multiRows.length === 0) {
      showError('Add at least one product to the list', 'Missing information');
      return;
    }

    setSaving(true);
    const done = new Set<string>();
    const total = multiRows.length;
    try {
      for (const r of multiRows) {
        const product = await createProduct({
          product_name: r.name,
          category_id: categoryId,
          subcategory_id: subcategoryId,
          brand: r.brand || undefined,
          metal_id: metalId,
          purity_id: purityId,
          gross_weight: r.gross,
          stone_weight: r.stone,
          other_weight: r.other,
          net_weight: r.net,
          hsn_code: r.hsn || undefined,
          huid: r.huid || undefined,
          design_number: r.design || undefined,
          size: r.size || undefined,
          stones: [],
          diamonds: [],
        }, currentStaff.id);

        await saveProductCharges(product.id, [
          { charge_name: 'Value Added Charge', calculation_type: 'percentage', value: r.va },
          { charge_name: 'Making Charge', calculation_type: 'fixed', value: r.making },
        ], currentStaff.id);

        done.add(r.key);
      }

      try {
        await notify('product', 'New products added', `${total} products were added to inventory`);
      } catch (e) {
        console.warn('Failed to send product notification', e);
      }

      setMultiRows([]);
      router.replace(PRODUCT_LIST_ROUTE as never);
    } catch (e: any) {
      // Keep only the rows that were NOT saved, so a retry can't duplicate.
      setMultiRows((prev) => prev.filter((r) => !done.has(r.key)));
      showError(
        `${done.size} of ${total} saved. ${e.message ?? ''} The remaining rows are still in the list, so fix the problem and save again.`,
        'Could not save all products'
      );
    } finally {
      setSaving(false);
    }
  }

  if (loadingMeta) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
        <ErrorModal
          visible={errorVisible}
          title={errorInfo?.title}
          message={errorInfo?.message ?? null}
          onClose={() => setErrorVisible(false)}
        />
      </View>
    );
  }

  // Metal + purity fields, shared by single mode (own card) and multi mode (combined card).
  const metalPurityFields = (
    <>
      <Field label="Metal *">
        <RadioGroup
          options={metals}
          value={metalId}
          onChange={setMetalId}
          emptyText="No metals found"
        />
      </Field>
      <Field label="Purity *">
        <RadioGroup
          options={purities}
          value={purityId}
          onChange={setPurityId}
          disabled={!metalId}
          emptyText={metalId ? 'No purities for this metal' : 'Select a metal first'}
        />
      </Field>
    </>
  );

  const metalPurityCard = <Card title="Metal & Purity">{metalPurityFields}</Card>;

  // Recap line shown when the combined card is collapsed.
  const multiSummary =
    [selectedMetalLabel, selectedPurity?.label, selectedCategoryLabel]
      .filter(Boolean)
      .join(' · ') || 'Nothing selected';

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={KEYBOARD_VERTICAL_OFFSET}
    >
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        showsVerticalScrollIndicator={false}
      >
        {/* Mode toggle (top right) */}
        <View style={styles.modeBar}>
          <Text style={styles.modeTitle} numberOfLines={1}>
            {multiMode ? 'Multiple Products' : ' Single Product'}
          </Text>
          <ModernToggle
            value={multiMode}
            onChange={setMultiMode}
            offLabel="Single"
            onLabel="Multiple"
            disabled={saving}
          />
        </View>

        {multiMode ? (
          <>
            {/* Metal & Purity on top, then Category — one collapsible card */}
            <CollapsibleCard
              title="Metal, Purity & Category"
              summary={multiSummary}
            >
              {metalPurityFields}

              <SelectField
                label="Category"
                value={categoryId}
                options={categories}
                onChange={setCategoryId}
                onAddNew={handleAddCategory}
              />
              <SelectField
                label="Subcategory"
                value={subcategoryId}
                options={subcategories}
                onChange={setSubcategoryId}
                disabled={!categoryId}
                onAddNew={handleAddSubcategory}
              />
            </CollapsibleCard>

            <MultiProductSection
              rows={multiRows}
              onChange={setMultiRows}
              is916={is916}
              onError={(m) => showError(m, 'Missing information')}
              piece={isPiece ? {
                rates: pieceRates,
                rows: pieceRows,
                onChange: setPieceRows,
                disabled: saving,
              } : undefined}
            />
          </>
        ) : (
          <>
            {/* 1. Photos */}
            <Card title="Photos" hint="First photo is the main image">
              <ImagePickerGrid images={images} onChange={setImages} />
            </Card>

            {/* 2. Item */}
            <Card title="Item">
              <Field label="Product name *">
                <TextInput
                  style={styles.input}
                  placeholder="e.g. Temple Necklace"
                  placeholderTextColor={colors.textMuted}
                  value={productName}
                  onChangeText={setProductName}
                />
              </Field>
              <SelectField
                label="Category"
                value={categoryId}
                options={categories}
                onChange={setCategoryId}
                onAddNew={handleAddCategory}
              />
              <SelectField
                label="Subcategory"
                value={subcategoryId}
                options={subcategories}
                onChange={setSubcategoryId}
                disabled={!categoryId}
                onAddNew={handleAddSubcategory}
              />
            </Card>

            {/* 3. Metal & purity (radio buttons, Gold + 91.6 selected by default) */}
            {metalPurityCard}

            {isPiece ? (
              <Card title="Piece Rate" hint="">
                <Field label="Rate *">
                  <RadioGroup
                    options={pieceRates}
                    value={pieceRateId}
                    onChange={selectPieceRate}
                    emptyText="No piece rates for this purity. Add them in Settings > Piece Rates."
                  />
                </Field>
                <Field label="Total amount ₹ *">
                  <TextInput
                    style={styles.input}
                    placeholder="0"
                    placeholderTextColor={colors.textMuted}
                    keyboardType="decimal-pad"
                    value={pieceAmount}
                    onChangeText={setPieceAmount}
                  />
                </Field>
                {/* <Text style={styles.helperText}>Fixed price. No weight, VA or making charge.</Text> */}
              </Card>
            ) : (
              <>
                {/* 4. Weight */}
                <Card title="Weight" hint="in grams">
                  <View style={styles.row}>
                    <Field label="Gross *" style={styles.col}>
                      <TextInput
                        style={styles.input}
                        placeholder="0.000"
                        placeholderTextColor={colors.textMuted}
                        keyboardType="decimal-pad"
                        value={grossWeight}
                        onChangeText={setGrossWeight}
                      />
                    </Field>
                    <Field label="Stone" style={styles.col}>
                      <TextInput
                        style={styles.input}
                        placeholder="0.000"
                        placeholderTextColor={colors.textMuted}
                        keyboardType="decimal-pad"
                        value={stoneWeight}
                        onChangeText={setStoneWeight}
                      />
                    </Field>
                    <Field label="Other" style={styles.col}>
                      <TextInput
                        style={styles.input}
                        placeholder="0.000"
                        placeholderTextColor={colors.textMuted}
                        keyboardType="decimal-pad"
                        value={otherWeight}
                        onChangeText={setOtherWeight}
                      />
                    </Field>
                  </View>
                  <View style={styles.netBanner}>
                    <Text style={styles.netLabel}>Net weight</Text>
                    <Text style={styles.netValue}>{netWeight.toFixed(3)} g</Text>
                  </View>
                </Card>

                {/* 5. Diamonds (Diamond metal only) */}
                {isDiamond && (
                  <Card title="Diamonds" hint="Add each size with its amount">
                    {diamonds.map((row) => (
                      <View key={row.key} style={styles.diamondRow}>
                        <Field label="Size" style={styles.col}>
                          <TextInput
                            style={styles.input}
                            placeholder="e.g. 0.25 ct"
                            placeholderTextColor={colors.textMuted}
                            value={row.size}
                            onChangeText={(v) => updateDiamondRow(row.key, { size: v })}
                          />
                        </Field>
                        <Field label="Rate ₹" style={styles.col}>
                          <TextInput
                            style={styles.input}
                            placeholder="0"
                            placeholderTextColor={colors.textMuted}
                            keyboardType="decimal-pad"
                            value={row.amount}
                            onChangeText={(v) => updateDiamondRow(row.key, { amount: v })}
                          />
                        </Field>
                        {diamonds.length > 1 && (
                          <TouchableOpacity
                            onPress={() => removeDiamondRow(row.key)}
                            hitSlop={8}
                            style={styles.removeBtn}
                          >
                            <X size={18} color="#DC2626" />
                          </TouchableOpacity>
                        )}
                      </View>
                    ))}
                    <TouchableOpacity style={styles.addRowBtn} onPress={addDiamondRow}>
                      <Plus size={16} color={colors.primary} />
                      <Text style={styles.addRowBtnText}>Add another size</Text>
                    </TouchableOpacity>
                  </Card>
                )}

                {/* 6. Stones */}
                <Card
                  title="Stones"
                  hint={multiStone ? 'Enter an amount for each stone' : undefined}
                >
                  <MultiSelectField
                    options={stoneOptions}
                    values={stoneIds}
                    onChange={setStoneIds}
                    placeholder="Select stones"
                    onAddNew={handleAddStoneName}
                  />
                  {stoneOptions.length === 0 && (
                    <Text style={styles.helperText}>
                      No stone names yet — tap the field and use "+ Add New" to create one.
                    </Text>
                  )}

                  {/* Name-based amounts: only when 2 or more stones are selected */}
                  {multiStone && (
                    <View style={styles.stoneAmounts}>
                      {stoneIds.map((id) => {
                        const label = stoneOptions.find((s) => s.id === id)?.label ?? 'Stone';
                        return (
                          <Field key={id} label={`${label} amount ₹`}>
                            <TextInput
                              style={styles.input}
                              placeholder="0"
                              placeholderTextColor={colors.textMuted}
                              keyboardType="decimal-pad"
                              value={stoneAmounts[id] ?? ''}
                              onChangeText={(v) => setStoneAmounts((prev) => ({ ...prev, [id]: v }))}
                            />
                          </Field>
                        );
                      })}
                    </View>
                  )}
                </Card>

                {/* 7. Charges */}
                <Card title="Charges" hint="">
                  <View style={styles.row}>
                    <Field label="Value added %" style={styles.col}>
                      <TextInput
                        style={styles.input}
                        placeholder="0"
                        placeholderTextColor={colors.textMuted}
                        keyboardType="decimal-pad"
                        value={vacPercent}
                        onChangeText={(v) => {
                          vaEditedRef.current = true;
                          setVacPercent(v);
                        }}
                      />
                    </Field>
                    <Field label="Making charge ₹" style={styles.col}>
                      <TextInput
                        style={styles.input}
                        placeholder="0"
                        placeholderTextColor={colors.textMuted}
                        keyboardType="decimal-pad"
                        value={makingChargeFixed}
                        onChangeText={(v) => {
                          makingEditedRef.current = true;
                          setMakingChargeFixed(v);
                        }}
                      />
                    </Field>
                  </View>

                  {multiStone ? (
                    <Field label="Stone charge ₹ (total of stones above)">
                      <View style={[styles.input, styles.inputLocked]}>
                        <Text style={styles.lockedText}>{stoneAmountTotal.toFixed(2)}</Text>
                      </View>
                    </Field>
                  ) : (
                    <Field label="Stone charge ₹">
                      <TextInput
                        style={styles.input}
                        placeholder="0"
                        placeholderTextColor={colors.textMuted}
                        keyboardType="decimal-pad"
                        value={stoneChargeFixed}
                        onChangeText={setStoneChargeFixed}
                      />
                    </Field>
                  )}
                </Card>

                {/* HUID (Yes / No) */}
                <Card title="HUID">
                  <Field label="HUID">
                    <RadioGroup
                      options={[
                        { id: 'yes', label: 'Yes' },
                        { id: 'no', label: 'No' },
                      ]}
                      value={hasHuid}
                      onChange={(id) => setHasHuid(id as 'yes' | 'no')}
                    />
                  </Field>
                  {hasHuid === 'yes' && (
                    <Field label="HUID number">
                      <TextInput
                        style={styles.input}
                        placeholder="HUID"
                        placeholderTextColor={colors.textMuted}
                        autoCapitalize="characters"
                        selectTextOnFocus
                        value={huid}
                        onChangeText={setHuid}
                      />
                    </Field>
                  )}
                </Card>

                {/* 8. More details (collapsed by default) */}
                <View style={styles.card}>
                  <Pressable style={styles.moreHeader} onPress={() => setShowMore((v) => !v)}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.cardTitle}>More details</Text>
                      <Text style={styles.cardHint}>Size, design number, brand, HSN</Text>
                    </View>
                    {showMore ? (
                      <ChevronUp size={20} color={colors.textMuted} />
                    ) : (
                      <ChevronDown size={20} color={colors.textMuted} />
                    )}
                  </Pressable>

                  {showMore && (
                    <View style={{ marginTop: spacing.md }}>
                      <Field label="Size">
                        <TextInput
                          style={styles.input}
                          placeholder="e.g. Ring size 16, Bangle 2.4"
                          placeholderTextColor={colors.textMuted}
                          value={size}
                          onChangeText={setSize}
                        />
                      </Field>
                      <View style={styles.row}>
                        <Field label="Design no." style={styles.col}>
                          <TextInput
                            style={styles.input}
                            placeholder="Design number"
                            placeholderTextColor={colors.textMuted}
                            value={designNumber}
                            onChangeText={setDesignNumber}
                          />
                        </Field>
                        <Field label="Brand" style={styles.col}>
                          <TextInput
                            style={styles.input}
                            placeholder="Brand"
                            placeholderTextColor={colors.textMuted}
                            value={brand}
                            onChangeText={setBrand}
                          />
                        </Field>
                      </View>
                      <Field label="HSN code">
                        <TextInput
                          style={styles.input}
                          placeholder="HSN code"
                          placeholderTextColor={colors.textMuted}
                          keyboardType="number-pad"
                          value={hsnCode}
                          onChangeText={setHsnCode}
                        />
                      </Field>
                    </View>
                  )}
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
      {/* Sticky save bar (moves up with the keyboard) */}
      <View style={styles.footer}>
        <View>
          <Text style={styles.footerLabel}>
            {multiMode
              ? `${isPiece ? pieceCount : multiRows.length} products`
              : isPiece ? 'Total amount' : 'Net weight'}
          </Text>
          <Text style={styles.footerValue}>
            {isPiece
              ? `₹${(multiMode ? pieceTotal : parseFloat(pieceAmount) || 0).toLocaleString('en-IN')}`
              : `${(multiMode ? multiNet : netWeight).toFixed(3)} g`}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.saveBtn, saving && { opacity: 0.7 }]}
          onPress={!multiMode ? handleSave : isPiece ? handleSavePieces : handleSaveMultiple}
          disabled={saving}
        >
          {saving ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.saveBtnText}>
              {multiMode
                ? `Save ${isPiece ? pieceCount : multiRows.length} Products`
                : 'Save Product'}
            </Text>
          )}
        </TouchableOpacity>
      </View>

      <Modal visible={!!savedProduct} transparent animationType="fade" onRequestClose={goToProductList}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <CheckCircle2 size={48} color={colors.primary} style={{ marginBottom: spacing.sm }} />
            <Text style={styles.successTitle}>Product Saved</Text>
            <Text style={styles.successSub}>{savedProduct?.product_name}</Text>
            <Text style={styles.successCode}>Code: {savedProduct?.product_code}</Text>
            <Text style={styles.successNote}>
              Pricing for this item will be calculated automatically using the metal rate on the day it's invoiced.
            </Text>
            <TouchableOpacity style={styles.viewNowBtn} onPress={goToProductList}>
              <Text style={styles.viewNowBtnText}>View Now</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <ErrorModal
        visible={errorVisible}
        title={errorInfo?.title}
        message={errorInfo?.message ?? null}
        onClose={() => setErrorVisible(false)}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  scroll: { flex: 1 },
  // Extra bottom space so the last fields can be scrolled above the keyboard.
  screen: { padding: spacing.lg, paddingBottom: spacing.xl * 4 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },

  // Single / Multiple toggle bar
  modeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  modeTitle: { flex: 1, fontSize: 18, fontWeight: '800', color: colors.text },

  card: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: spacing.sm },
  cardTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  cardHint: { fontSize: 12, color: colors.textMuted },

  field: { marginBottom: spacing.sm },
  label: { fontSize: 12, fontWeight: '600', color: colors.textMuted, marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: 11,
    paddingHorizontal: spacing.md,
    fontSize: 15,
    color: colors.text,
    backgroundColor: colors.background,
  },
  inputLocked: { justifyContent: 'center', opacity: 0.8 },
  lockedText: { fontSize: 15, fontWeight: '700', color: colors.text },

  row: { flexDirection: 'row', gap: spacing.sm },
  col: { flex: 1 },

  // Radio buttons (small, no background)
  radioWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 18,
    rowGap: 8,
  },
  radioItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 2,
  },
  radioOuter: {
    width: 15,
    height: 15,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOuterOn: { borderColor: colors.primary },
  radioInner: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.primary },
  radioLabel: { fontSize: 13, color: colors.textMuted, fontWeight: '500' },
  radioLabelOn: { color: colors.text, fontWeight: '700' },

  netBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFBEB',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#FDE68A',
    paddingVertical: 10,
    paddingHorizontal: spacing.md,
    marginTop: 2,
  },
  netLabel: { fontSize: 13, fontWeight: '600', color: '#92400E' },
  netValue: { fontSize: 17, fontWeight: '800', color: '#92400E' },

  diamondRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm },
  removeBtn: { height: 44, width: 28, alignItems: 'center', justifyContent: 'center', marginBottom: spacing.sm },
  addRowBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 6 },
  addRowBtnText: { color: colors.primary, fontWeight: '700', fontSize: 14 },

  helperText: { color: colors.textMuted, fontSize: 12, marginTop: 4, fontStyle: 'italic' },
  stoneAmounts: { marginTop: spacing.sm },

  moreHeader: { flexDirection: 'row', alignItems: 'center' },

  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  footerLabel: { fontSize: 11, color: colors.textMuted },
  footerValue: { fontSize: 16, fontWeight: '800', color: colors.text },
  saveBtn: {
    flex: 1,
    maxWidth: 220,
    backgroundColor: colors.primary,
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  saveBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalCard: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#fff',
    borderRadius: 20,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
  },
  successTitle: { fontSize: 20, fontWeight: '700', color: colors.text, textAlign: 'center' },
  successSub: { fontSize: 14, color: colors.textMuted, textAlign: 'center', marginTop: 4 },
  successCode: { fontSize: 13, color: colors.textMuted, textAlign: 'center', marginTop: 2 },
  successNote: { fontSize: 12, color: colors.textMuted, textAlign: 'center', marginTop: spacing.md, fontStyle: 'italic' },
  viewNowBtn: { marginTop: spacing.lg, paddingVertical: 10, paddingHorizontal: 20 },
  viewNowBtnText: { color: colors.primary, fontWeight: '700', fontSize: 14 },
});