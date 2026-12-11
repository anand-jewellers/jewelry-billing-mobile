// src\components\ui\ModernToggle.tsx

import { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '../../theme';

type Props = {
  value: boolean;                 // false = left label, true = right label
  onChange: (v: boolean) => void;
  offLabel?: string;
  onLabel?: string;
  disabled?: boolean;
};

const CELL_W = 78;
const CELL_H = 32;
const PAD = 3;

// Sliding pill toggle: a coloured thumb glides between two labels.
export function ModernToggle({ value, onChange, offLabel = 'Single', onLabel = 'Multiple', disabled }: Props) {
  const anim = useRef(new Animated.Value(value ? 1 : 0)).current;

  useEffect(() => {
    Animated.timing(anim, {
      toValue: value ? 1 : 0,
      duration: 200,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [value, anim]);

  const translateX = anim.interpolate({ inputRange: [0, 1], outputRange: [0, CELL_W] });

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      onPress={() => !disabled && onChange(!value)}
      style={[styles.track, disabled && { opacity: 0.5 }]}
    >
      <Animated.View style={[styles.thumb, { transform: [{ translateX }] }]} />
      <View style={styles.cell}>
        <Text style={[styles.label, !value && styles.labelOn]}>{offLabel}</Text>
      </View>
      <View style={styles.cell}>
        <Text style={[styles.label, value && styles.labelOn]}>{onLabel}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    width: CELL_W * 2 + PAD * 2,
    height: CELL_H + PAD * 2,
    padding: PAD,
    borderRadius: 999,
    backgroundColor: '#E2E8F0',
  },
  thumb: {
    position: 'absolute',
    top: PAD,
    left: PAD,
    width: CELL_W,
    height: CELL_H,
    borderRadius: 999,
    backgroundColor: colors.primary,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 2,
  },
  cell: { width: CELL_W, height: CELL_H, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 13, fontWeight: '700', color: colors.textMuted },
  labelOn: { color: '#fff' },
});
