// app\(tabs)\settings\invoice-settings.tsx

import { useEffect, useState } from 'react';
import { ScrollView, Text, View, ActivityIndicator, StyleSheet, Pressable } from 'react-native';
import { Card, Input, Button } from '../../../src/components/ui';
import { ToggleRow } from '../../../src/components/master';
import { colors, spacing } from '../../../src/theme';
import { getInvoiceSettings, updateInvoiceSettings } from '../../../src/lib/api/settings';
import type { InvoiceSettings } from '../../../src/types/settings';
import { Image, Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { File } from 'expo-file-system';
import { supabase } from '../../../src/lib/supabaseClient';
import { compressImageUnder50KB } from '../../../src/lib/imageCompression';


const QR_BUCKET = 'company-assets';

async function uploadQrToStorage(localUri: string, slot: number): Promise<string> {
  const small = await compressImageUnder50KB(localUri, {
    startWidth: 500,
    minWidth: 300,
    maxBytes: 100 * 1024,
  });

  let bytes: Uint8Array;
  if (Platform.OS === 'web') {
    const res = await fetch(small.uri);
    bytes = new Uint8Array(await res.arrayBuffer());
  } else {
    bytes = await new File(small.uri).bytes();
  }

  const path = `qr/invoice-qr-${slot}.jpg`;
  const { error } = await supabase.storage
    .from(QR_BUCKET)
    .upload(path, bytes, { contentType: 'image/jpeg', upsert: true });
  if (error) throw error;

  const { data } = supabase.storage.from(QR_BUCKET).getPublicUrl(path);
  return `${data.publicUrl}?v=${Date.now()}`;
}

const QR_SLOTS = [
  { title: 'QR 1 (Left)', url: 'qr_image_url', name: 'qr_name' },
  { title: 'QR 2 (Center)', url: 'qr_image_url_2', name: 'qr_name_2' },
  { title: 'QR 3 (Right)', url: 'qr_image_url_3', name: 'qr_name_3' },
] as const;



const emptyForm: Omit<InvoiceSettings, 'id'> = {
  invoice_prefix: 'INV',
  invoice_number_format: '{PREFIX}-{YYYY}-{SEQ:6}',
  starting_number: 1,
  invoice_footer: '',
  terms_and_conditions: '',
  show_logo: true,
  show_header: true,   // NEW
  show_footer: true,   // NEW
  show_huid: true,
  show_weight: true,
  show_making_charges: true,
  show_value_added_charges: true,
  print_size: 'A4',
  a5_orientation: 'landscape',
  qr_image_url: null,
  qr_name: '',
  qr_image_url_2: null,
  qr_name_2: '',
  qr_image_url_3: null,
  qr_name_3: '',
};

export default function InvoiceSettingsScreen() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [form, setForm] = useState(emptyForm);

  useEffect(() => {
    getInvoiceSettings()
      .then((data) => setForm({ ...emptyForm, ...data }))
      .catch(() => setError('Could not load invoice settings.'))
      .finally(() => setLoading(false));
  }, []);

  const pickQr = async (key: (typeof QR_SLOTS)[number]['url']) => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setError('Photo library permission was denied.');
      return;
    }
    const r = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 1,
    });
    if (r.canceled || !r.assets?.[0]?.uri) return;
    setError(null);
    setSaved(false);
    setForm((f) => ({ ...f, [key]: r.assets[0].uri }));
  };

  const removeQr = (key: (typeof QR_SLOTS)[number]['url']) =>
    setForm((f) => ({ ...f, [key]: null }));

  const handleSave = async () => {
    setError(null);
    setSaved(false);
    setSaving(true);
    try {
      const next: any = { ...form };
      for (let i = 0; i < QR_SLOTS.length; i++) {
        const key = QR_SLOTS[i].url;
        const val = next[key] as string | null;
        if (val && /^(file:|content:|blob:|ph:)/.test(val)) {
          next[key] = await uploadQrToStorage(val, i + 1);
        }
      }
      await updateInvoiceSettings(next);
      setForm(next);
      setSaved(true);
    } catch (e) {
      console.error('Invoice settings save failed:', e);
      setError('Could not save. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ScrollView style={styles.screen} contentContainerStyle={{ padding: spacing.lg }}>
      <Card style={{ marginBottom: spacing.lg }}>
        {error && <Text style={styles.error}>{error}</Text>}
        {saved && <Text style={styles.success}>Saved.</Text>}

        <Input
          label="Invoice Prefix"
          value={form.invoice_prefix}
          onChangeText={(v) => setForm((f) => ({ ...f, invoice_prefix: v }))}
          autoCapitalize="characters"
        />
        <Input
          label="Number Format"
          value={form.invoice_number_format}
          onChangeText={(v) => setForm((f) => ({ ...f, invoice_number_format: v }))}
        />
        <Input
          label="Starting Number"
          value={form.starting_number.toString()}
          onChangeText={(v) => setForm((f) => ({ ...f, starting_number: parseInt(v, 10) || 1 }))}
          keyboardType="number-pad"
        />
        <Input
          label="Invoice Footer"
          value={form.invoice_footer ?? ''}
          onChangeText={(v) => setForm((f) => ({ ...f, invoice_footer: v }))}
          multiline
        />
        <Input
          label="Terms & Conditions"
          value={form.terms_and_conditions ?? ''}
          onChangeText={(v) => setForm((f) => ({ ...f, terms_and_conditions: v }))}
          multiline
          style={{ minHeight: 80, textAlignVertical: 'top' }}
        />
      </Card>

      <Card style={{ marginBottom: spacing.lg }}>
        <ChoiceRow
          label="Print Size"
          value={form.print_size}
          options={[
            { value: 'A4', label: 'A4' },
            { value: 'A5', label: 'A5' },
          ]}
          onChange={(v) => setForm((f) => ({ ...f, print_size: v }))}
        />
        {form.print_size === 'A5' && (
          <ChoiceRow
            label="A5 Dimension"
            value={form.a5_orientation}
            options={[
              { value: 'landscape', label: '210mm × 148mm' },
              { value: 'portrait', label: '148mm × 210mm' },
            ]}
            onChange={(v) => setForm((f) => ({ ...f, a5_orientation: v }))}
          />
        )}
      </Card>

      <Card>
        <Text style={styles.sectionTitle}>Print Options</Text>
        <ToggleRow label="Show Logo" value={form.show_logo} onValueChange={(v) => setForm((f) => ({ ...f, show_logo: v }))} />
        <ToggleRow label="Show Header" value={form.show_header} onValueChange={(v) => setForm((f) => ({ ...f, show_header: v }))} />
        <ToggleRow label="Show Footer" value={form.show_footer} onValueChange={(v) => setForm((f) => ({ ...f, show_footer: v }))} />
        <ToggleRow label="Show HUID" value={form.show_huid} onValueChange={(v) => setForm((f) => ({ ...f, show_huid: v }))} />
        <ToggleRow label="Show Weight" value={form.show_weight} onValueChange={(v) => setForm((f) => ({ ...f, show_weight: v }))} />
        <ToggleRow
          label="Show Making Charges"
          value={form.show_making_charges}
          onValueChange={(v) => setForm((f) => ({ ...f, show_making_charges: v }))}
        />
        <ToggleRow
          label="Show Value Added Charges"
          value={form.show_value_added_charges}
          onValueChange={(v) => setForm((f) => ({ ...f, show_value_added_charges: v }))}
        />
      </Card>

      <Card style={{ marginTop: spacing.lg }}>
        <Text style={styles.sectionTitle}>Payment QR Codes</Text>
        {QR_SLOTS.map((slot) => {
          const url = (form as any)[slot.url] as string | null;
          return (
            <View key={slot.url} style={{ marginBottom: spacing.md }}>
              <Text style={[styles.sectionTitle, { fontWeight: '600' }]}>{slot.title}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                <View style={styles.qrBox}>
                  {url ? (
                    <Image source={{ uri: url }} style={{ width: '100%', height: '100%' }} resizeMode="contain" />
                  ) : (
                    <Text style={{ color: colors.textMuted, fontSize: 11 }}>No QR</Text>
                  )}
                </View>
                <View style={{ flex: 1, gap: spacing.sm }}>
                  <Input
                    label="QR Name"
                    value={((form as any)[slot.name] as string) ?? ''}
                    onChangeText={(v) => setForm((f) => ({ ...f, [slot.name]: v }))}
                  />
                  <Pressable onPress={() => pickQr(slot.url)}>
                    <Text style={styles.linkText}>{url ? 'Change QR Image' : 'Import QR Image'}</Text>
                  </Pressable>
                  {url ? (
                    <Pressable onPress={() => removeQr(slot.url)}>
                      <Text style={[styles.linkText, { color: '#DC2626' }]}>Remove</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            </View>
          );
        })}
        <ToggleRow
          label="Print QR on bill"
          value={form.show_qr}
          onValueChange={(v) => setForm((f) => ({ ...f, show_qr: v }))}
        />
      </Card>

      <View style={{ marginTop: spacing.lg }}>
        <Button label={saving ? 'Saving…' : 'Save Changes'} onPress={handleSave} loading={saving} />
      </View>
    </ScrollView>
  );
}

function ChoiceRow<T extends string>({
  label, value, options, onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <View style={{ marginBottom: spacing.md }}>
      <Text style={styles.sectionTitle}>{label}</Text>
      <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
        {options.map((o) => {
          const active = o.value === value;
          return (
            <Pressable
              key={o.value}
              onPress={() => onChange(o.value)}
              style={{
                paddingVertical: 10,
                paddingHorizontal: 14,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: active ? colors.primary : colors.border,
                backgroundColor: active ? colors.primary : colors.surface,
              }}
            >
              <Text style={{ color: active ? '#fff' : colors.textPrimary, fontWeight: '600', fontSize: 13 }}>
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  error: { fontSize: 13, color: colors.error, marginBottom: spacing.md, textAlign: 'center' },
  success: { fontSize: 13, color: colors.success, marginBottom: spacing.md, textAlign: 'center' },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: colors.textPrimary, marginBottom: spacing.sm },
  qrBox: { width: 90, height: 90, borderWidth: 1, borderColor: colors.border, borderRadius: 8, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: '#fff' },
  linkText: { fontSize: 14, fontWeight: '700', color: colors.primary },
});
