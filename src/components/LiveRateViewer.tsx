// src/components/LiveRateViewer.tsx
import { useEffect, useState } from 'react';
import {
  Modal, View, Text, Pressable, ActivityIndicator, StyleSheet, Platform, Linking,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing } from '../theme';

// Safe load: if the native module is missing in this build, fall back gracefully.
let WebViewComp: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  WebViewComp = require('react-native-webview').WebView;
} catch {
  WebViewComp = null;
}

export type LiveSite = { key: string; label: string; url: string };

type Props = {
  site: LiveSite | null;
  onClose: () => void;
};

export default function LiveRateViewer({ site, onClose }: Props) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (site) {
      setLoading(true);
      setFailed(false);
    }
  }, [site]);

  const isWeb = Platform.OS === 'web';
  const canEmbed = isWeb || !!WebViewComp;

  // Card size adapts to the device: nearly full width on phones, centred on tablets/desktop.
  const cardWidth = Math.min(width, 900);
  const cardHeight = height * 0.92;

  return (
    <Modal
      visible={!!site}
      animationType="slide"
      transparent
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.backdrop}>
        {/* Tap outside the card to close */}
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <View
          style={[
            styles.card,
            { width: cardWidth, height: cardHeight, paddingBottom: insets.bottom },
          ]}
        >
          {/* Card header with cancel button at top right */}
          <View style={styles.header}>
            <Text style={styles.title} numberOfLines={1}>{site?.label}</Text>
            <Pressable
              onPress={onClose}
              hitSlop={12}
              style={styles.closeBtn}
              accessibilityLabel="Cancel"
            >
              <Ionicons name="close" size={22} color={(colors as any).text ?? '#111'} />
            </Pressable>
          </View>

          <View style={styles.body}>
            {site && isWeb ? (
              <iframe
                src={site.url}
                title={site.label}
                style={{ border: 0, width: '100%', height: '100%' }}
              />
            ) : site && WebViewComp ? (
              <WebViewComp
                key={`${site.key}-${reloadKey}`}
                source={{ uri: site.url }}
                style={styles.webview}
                originWhitelist={['*']}
                javaScriptEnabled
                domStorageEnabled
                scalesPageToFit
                nestedScrollEnabled
                setSupportMultipleWindows={false}
                mixedContentMode="always"
                onLoadStart={() => setLoading(true)}
                onLoadEnd={() => setLoading(false)}
                onError={() => { setFailed(true); setLoading(false); }}
                onHttpError={() => { setFailed(true); setLoading(false); }}
              />
            ) : null}

            {site && !canEmbed && (
              <View style={styles.overlay}>
                <Text style={styles.errorText}>
                  The in-app viewer needs a rebuilt app (run: npx expo run:android).
                </Text>
                <Pressable style={styles.retryBtn} onPress={() => Linking.openURL(site.url)}>
                  <Text style={styles.retryText}>Open in browser</Text>
                </Pressable>
              </View>
            )}

            {canEmbed && loading && !failed && (
              <View style={styles.overlay} pointerEvents="none">
                <ActivityIndicator size="large" color={colors.primary} />
              </View>
            )}

            {canEmbed && failed && (
              <View style={styles.overlay}>
                <Text style={styles.errorText}>Could not load this page.</Text>
                <Pressable
                  style={styles.retryBtn}
                  onPress={() => { setFailed(false); setLoading(true); setReloadKey((k) => k + 1); }}
                >
                  <Text style={styles.retryText}>Retry</Text>
                </Pressable>
              </View>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  card: {
    backgroundColor: colors.background,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#ddd',
  },
  title: { flex: 1, fontSize: 16, fontWeight: '700', marginRight: spacing.md },
  closeBtn: {
    width: 34, height: 34, borderRadius: 17,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#00000010',
  },
  body: { flex: 1 },
  webview: { flex: 1, backgroundColor: '#fff' },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#ffffffcc',
    padding: spacing.lg,
  },
  errorText: { fontSize: 14, color: colors.error, marginBottom: spacing.md, textAlign: 'center' },
  retryBtn: {
    paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
    borderRadius: 8, backgroundColor: colors.primary,
  },
  retryText: { color: '#fff', fontWeight: '600' },
});