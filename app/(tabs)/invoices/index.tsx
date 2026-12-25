//app\(tabs)\invoices\index.tsx

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  Pressable,
  TextInput,
  StyleSheet,
  ActivityIndicator,
  Modal,
  Alert,
  ScrollView,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, router } from 'expo-router';
import { PageGuard } from '../../../src/components/PageGuard';
import { ComponentGuard } from '../../../src/components/ComponentGuard';
import {
  Search,
  Calendar,
  X,
  CalendarDays,
  FileText,
  Footprints,
  ChevronRight,
  ChevronLeft,
  Check,
  Plus,
  Clock,
  Trash2,
  Wrench,
  Coins,
} from 'lucide-react-native';
import { CalendarModal } from '../../../src/components/ui/DateFilter';
import { colors, spacing } from '../../../src/theme';
import { useStaff } from '../../../src/context/StaffContext';
import {
  listInvoices,
  deleteInvoices,
  type InvoiceListItem,
  type ListInvoicesResult,
} from '../../../src/lib/api/invoices';
import { listRepairOrders, deleteRepairOrders, type RepairOrder } from '../../../src/lib/api/repairs';
import {
  listCashPurchases,
  deleteCashPurchases,
  type CashPurchase,
} from '../../../src/lib/api/cashPurchases';
import { purchaseModeLabel } from '../../../src/lib/purchaseReceipt';
import {
  listHeldEstimates,
  deleteHeldEstimate,
  deleteAllHeldEstimates,
  timeLeftText,
  type HeldEstimate,
} from '../../../src/lib/heldEstimates';

// Lives outside the component so it survives navigating away and back.
// Lets the list render instantly from the last result while a fresh
// copy loads in the background (same feel as the products screen).
const listCache = new Map<string, ListInvoicesResult>();

function money(n: number): string {
  return `₹${Number(n || 0).toLocaleString('en-IN')}`;
}

// Date -> YYYY-MM-DD in the DEVICE's local time zone.
// toISOString() is UTC, which would give "yesterday" between 12:00 AM and
// 5:30 AM in India, so the local parts are used instead.
function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Today's date (local time zone, YYYY-MM-DD).
function getTodayISO(): string {
  return toISODate(new Date());
}

function shortDate(d: Date): string {
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

function formatInvoiceDate(dateStr: string): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

const BADGE_PALETTES = [
  { bg: '#FFF7ED', icon: '#EA580C' },
  { bg: '#EFF6FF', icon: '#2563EB' },
  { bg: '#FDF2F8', icon: '#DB2777' },
  { bg: '#F0FDF4', icon: '#16A34A' },
  { bg: '#FAF5FF', icon: '#9333EA' },
];

function getBadgeColors(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = id.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % BADGE_PALETTES.length;
  return BADGE_PALETTES[index];
}

function getStatusBadgeStyle(status: string) {
  switch (status?.toLowerCase()) {
    case 'paid':
      return { bg: '#E6F4EA', text: '#137333', border: '#CEEAD6' };
    case 'unpaid':
    case 'cancelled':
      return { bg: '#FCE8E6', text: '#C5221F', border: '#FAD2CF' };
    case 'partial':
    case 'pending':
    default:
      return { bg: '#FEF7E0', text: '#B06000', border: '#FEEFC3' };
  }
}

const Separator = () => <View style={{ height: 12 }} />;

type InvoiceRowProps = {
  item: InvoiceListItem;
  selectMode: boolean;
  isSelected: boolean;
  onPress: (id: string, e?: any) => void;
  onLongPress: (id: string) => void;
};

const InvoiceRow = memo(function InvoiceRow({
  item, selectMode, isSelected, onPress, onLongPress,
}: InvoiceRowProps) {
  const badgeTheme = getBadgeColors(item.invoice_number || item.id);
  const statusTheme = getStatusBadgeStyle(item.payment_status);
  const isWalkIn = item.customer_name?.toLowerCase().includes('walk-in');
  const Icon = isWalkIn ? Footprints : FileText;

  return (
    <Pressable
      nativeID={`row-${item.id}`}
      style={[
        styles.invoiceCard,
        selectMode && isSelected && styles.invoiceCardSelected,
        Platform.OS === 'web' && ({ userSelect: 'none' } as any),
      ]}
      delayLongPress={250}
      onPress={(e) => onPress(item.id, e)}
      onLongPress={() => onLongPress(item.id)}
    >
      {selectMode && (
        <View style={[styles.checkbox, { marginRight: 12 }, isSelected && styles.checkboxOn]}>
          {isSelected && <Check size={13} color="#FFFFFF" strokeWidth={3} />}
        </View>
      )}

      <View style={[styles.iconBox, { backgroundColor: badgeTheme.bg }]}>
        <Icon size={16} color={badgeTheme.icon} />
      </View>

      <View style={styles.infoCol}>
        <View style={styles.numberRow}>
          <Text style={[styles.invoiceNumber, { flexShrink: 1 }]} numberOfLines={1}>
            {item.invoice_number}
          </Text>
          {item.is_edited && (
            <View style={styles.editedBadge}>
              <Text style={styles.editedBadgeText}>EDITED</Text>
            </View>
          )}
        </View>
        <View style={styles.metaRowInline}>
          <View style={styles.metaItem}>
            <CalendarDays size={13} color="#94A3B8" />
            <Text style={styles.metaText}>{formatInvoiceDate(item.invoice_date)}</Text>
          </View>
        </View>
      </View>

      <View style={styles.rightCol}>
        <Text style={styles.amountText}>
          {item.paid_amount === undefined ? '—' : money(item.paid_amount)}
        </Text>
        <View
          style={[
            styles.statusPill,
            { backgroundColor: statusTheme.bg, borderColor: statusTheme.border },
          ]}
        >
          {item.payment_status?.toLowerCase() === 'paid' && (
            <Check size={11} color={statusTheme.text} strokeWidth={3} />
          )}
          <Text style={[styles.statusText, { color: statusTheme.text }]}>
            {item.payment_status}
          </Text>
        </View>
      </View>

      {!selectMode && <ChevronRight size={18} color="#94A3B8" style={styles.chevron} />}
    </Pressable>
  );
});

export default function InvoiceListScreen() {
  // Today's date. Refreshed whenever the screen gains focus, so if the app
  // stays open past midnight the list rolls over to the new day.
  const [todayISO, setTodayISO] = useState(getTodayISO());

  // Which list is shown: invoices, or saved repair / service bills, or cash purchases
  const [view, setView] = useState<'invoices' | 'repairs' | 'purchases'>('invoices');

  // Start from the cached first page (if any) so there's no spinner on revisit.
  // Key format must match cacheKey below: search | from | to | page
  const initial = listCache.get(`|${todayISO}|${todayISO}|1`);
  const [invoices, setInvoices] = useState<InvoiceListItem[]>(initial?.rows ?? []);
  const [hasMore, setHasMore] = useState(initial?.hasMore ?? false);
  const [totalPages, setTotalPages] = useState(initial?.totalPages ?? 1);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState<string | null>(null);

  // Repair / service bills
  const [repairs, setRepairs] = useState<RepairOrder[]>([]);
  const [repairsLoading, setRepairsLoading] = useState(false);
  const [repairsError, setRepairsError] = useState<string | null>(null);
  const repairReq = useRef(0);

  // Cash purchases (old gold bought from customers - "Adagu Nagai")
  const [purchases, setPurchases] = useState<CashPurchase[]>([]);
  const [purchasesLoading, setPurchasesLoading] = useState(false);
  const [purchasesError, setPurchasesError] = useState<string | null>(null);
  const purchaseReq = useRef(0);

  // Admin + bulk delete (select mode)
  const { currentStaff, hasAccess } = useStaff();
  const isAdmin = currentStaff?.role === 'admin';
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Component-level access (admin / manager get everything via hasAccess)
  const canNew = hasAccess('invoices.new_invoice');
  const canRepair = hasAccess('invoices.repair');
  const canPurchase = hasAccess('invoices.cash_purchase');

  // If access is removed while a tab is open, fall back to the invoices tab
  useEffect(() => {
    if (view === 'repairs' && !canRepair) setView('invoices');
    if (view === 'purchases' && !canPurchase) setView('invoices');
  }, [view, canRepair, canPurchase]);

  // Search & Pagination
  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  // Date range filter.
  // No range picked (null)  -> only today's invoices are shown.
  // Range picked            -> invoices in that range are shown.
  const [rangeStart, setRangeStart] = useState<Date | null>(null);
  const [rangeEnd, setRangeEnd] = useState<Date | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [tempStart, setTempStart] = useState<Date | undefined>(undefined);
  const [tempEnd, setTempEnd] = useState<Date | undefined>(undefined);
  const hasRange = rangeStart !== null && rangeEnd !== null;

  // Held bills (4-hour temporary estimates)
  const [heldList, setHeldList] = useState<HeldEstimate[]>([]);
  const [heldOpen, setHeldOpen] = useState(false);
  const [newMenuOpen, setNewMenuOpen] = useState(false);

  const insets = useSafeAreaInsets();
  // Keeps bottom sheets clear of the Android nav buttons / gesture bar
  const sheetBottomPad = Math.max(insets.bottom, Platform.OS === 'android' ? 48 : 20) + 12;

  // Debounce typing
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchText.trim());
      setCurrentPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [searchText]);

  // Ignore stale responses
  const reqId = useRef(0);

  // Today by default, or the picked range
  const fromISO = hasRange ? toISODate(rangeStart as Date) : todayISO;
  const toISO = hasRange ? toISODate(rangeEnd as Date) : todayISO;
  const cacheKey = `${debouncedSearch}|${fromISO}|${toISO}|${currentPage}`;

  // Selection only makes sense for the page/filter currently on screen,
  // so it resets whenever the page, search or date changes.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [cacheKey]);

  const fetchPage = useCallback(async () => {
    const id = ++reqId.current;

    // Show cached data immediately if we have it; otherwise show the spinner.
    const cached = listCache.get(cacheKey);
    if (cached) {
      setInvoices(cached.rows);
      setHasMore(cached.hasMore);
      setTotalPages(cached.totalPages);
      setLoading(false);
    } else {
      setLoading(true);
    }

    try {
      const t0 = Date.now();
      const res = await listInvoices({
        search: debouncedSearch || undefined,
        fromDate: fromISO || undefined,
        toDate: toISO || undefined,
        page: currentPage,
      });
      if (__DEV__) console.log('[invoices] listInvoices ms', Date.now() - t0);

      listCache.set(cacheKey, res);
      if (id !== reqId.current) return;
      setInvoices(res.rows);
      setHasMore(res.hasMore);
      setTotalPages(res.totalPages);
      setError(null);
    } catch {
      if (id === reqId.current) setError('Could not load invoices.');
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [cacheKey, debouncedSearch, fromISO, toISO, currentPage]);

  // One fetch whenever a filter or page changes
  useEffect(() => {
    fetchPage();
  }, [fetchPage]);

  // Repair bills: load when the Repairs tab is open and the search changes
  const loadRepairs = useCallback(async () => {
    const id = ++repairReq.current;
    setRepairsLoading(true);
    try {
      const rows = await listRepairOrders(debouncedSearch);
      if (id !== repairReq.current) return;
      setRepairs(rows);
      setRepairsError(null);
    } catch {
      if (id === repairReq.current) setRepairsError('Could not load repair bills.');
    } finally {
      if (id === repairReq.current) setRepairsLoading(false);
    }
  }, [debouncedSearch]);

  useEffect(() => {
    if (view === 'repairs') loadRepairs();
  }, [view, loadRepairs]);

  // Cash purchases: load when the Purchases tab is open and the search changes
  const loadPurchases = useCallback(async () => {
    const id = ++purchaseReq.current;
    setPurchasesLoading(true);
    try {
      const rows = await listCashPurchases(debouncedSearch);
      if (id !== purchaseReq.current) return;
      setPurchases(rows);
      setPurchasesError(null);
    } catch {
      if (id === purchaseReq.current) setPurchasesError('Could not load cash purchases.');
    } finally {
      if (id === purchaseReq.current) setPurchasesLoading(false);
    }
  }, [debouncedSearch]);

  useEffect(() => {
    if (view === 'purchases') loadPurchases();
  }, [view, loadPurchases]);

  // Refresh when returning to this screen (e.g. after creating or editing an invoice).
  // Cached rows show instantly, then the fresh copy replaces them.
  // Also re-checks today's date so the default list rolls over after midnight.
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const loadRepairsRef = useRef(loadRepairs);
  loadRepairsRef.current = loadRepairs;
  const loadPurchasesRef = useRef(loadPurchases);
  loadPurchasesRef.current = loadPurchases;
  const viewRef = useRef(view);
  viewRef.current = view;
  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      setTodayISO(getTodayISO()); // changes cacheKey (and refetches) only if the day changed
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      fetchRef.current();
      if (viewRef.current === 'repairs') loadRepairsRef.current(); // e.g. after saving a repair
      if (viewRef.current === 'purchases') loadPurchasesRef.current(); // e.g. after saving a purchase
    }, [])
  );

  // Held bills: refresh on focus + every 30 seconds (this also permanently
  // deletes anything older than 4 hours).
  const refreshHeld = useCallback(async () => {
    try {
      setHeldList(await listHeldEstimates());
    } catch (e) {
      console.warn('Could not load held bills', e); // keep the last list shown
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      refreshHeld();
      const t = setInterval(refreshHeld, 30 * 1000); // pick up bills held on other devices
      return () => clearInterval(t);
    }, [refreshHeld])
  );

  // ---------------------------------------------------------
  // Date range picker handlers
  // ---------------------------------------------------------

  const openPicker = () => {
    setTempStart(rangeStart ?? undefined);
    setTempEnd(rangeEnd ?? undefined);
    setPickerOpen(true);
  };

  const handleDayPress = (day: Date) => {
    if (!tempStart || (tempStart && tempEnd)) {
      setTempStart(day);
      setTempEnd(undefined);
      return;
    }
    if (day.getTime() < tempStart.getTime()) {
      setTempStart(day);
      setTempEnd(undefined);
      return;
    }
    setTempEnd(day);
  };

  const applyRange = () => {
    setRangeStart(tempStart ?? null);
    setRangeEnd(tempEnd ?? tempStart ?? null); // single tap = one day
    setCurrentPage(1);
    setPickerOpen(false);
  };

  // Back to "today only"
  const clearRange = () => {
    setRangeStart(null);
    setRangeEnd(null);
    setCurrentPage(1);
    setPickerOpen(false);
  };

  const hasFilters = debouncedSearch !== '' || hasRange;

  const handlePrevPage = () => {
    if (currentPage > 1) setCurrentPage((p) => p - 1);
  };

  const handleNextPage = () => {
    if (hasMore) setCurrentPage((p) => p + 1);
  };

  // ---------------------------------------------------------
  // Select mode / bulk delete (admin only)
  // ---------------------------------------------------------

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Select All / Delete act on the list that is on screen (invoices or repairs)
  const selectableIds =
    view === 'repairs'
      ? repairs.map((r) => r.id)
      : view === 'purchases'
        ? purchases.map((p) => p.id)
        : invoices.map((i) => i.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedIds.has(id));

  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? new Set() : new Set(selectableIds));
  };

  // ---------------------------------------------------------
  // Long press + Shift selection (admin only)
  // ---------------------------------------------------------
  const anchorIdRef = useRef<string | null>(null); // where the range starts
  const cursorIdRef = useRef<string | null>(null); // where it currently ends
  const shiftRef = useRef(false);

  function idsBetween(a: string, b: string) {
    const i = selectableIds.indexOf(a);
    const j = selectableIds.indexOf(b);
    if (i === -1 || j === -1) return [b];
    return selectableIds.slice(Math.min(i, j), Math.max(i, j) + 1);
  }

  function extendTo(targetId: string) {
    const saved = anchorIdRef.current;
    const valid = selectMode && !!saved && selectableIds.includes(saved);
    const anchor = valid ? saved! : targetId;
    const oldRange =
      valid && cursorIdRef.current ? idsBetween(anchor, cursorIdRef.current) : [];
    const newRange = idsBetween(anchor, targetId);

    anchorIdRef.current = anchor;
    cursorIdRef.current = targetId;
    setSelectMode(true);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      oldRange.forEach((id) => next.delete(id));
      newRange.forEach((id) => next.add(id));
      return next;
    });
  }

  function handleRowPress(id: string, open: () => void, e?: any) {
    if (isAdmin && Platform.OS === 'web' && (shiftRef.current || e?.nativeEvent?.shiftKey)) {
      extendTo(id);
    } else if (selectMode) {
      anchorIdRef.current = id;
      cursorIdRef.current = id;
      toggleSelect(id);
    } else {
      open();
    }
  }

  // Stable functions, so memoized rows don't re-render needlessly
  const pressRef = useRef<(id: string, e?: any) => void>(() => { });
  pressRef.current = (id, e) =>
    handleRowPress(id, () => router.push(`/invoices/${id}`), e);

  const longPressRef = useRef<(id: string) => void>(() => { });
  longPressRef.current = handleRowLongPress;

  const onRowPress = useCallback((id: string, e?: any) => pressRef.current(id, e), []);
  const onRowLongPress = useCallback((id: string) => longPressRef.current(id), []);

  function handleRowLongPress(id: string) {
    if (!isAdmin || selectMode) return;
    anchorIdRef.current = id;
    cursorIdRef.current = id;
    setSelectMode(true);
    setSelectedIds(new Set([id]));
  }

  // Shift + Up / Down arrows
  const keyHandlerRef = useRef<(e: any) => void>(() => { });
  keyHandlerRef.current = (e: any) => {
    if (!isAdmin || !e.shiftKey || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    if (['INPUT', 'TEXTAREA'].includes(e.target?.tagName) || !selectableIds.length) return;
    e.preventDefault();

    const current = selectMode ? selectableIds.indexOf(cursorIdRef.current ?? '') : -1;
    const step = e.key === 'ArrowDown' ? 1 : -1;
    const index =
      current === -1 ? 0 : Math.min(Math.max(current + step, 0), selectableIds.length - 1);
    const id = selectableIds[index];

    extendTo(id);
    (globalThis as any).document
      ?.getElementById(`row-${id}`)
      ?.scrollIntoView({ block: 'nearest' });
  };

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== 'web') return;
      const track = (e: any) => { shiftRef.current = e.shiftKey; };
      const onKeyDown = (e: any) => { track(e); keyHandlerRef.current(e); };
      const reset = () => { shiftRef.current = false; };

      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', track);
      window.addEventListener('mousedown', track, true);
      window.addEventListener('blur', reset);
      return () => {
        reset();
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', track);
        window.removeEventListener('mousedown', track, true);
        window.removeEventListener('blur', reset);
      };
    }, [])
  );

  const handleDeleteSelected = () => {
    if (!isAdmin || !currentStaff || selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);

    // ---- Repairs tab ----
    if (view === 'repairs') {
      Alert.alert(
        `Delete ${ids.length} repair bill${ids.length > 1 ? 's' : ''}?`,
        'The saved receipts will be permanently removed. This cannot be undone.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: async () => {
              setBulkDeleting(true);
              try {
                await deleteRepairOrders(ids);
                exitSelectMode();
                await loadRepairsRef.current();
              } catch (e: any) {
                Alert.alert('Could not delete', e?.message ?? 'Unknown error');
              } finally {
                setBulkDeleting(false);
              }
            },
          },
        ]
      );
      return;
    }

    // ---- Purchases tab ----
    if (view === 'purchases') {
      Alert.alert(
        `Delete ${ids.length} purchase receipt${ids.length > 1 ? 's' : ''}?`,
        'The saved receipts will be permanently removed. This cannot be undone.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: async () => {
              setBulkDeleting(true);
              try {
                await deleteCashPurchases(ids);
                exitSelectMode();
                await loadPurchasesRef.current();
              } catch (e: any) {
                Alert.alert('Could not delete', e?.message ?? 'Unknown error');
              } finally {
                setBulkDeleting(false);
              }
            },
          },
        ]
      );
      return;
    }

    // ---- Invoices tab ----
    Alert.alert(
      `Delete ${ids.length} invoice${ids.length > 1 ? 's' : ''}?`,
      'The billed products will be marked available again and all details of ' +
      'these invoices (items, charges, payments, exchange) will be permanently ' +
      'removed. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            setBulkDeleting(true);
            try {
              await deleteInvoices(ids, currentStaff.id);
              listCache.clear(); // cached pages still contain the deleted invoices
              const wholePageGone = ids.length >= invoices.length;
              exitSelectMode();
              if (wholePageGone && currentPage > 1) {
                setCurrentPage((p) => p - 1); // triggers its own fetch
              } else {
                await fetchRef.current();
              }
            } catch (e: any) {
              Alert.alert('Could not delete', e?.message ?? 'Unknown error');
            } finally {
              setBulkDeleting(false);
            }
          },
        },
      ]
    );
  };

  // ---------------------------------------------------------
  // Held bills handlers
  //
  // Not billed yet -> Resume: opens fully editable.
  // Already billed -> Print: opens locked (print only), handled by
  // new.tsx via the saved billedInvoiceNumber.
  // ---------------------------------------------------------

  const openHeld = (h: HeldEstimate) => {
    setHeldOpen(false);
    router.push(`/invoices/new?heldId=${h.id}`);
  };

  const handleDeleteHeld = (h: HeldEstimate) => {
    Alert.alert('Delete held bill?', `${h.label} — ₹${h.grandTotal.toLocaleString('en-IN')}`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteHeldEstimate(h.id);
          } catch (e: any) {
            Alert.alert('Could not delete', e?.message ?? 'Unknown error');
          }
          await refreshHeld();
        },
      },
    ]);
  };

  const handleDeleteAllHeld = () => {
    Alert.alert(
      'Delete all held bills?',
      `All ${heldList.length} held bill(s) will be permanently removed.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete all',
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteAllHeldEstimates();
            } catch (e: any) {
              Alert.alert('Could not delete', e?.message ?? 'Unknown error');
            }
            await refreshHeld();
          },
        },
      ]
    );
  };

  return (
    <PageGuard pageKey="invoices">
      <View style={styles.screen}>
        {/* Search Bar + date filter button (date filter is for the Invoices tab only) */}
        <View style={styles.toolbar}>
          <View style={styles.searchBar}>
            <Search size={18} color="#94A3B8" />
            <TextInput
              style={styles.searchInput}
              placeholder={
                view === 'invoices'
                  ? 'Search invoice no or customer name'
                  : 'Search name, phone or invoice no.'
              }
              placeholderTextColor="#94A3B8"
              value={searchText}
              onChangeText={setSearchText}
            />
            {searchText.length > 0 && (
              <Pressable onPress={() => setSearchText('')} hitSlop={8}>
                <X size={16} color="#94A3B8" />
              </Pressable>
            )}
          </View>

          {/* Date filter button */}
          {view === 'invoices' && (
            <Pressable
              style={[styles.calendarButton, hasRange && styles.calendarButtonActive]}
              onPress={openPicker}
            >
              <Calendar size={20} color={hasRange ? colors.primary : '#334155'} />
            </Pressable>
          )}
        </View>

        {/* Invoices / Repairs / Purchases switch.
            Repairs and Purchases tabs follow their access keys; the whole
            switch is hidden when neither is allowed. */}
        {(canRepair || canPurchase) && (
          <View style={styles.segment}>
            <Pressable
              style={[styles.segBtn, view === 'invoices' && styles.segBtnOn]}
              onPress={() => {
                exitSelectMode();
                setView('invoices');
              }}
            >
              <Text style={[styles.segText, view === 'invoices' && styles.segTextOn]}>Invoices</Text>
            </Pressable>
            {canRepair && (
              <Pressable
                style={[styles.segBtn, view === 'repairs' && styles.segBtnOn]}
                onPress={() => {
                  exitSelectMode();
                  setView('repairs');
                }}
              >
                <Text style={[styles.segText, view === 'repairs' && styles.segTextOn]}>Repairs</Text>
              </Pressable>
            )}
            {canPurchase && (
              <Pressable
                style={[styles.segBtn, view === 'purchases' && styles.segBtnOn]}
                onPress={() => {
                  exitSelectMode();
                  setView('purchases');
                }}
              >
                <Text style={[styles.segText, view === 'purchases' && styles.segTextOn]}>Purchases</Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Active date filter pill (tap X to go back to today only) */}
        {/* {view === 'invoices' && hasRange && (
          <View style={styles.activeFilterRow}>
            <View style={styles.activeFilterPill}>
              <Text style={styles.activeFilterText}>
                {shortDate(rangeStart as Date)} - {shortDate(rangeEnd as Date)}
              </Text>
              <Pressable onPress={clearRange} hitSlop={8}>
                <X size={14} color="#0F172A" />
              </Pressable>
            </View>
          </View>
        )} */}

        {/* Top row: Held Bills + Delete, or Cancel + Delete while selecting */}
        {((view === 'invoices' && canNew) || isAdmin) && (
          <View style={styles.heldBtnRow}>
            {view === 'invoices' && canNew && !selectMode && (
              <Pressable
                style={styles.heldBtn}
                onPress={() => {
                  refreshHeld();
                  setHeldOpen(true);
                }}
              >
                <Clock size={16} color={colors.primary} />
                <Text style={styles.heldBtnText}>Held Bills</Text>
                {heldList.length > 0 && (
                  <View style={styles.heldBadge}>
                    <Text style={styles.heldBadgeText}>{heldList.length}</Text>
                  </View>
                )}
              </Pressable>
            )}

            {isAdmin && !selectMode && (
              <Pressable style={styles.deleteModeBtn} onPress={() => setSelectMode(true)}>
                <Trash2 size={16} color="#C5221F" />
                <Text style={styles.deleteModeText}>Delete</Text>
              </Pressable>
            )}

            {isAdmin && selectMode && (
              <View style={styles.selectActions}>
                <Pressable style={styles.cancelBtn} onPress={exitSelectMode} disabled={bulkDeleting}>
                  <X size={16} color="#DC2626" />
                  <Text style={styles.cancelText}>Cancel</Text>
                </Pressable>

                <Pressable
                  style={[styles.confirmDeleteBtn, selectedIds.size === 0 && { opacity: 0.4 }]}
                  onPress={handleDeleteSelected}
                  disabled={selectedIds.size === 0 || bulkDeleting}
                >
                  {bulkDeleting ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <Trash2 size={16} color="#FFFFFF" />
                      <Text style={styles.confirmDeleteText}>Delete</Text>
                    </>
                  )}
                </Pressable>
              </View>
            )}
          </View>
        )}

        {/* Select All card (same style as Products) */}
        {isAdmin && selectMode && (
          <Pressable style={styles.selectBar} onPress={toggleSelectAll}>
            <View style={[styles.radio, allSelected && styles.radioOn]}>
              {allSelected && <Check size={14} color="#FFFFFF" strokeWidth={3} />}
            </View>
            <Text style={styles.selectAllText}>Select All ({selectableIds.length})</Text>
            <Text style={styles.selectCount}>{selectedIds.size} selected</Text>
          </Pressable>
        )}

        {/* Held Bills list */}
        <Modal
          visible={heldOpen}
          animationType="slide"
          transparent
          onRequestClose={() => setHeldOpen(false)}
        >
          <View style={styles.modalBackdrop}>
            <View style={[styles.modalSheet, { paddingBottom: sheetBottomPad }]}>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Held Bills ({heldList.length})</Text>
                <Pressable onPress={() => setHeldOpen(false)} hitSlop={8}>
                  <X size={22} color="#0F172A" />
                </Pressable>
              </View>

              {heldList.length > 0 && (
                <Pressable style={styles.deleteAllBtn} onPress={handleDeleteAllHeld}>
                  <Trash2 size={16} color="#C5221F" />
                  <Text style={styles.deleteAllText}>Delete All</Text>
                </Pressable>
              )}

              <ScrollView contentContainerStyle={{ paddingBottom: 8 }}>
                {heldList.length === 0 ? (
                  <Text style={styles.emptyText}>No held bills.</Text>
                ) : (
                  heldList.map((h) => (
                    <View key={h.id} style={styles.heldCard}>
                      <Pressable style={{ flex: 1 }} onPress={() => openHeld(h)}>
                        <Text style={styles.heldName}>{h.label}</Text>
                        <Text style={styles.heldMeta}>
                          ₹{h.grandTotal.toLocaleString('en-IN')} · {h.data.items.length} item
                          {h.data.items.length > 1 ? 's' : ''} · {timeLeftText(h.expiresAt)}
                        </Text>
                        {h.billedInvoiceNumber ? (
                          <Text style={styles.heldBilled}>
                            ✓ Billed · {h.billedInvoiceNumber} · print only
                          </Text>
                        ) : null}
                      </Pressable>
                      <Pressable style={styles.heldResumeBtn} onPress={() => openHeld(h)}>
                        <Text style={styles.heldResumeText}>
                          {h.billedInvoiceNumber ? 'Print' : 'Resume'}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => handleDeleteHeld(h)}
                        hitSlop={8}
                        style={{ marginLeft: 10 }}
                      >
                        <Trash2 size={18} color="#94A3B8" />
                      </Pressable>
                    </View>
                  ))
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>

        {/* Date Range Modal */}
        <CalendarModal
          visible={pickerOpen}
          onClose={() => setPickerOpen(false)}
          mode="range"
          rangeStart={tempStart}
          rangeEnd={tempEnd}
          onDayPress={handleDayPress}
          onApplyRange={applyRange}
          title="Select date range"
          maximumDate={new Date()}
        />

        {/* "+" menu: New Invoice / Repair & Service / Cash Purchase
            Each option only shows when the staff member has its access key. */}
        <Modal
          visible={newMenuOpen}
          animationType="slide"
          transparent
          statusBarTranslucent
          onRequestClose={() => setNewMenuOpen(false)}
        >
          <Pressable style={styles.modalBackdrop} onPress={() => setNewMenuOpen(false)}>
            <Pressable
              style={[styles.modalSheet, { paddingBottom: sheetBottomPad }]}
              onPress={() => { }}
            >
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Create new</Text>
                <Pressable onPress={() => setNewMenuOpen(false)} hitSlop={8}>
                  <X size={22} color="#0F172A" />
                </Pressable>
              </View>

              <ComponentGuard pageKey="invoices.new_invoice">
                <Pressable
                  style={styles.newOption}
                  onPress={() => {
                    setNewMenuOpen(false);
                    router.push('/invoices/new');
                  }}
                >
                  <View style={[styles.newOptionIcon, { backgroundColor: '#EFF6FF' }]}>
                    <FileText size={20} color="#2563EB" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.newOptionTitle}>New Invoice</Text>
                    <Text style={styles.newOptionSub}>Bill jewellery to a customer</Text>
                  </View>
                  <ChevronRight size={18} color="#94A3B8" />
                </Pressable>
              </ComponentGuard>

              <ComponentGuard pageKey="invoices.repair">
                <Pressable
                  style={styles.newOption}
                  onPress={() => {
                    setNewMenuOpen(false);
                    router.push('/invoices/repair');
                  }}
                >
                  <View style={[styles.newOptionIcon, { backgroundColor: '#FFF7ED' }]}>
                    <Wrench size={20} color="#EA580C" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.newOptionTitle}>Repair / Service</Text>
                    <Text style={styles.newOptionSub}>Take an item for repair and give a receipt</Text>
                  </View>
                  <ChevronRight size={18} color="#94A3B8" />
                </Pressable>
              </ComponentGuard>

              <ComponentGuard pageKey="invoices.cash_purchase">
                <Pressable
                  style={styles.newOption}
                  onPress={() => {
                    setNewMenuOpen(false);
                    router.push('/invoices/purchase');
                  }}
                >
                  <View style={[styles.newOptionIcon, { backgroundColor: '#FEF7E0' }]}>
                    <Coins size={20} color="#B06000" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.newOptionTitle}>Cash Purchase</Text>
                    <Text style={styles.newOptionSub}>Buy old gold / silver from a customer</Text>
                  </View>
                  <ChevronRight size={18} color="#94A3B8" />
                </Pressable>
              </ComponentGuard>
            </Pressable>
          </Pressable>
        </Modal>

        {/* ===================== INVOICES TAB ===================== */}
        {view === 'invoices' && error && <Text style={styles.errorText}>{error}</Text>}

        {/* Invoice List (today by default, or the selected date range) */}
        {view === 'invoices' &&
          (loading ? (
            <ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xl }} />
          ) : (
            <FlatList
              data={invoices}
              extraData={{ selectMode, selectedIds }}
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.listContent}
              showsVerticalScrollIndicator={false}
              ItemSeparatorComponent={Separator}
              renderItem={({ item }) => (
                <InvoiceRow
                  item={item}
                  selectMode={selectMode}
                  isSelected={selectedIds.has(item.id)}
                  onPress={onRowPress}
                  onLongPress={onRowLongPress}
                />
              )}

              ListFooterComponent={
                invoices.length > 0 ? (
                  <View style={styles.paginationContainer}>
                    <Pressable
                      style={[styles.pageButton, currentPage === 1 && styles.pageButtonDisabled]}
                      onPress={handlePrevPage}
                      disabled={currentPage === 1}
                    >
                      <ChevronLeft size={16} color={currentPage === 1 ? '#CBD5E1' : '#0F172A'} />
                      <Text
                        style={[
                          styles.pageButtonText,
                          currentPage === 1 && styles.pageButtonTextDisabled,
                        ]}
                      >
                        Previous
                      </Text>
                    </Pressable>

                    <View style={styles.pageInfoWrap}>
                      <Text style={styles.pageInfoText}>
                        Page <Text style={styles.pageInfoBold}>{currentPage}</Text> of{' '}
                        <Text style={styles.pageInfoBold}>{totalPages}</Text>
                      </Text>
                    </View>

                    <Pressable
                      style={[styles.pageButton, !hasMore && styles.pageButtonDisabled]}
                      onPress={handleNextPage}
                      disabled={!hasMore}
                    >
                      <Text
                        style={[
                          styles.pageButtonText,
                          !hasMore && styles.pageButtonTextDisabled,
                        ]}
                      >
                        Next
                      </Text>
                      <ChevronRight size={16} color={!hasMore ? '#CBD5E1' : '#0F172A'} />
                    </Pressable>
                  </View>
                ) : null
              }
              ListEmptyComponent={
                <Text style={styles.emptyText}>
                  {hasFilters ? 'No invoices match your search / date.' : 'No invoices today.'}
                </Text>
              }
            />
          ))}

        {/* ===================== REPAIRS TAB ===================== */}
        {view === 'repairs' && repairsError && <Text style={styles.errorText}>{repairsError}</Text>}

        {view === 'repairs' &&
          (repairsLoading && repairs.length === 0 ? (
            <ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xl }} />
          ) : (
            <FlatList
              data={repairs}
              extraData={{ selectMode, selectedIds }}
              keyExtractor={(r) => r.id}
              contentContainerStyle={styles.listContent}
              showsVerticalScrollIndicator={false}
              refreshing={repairsLoading}
              onRefresh={loadRepairs}
              ItemSeparatorComponent={() => <View style={{ height: 12 }} />}
              renderItem={({ item }) => {
                const delivered = item.status === 'delivered';
                const bal = Math.max(0, item.charge - item.advance - item.final_payment);
                const statusTheme = getStatusBadgeStyle(
                  delivered ? 'paid' : item.advance > 0 ? 'partial' : 'unpaid'
                );
                const isSelected = selectedIds.has(item.id);

                return (
                  <Pressable
                    nativeID={`row-${item.id}`}
                    style={[
                      styles.invoiceCard,
                      selectMode && isSelected && styles.invoiceCardSelected,
                      Platform.OS === 'web' && ({ userSelect: 'none' } as any),
                    ]}
                    onPress={(e) =>
                      handleRowPress(item.id, () => router.push(`/invoices/repair?id=${item.id}`), e)
                    }
                    onLongPress={() => handleRowLongPress(item.id)}
                  >
                    {/* Checkbox (select mode only) */}
                    {selectMode && (
                      <View
                        style={[styles.checkbox, { marginRight: 12 }, isSelected && styles.checkboxOn]}
                      >
                        {isSelected && <Check size={13} color="#FFFFFF" strokeWidth={3} />}
                      </View>
                    )}

                    <View style={[styles.iconBox, { backgroundColor: '#FFF7ED' }]}>
                      <Wrench size={16} color="#EA580C" />
                    </View>

                    <View style={styles.infoCol}>
                      <Text style={styles.invoiceNumber} numberOfLines={1}>
                        {item.customer_name}
                      </Text>
                      <Text style={styles.metaText} numberOfLines={1}>
                        {item.item}
                      </Text>
                      <View style={styles.metaRowInline}>
                        <View style={styles.metaItem}>
                          <CalendarDays size={13} color="#94A3B8" />
                          <Text style={styles.metaText} numberOfLines={1}>
                            {item.receipt_no} · {formatInvoiceDate(item.created_at)}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View style={styles.rightCol}>
                      <Text style={styles.amountText}>{money(item.charge)}</Text>
                      <View
                        style={[
                          styles.statusPill,
                          { backgroundColor: statusTheme.bg, borderColor: statusTheme.border },
                        ]}
                      >
                        {delivered && <Check size={11} color={statusTheme.text} strokeWidth={3} />}
                        <Text style={[styles.statusText, { color: statusTheme.text }]}>
                          {delivered ? 'Delivered' : `Due ${money(bal)}`}
                        </Text>
                      </View>
                    </View>

                    {!selectMode && (
                      <ChevronRight size={18} color="#94A3B8" style={styles.chevron} />
                    )}
                  </Pressable>
                );
              }}
              ListEmptyComponent={
                <Text style={styles.emptyText}>
                  {debouncedSearch !== ''
                    ? 'No repair bills match your search.'
                    : 'No repair bills yet.'}
                </Text>
              }
            />
          ))}

        {/* ===================== PURCHASES TAB ===================== */}
        {view === 'purchases' && purchasesError && (
          <Text style={styles.errorText}>{purchasesError}</Text>
        )}

        {view === 'purchases' &&
          (purchasesLoading && purchases.length === 0 ? (
            <ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xl }} />
          ) : (
            <FlatList
              data={purchases}
              extraData={{ selectMode, selectedIds }}
              keyExtractor={(p) => p.id}
              contentContainerStyle={styles.listContent}
              showsVerticalScrollIndicator={false}
              refreshing={purchasesLoading}
              onRefresh={loadPurchases}
              ItemSeparatorComponent={() => <View style={{ height: 12 }} />}
              renderItem={({ item }) => {
                const isSelected = selectedIds.has(item.id);
                const paidTheme = getStatusBadgeStyle('paid');
                const first = item.items[0]?.name ?? 'Old gold';
                const summary =
                  item.items.length > 1 ? `${first} +${item.items.length - 1} more` : first;

                return (
                  <Pressable
                    nativeID={`row-${item.id}`}
                    style={[
                      styles.invoiceCard,
                      selectMode && isSelected && styles.invoiceCardSelected,
                      Platform.OS === 'web' && ({ userSelect: 'none' } as any),
                    ]}
                    onPress={(e) =>
                      handleRowPress(item.id, () => router.push(`/invoices/purchase?id=${item.id}`), e)
                    }
                    onLongPress={() => handleRowLongPress(item.id)}
                  >
                    {selectMode && (
                      <View
                        style={[styles.checkbox, { marginRight: 12 }, isSelected && styles.checkboxOn]}
                      >
                        {isSelected && <Check size={13} color="#FFFFFF" strokeWidth={3} />}
                      </View>
                    )}

                    <View style={[styles.iconBox, { backgroundColor: '#FEF7E0' }]}>
                      <Coins size={16} color="#B06000" />
                    </View>

                    <View style={styles.infoCol}>
                      <Text style={styles.invoiceNumber} numberOfLines={1}>
                        {item.customer_name}
                      </Text>
                      <Text style={styles.metaText} numberOfLines={1}>
                        {summary}
                      </Text>
                      <View style={styles.metaRowInline}>
                        <View style={styles.metaItem}>
                          <CalendarDays size={13} color="#94A3B8" />
                          <Text style={styles.metaText} numberOfLines={1}>
                            {item.receipt_no} · {formatInvoiceDate(item.created_at)}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View style={styles.rightCol}>
                      <Text style={styles.amountText}>{money(item.total_amount)}</Text>
                      <View
                        style={[
                          styles.statusPill,
                          { backgroundColor: paidTheme.bg, borderColor: paidTheme.border },
                        ]}
                      >
                        <Check size={11} color={paidTheme.text} strokeWidth={3} />
                        <Text style={[styles.statusText, { color: paidTheme.text }]}>
                          {purchaseModeLabel(item.payment_mode)}
                        </Text>
                      </View>
                    </View>

                    {!selectMode && (
                      <ChevronRight size={18} color="#94A3B8" style={styles.chevron} />
                    )}
                  </Pressable>
                );
              }}
              ListEmptyComponent={
                <Text style={styles.emptyText}>
                  {debouncedSearch !== ''
                    ? 'No purchases match your search.'
                    : 'No cash purchases yet.'}
                </Text>
              }
            />
          ))}

        {/* Floating "+" button (hidden while selecting, or when no create access at all) */}
        {!selectMode && (canNew || canRepair || canPurchase) && (
          <View style={styles.fabWrapper}>
            <Pressable style={styles.fabButton} onPress={() => setNewMenuOpen(true)}>
              <Plus size={24} color="#FFFFFF" strokeWidth={2.5} />
            </Pressable>
            <Text style={styles.fabLabel}>New</Text>
          </View>
        )}
      </View>
    </PageGuard>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: spacing.lg,
    marginTop: spacing.md,
  },
  searchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 16,
    paddingHorizontal: 14,
    height: 48,
    shadowColor: '#000',
    shadowOpacity: 0.02,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
    elevation: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: '#0F172A',
    padding: 0,
  },

  // Invoices / Repairs switch
  segment: {
    flexDirection: 'row',
    marginHorizontal: spacing.lg,
    marginTop: 10,
    backgroundColor: '#E2E8F0',
    borderRadius: 14,
    padding: 3,
  },
  segBtn: {
    flex: 1,
    height: 36,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segBtnOn: { backgroundColor: '#FFFFFF' },
  segText: { fontSize: 13, fontWeight: '600', color: '#64748B' },
  segTextOn: { color: '#0F172A', fontWeight: '700' },

  // Date filter
  calendarButton: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.02,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
    elevation: 1,
  },
  calendarButtonActive: {
    borderColor: colors.primary,
    backgroundColor: '#FFFBEB',
  },
  activeFilterRow: {
    flexDirection: 'row',
    paddingHorizontal: spacing.lg,
    marginTop: 10,
  },
  activeFilterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
  },
  activeFilterText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#0F172A',
  },

  // Held bills + delete mode row
  heldBtnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: spacing.lg,
    marginTop: 10,
  },
  heldBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  heldBtnText: { color: colors.primary, fontWeight: '700', fontSize: 14 },
  heldBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  heldBadgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },

  // Delete mode (admin)
  deleteModeBtn: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FCE8E6',
    borderWidth: 1,
    borderColor: '#FAD2CF',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  deleteModeText: { color: '#C5221F', fontWeight: '700', fontSize: 14 },
  selectBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: spacing.lg,
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  selectAllBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
  selectCount: { fontSize: 13, fontWeight: '600', color: '#64748B' },
  selectAllText: { flex: 1, fontSize: 14, fontWeight: '700', color: '#0F172A' },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkboxOn: { backgroundColor: '#C5221F', borderColor: '#C5221F' },
  selectActions: { marginLeft: 'auto', flexDirection: 'row', gap: 10 },
  cancelBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FCA5A5',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  cancelText: { color: '#DC2626', fontWeight: '700', fontSize: 14 },
  confirmDeleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minWidth: 96,
    backgroundColor: '#C5221F',
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  confirmDeleteText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },

  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.45)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: '#F8FAFC',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: spacing.lg,
    maxHeight: '80%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  modalTitle: { fontSize: 17, fontWeight: '800', color: '#0F172A' },
  deleteAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: '#FAD2CF',
    backgroundColor: '#FCE8E6',
    borderRadius: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  deleteAllText: { color: '#C5221F', fontWeight: '700', fontSize: 14 },
  heldCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    padding: 12,
    marginBottom: 10,
  },
  heldName: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  heldMeta: { fontSize: 12, color: '#64748B', marginTop: 2 },
  heldBilled: { fontSize: 12, fontWeight: '700', color: '#137333', marginTop: 2 },
  heldResumeBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.primary,
    marginLeft: 10,
  },
  heldResumeText: { color: colors.primary, fontWeight: '700', fontSize: 13 },

  listContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: 100,
  },
  invoiceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    padding: 14,
    shadowColor: '#000',
    shadowOpacity: 0.03,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 8,
    elevation: 1,
  },
  invoiceCardSelected: {
    borderColor: '#C5221F',
    backgroundColor: '#FFF5F5',
  },
  iconBox: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoCol: {
    flex: 1,
    marginLeft: 12,
    justifyContent: 'center',
  },
  invoiceNumber: {
    fontSize: 15,
    fontWeight: '700',
    color: '#0F172A',
    letterSpacing: -0.2,
  },

  // Invoice number + "EDITED" label on one line
  numberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  editedBadge: {
    backgroundColor: '#FFF4E5',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderWidth: 1,
    borderColor: '#F5C27A',
  },
  editedBadgeText: { color: '#8A5300', fontSize: 10, fontWeight: '800' },

  metaRowInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1,
  },
  metaText: {
    fontSize: 12,
    color: '#64748B',
    fontWeight: '400',
  },
  rightCol: {
    alignItems: 'flex-end',
    justifyContent: 'center',
    marginLeft: 8,
  },
  amountText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: -0.3,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 4,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'capitalize',
  },
  chevron: {
    marginLeft: 8,
  },
  paginationContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    marginTop: 18,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  pageButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#000',
    shadowOpacity: 0.02,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
    elevation: 1,
  },
  pageButtonDisabled: {
    backgroundColor: '#F8FAFC',
    borderColor: '#F1F5F9',
    elevation: 0,
    shadowOpacity: 0,
  },
  pageButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0F172A',
  },
  pageButtonTextDisabled: {
    color: '#CBD5E1',
  },
  pageInfoWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  pageInfoText: {
    fontSize: 13,
    color: '#64748B',
  },
  pageInfoBold: {
    fontWeight: '700',
    color: '#0F172A',
  },
  fabWrapper: {
    position: 'absolute',
    bottom: 24,
    right: 20,
    alignItems: 'center',
  },
  fabButton: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#1E3A8A',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#1E3A8A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 8,
    elevation: 6,
  },
  fabLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: '#1E3A8A',
    marginTop: 3,
  },
  errorText: {
    fontSize: 13,
    color: colors.error,
    textAlign: 'center',
    marginTop: spacing.md,
  },
  emptyText: {
    fontSize: 13,
    color: '#94A3B8',
    textAlign: 'center',
    padding: spacing.xl,
  },

  // "+" create menu
  newOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#F1F5F9',
    padding: 14,
    marginBottom: 10,
  },
  newOptionIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  newOptionTitle: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  newOptionSub: { fontSize: 12, color: '#64748B', marginTop: 2 },
});