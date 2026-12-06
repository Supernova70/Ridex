// DataBar — segmented progress bar. Renders N blocks, fills the first
// round(value * N) in the accent color. Crisper than a continuous bar at
// the HUD scale.
//
//   ▰▰▰▰▰▰▱▱  (segments=8, value=0.75)

import { StyleSheet, View, type ViewStyle } from 'react-native';

import { colors } from '@/theme';

type Props = {
  value: number;       // 0..1
  segments?: number;   // default 12
  height?: number;     // px, default 8
  gap?: number;        // px between segments, default 2
  color?: string;
  trackColor?: string;
  style?: ViewStyle;
};

export function DataBar({
  value,
  segments = 12,
  height = 8,
  gap = 2,
  color = colors.primary,
  trackColor = colors.outlineVariant,
  style,
}: Props) {
  const clamped = Math.max(0, Math.min(1, value));
  const filled = Math.round(clamped * segments);
  return (
    <View style={[styles.row, { gap, height }, style]}>
      {Array.from({ length: segments }, (_, i) => (
        <View
          key={i}
          style={{
            flex: 1,
            height,
            backgroundColor: i < filled ? color : trackColor,
          }}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
});
