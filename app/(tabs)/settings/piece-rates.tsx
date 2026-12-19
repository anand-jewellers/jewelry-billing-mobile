// app\(tabs)\settings\piece-rates.tsx

import { useCallback, useState } from 'react';
import { View, Text, FlatList, ActivityIndicator, StyleSheet } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Card, Button, Input } from '../../../src/components/ui';
import { FormSheet, SelectField } from '../../../src/components/master';
import { ManageListItem } from '../../../src/components/master/ManageListItem';
import { colors, spacing } from '../../../src/theme';
import {
  listPurities,
  listPieceRates,
  createPieceRate,
  updatePieceRate,
  deletePieceRate,
} from '../../../src/lib/api/settings';
import type { Purity, PieceRate } from '../../../src/types/settings';

// Same rule the invoice sheet and product pages use for "GOLD - PR" / "SILVER - PR".
const isPieceName = (name?: string | null) => !!name && /\bPR\b|piece\s*rate/i.test(name);

export default function PieceRatesScreen() {
  const [purities, setPurities] = useState<Purity[]>([]);
  const [rates, setRates] = useState<PieceRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<PieceRate | null>(null);
  const [purityId, setPurityId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    Promise.all([listPurities(), listPieceRates()])
      .then(([p, r]) => {
        setPurities(p.filter((x) => isPieceName(x.name)));
        setRates(r);
        setError(null);
      })
      .catch(() => setError('Could not load piece rates.'))
      .finally(() => setLoading(false));
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const purityOptions = purities.map((p) => ({ id: p.id, label: p.name }));
  const purityName = (id: string) => purities.find((p) => p.id === id)?.name ?? '—';

  // Hide rates whose purity was deleted.
  const visibleRates = rates.filter((r) => purities.some((p) => p.id === r.purity_id));

  const openAdd = () => {
    setEditing(null);
    setPurityId(null);
    setName('');
    setAmount('');
    setError(null);
    setSheetOpen(true);
  };

  const openEdit = (item: PieceRate) => {
    setEditing(item);
    setPurityId(item.purity_id);
    setName(item.name);
    setAmount(String(item.amount));
    setError(null);
    setSheetOpen(true);
  };

  const handleSave = async () => {
    const value = parseFloat(amount);
    if (!purityId || !name.trim() || !(value > 0)) {
      setError('Select a purity, enter a name and an amount above 0.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const input = { purity_id: purityId, name: name.trim(), amount: value };
      if (editing) await updatePieceRate(editing.id, input);
      else await createPieceRate(input);
      setSheetOpen(false);
      load();
    } catch (e: any) {
      setError(e?.message || 'Could not save.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await deletePieceRate(id);
      load();
    } catch (e: any) {
      setError(e?.message || 'Could not delete.');
    }
  };

  return (
    <View style={styles.screen}>
      {error && !sheetOpen && <Text style={styles.error}>{error}</Text>}

      {loading ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: spacing.xl }} />
      ) : (
        <Card padded={false} style={{ flex: 1, margin: spacing.lg }}>
          <FlatList
            data={visibleRates}
            keyExtractor={(item) => item.id}
            renderItem={({ item }) => (
              <ManageListItem
                title={`${purityName(item.purity_id)} — ${item.name}`}
                subtitle={`₹${Number(item.amount).toLocaleString('en-IN')}`}
                onEdit={() => openEdit(item)}
                onDelete={() => handleDelete(item.id)}
              />
            )}
            contentContainerStyle={visibleRates.length === 0 ? { flexGrow: 1 } : undefined}
            ListEmptyComponent={
              <Text style={styles.emptyText}>
                {purities.length === 0
                  ? 'No piece-rate purity found. Create a purity named like "GOLD-PR" first.'
                  : 'No piece rates yet.'}
              </Text>
            }
          />
        </Card>
      )}

      <View style={styles.addButton}>
        <Button label="Add Piece Rate" onPress={openAdd} />
      </View>

      <FormSheet
        visible={sheetOpen}
        title={editing ? 'Edit Piece Rate' : 'Add Piece Rate'}
        onClose={() => setSheetOpen(false)}
        onSave={handleSave}
        saving={saving}
      >
        {error ? <Text style={styles.sheetError}>{error}</Text> : null}
        <SelectField
          label="Purity (PR)"
          value={purityId}
          options={purityOptions}
          onChange={setPurityId}
          placeholder="Select GOLD-PR / SILVER-PR"
        />
        <Input label="Name" value={name} onChangeText={setName} placeholder="e.g. A" />
        <Input
          label="Amount (₹)"
          value={amount}
          onChangeText={setAmount}
          placeholder="e.g. 1000"
          keyboardType="decimal-pad"
        />
      </FormSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  error: { fontSize: 13, color: colors.error, textAlign: 'center', marginTop: spacing.md },
  sheetError: { fontSize: 13, color: colors.error, marginBottom: spacing.sm },
  emptyText: { fontSize: 13, color: colors.textMuted, textAlign: 'center', padding: spacing.lg },
  addButton: { padding: spacing.lg },
});