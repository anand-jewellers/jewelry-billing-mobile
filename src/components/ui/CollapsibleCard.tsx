// src\components\ui\CollapsibleCard.tsx

import { useState, type ReactNode } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { colors, spacing } from '../../theme';

type Props = {
  title: string;
  hint?: string;
  // Shown under the title while the card is closed (quick recap).
  summary?: string;
  defaultOpen?: boolean;
  children: ReactNode;
};

export function CollapsibleCard({ title, hint, summary, defaultOpen = true, children }: Props) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <View style={styles.card}>
      <Pressable style={styles.header} onPress={() => setOpen((v) => !v)}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{title}</Text>
          {open
            ? hint ? <Text style={styles.sub}>{hint}</Text> : null
            : summary ? <Text style={styles.sub} numberOfLines={1}>{summary}</Text> : null}
        </View>
        <View style={styles.chevronBtn}>
          {open ? (
            <ChevronUp size={18} color={colors.textMuted} />
          ) : (
            <ChevronDown size={18} color={colors.textMuted} />
          )}
        </View>
      </Pressable>
      {open && <View style={{ marginTop: spacing.md }}>{children}</View>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { fontSize: 15, fontWeight: '700', color: colors.text },
  sub: { fontSize: 12, color: colors.textMuted, marginTop: 2 },
  chevronBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
});
