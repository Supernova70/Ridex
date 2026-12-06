import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { colors } from '@/theme';

const LINE_COUNT = 18;
const lines = Array.from({ length: LINE_COUNT }, (_, index) => index);

function GridBackground() {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={styles.grid}>
        {lines.map((index) => (
          <View key={`horizontal-${index}`} style={[styles.horizontal, { top: index * 24 }]} />
        ))}
        {lines.map((index) => (
          <View key={`vertical-${index}`} style={[styles.vertical, { left: index * 24 }]} />
        ))}
      </View>
    </View>
  );
}

export default memo(GridBackground);

const styles = StyleSheet.create({
  grid: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    opacity: 0.22,
    overflow: 'hidden',
  },
  horizontal: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.outlineVariant,
  },
  vertical: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: colors.outlineVariant,
  },
});
