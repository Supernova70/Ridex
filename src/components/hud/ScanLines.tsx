// ScanLines — subtle horizontal scanline overlay for the HUD aesthetic.
// Pointer-events disabled so it never blocks touches. Cheap: a single
// repeating linear gradient approximated with stacked thin Views.

import { useMemo } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';

import { colors } from '@/theme';

type Props = {
  spacing?: number;     // px between lines
  opacity?: number;     // 0..1
  color?: string;
  style?: ViewStyle;
  height?: number;      // total height to fill (required for line count)
};

export function ScanLines({
  spacing = 3,
  opacity = 0.06,
  color = colors.primary,
  style,
  height = 800,
}: Props) {
  const lines = useMemo(() => {
    const count = Math.ceil(height / spacing);
    return Array.from({ length: count }, (_, i) => i);
  }, [height, spacing]);

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
      {lines.map((i) => (
        <View
          key={i}
          style={{
            position: 'absolute',
            top: i * spacing,
            left: 0,
            right: 0,
            height: 1,
            backgroundColor: color,
            opacity,
          }}
        />
      ))}
    </View>
  );
}
