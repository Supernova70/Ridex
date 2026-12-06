import { memo } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';

import { colors } from '@/theme';

interface RouteThumbnailProps {
  accentColor?: string;
  style?: ViewStyle;
}

function RouteThumbnail({ accentColor = colors.primary, style }: RouteThumbnailProps) {
  return (
    <View style={[styles.container, style]}>
      <View style={styles.inner}>
        <View style={[styles.line, styles.line1, { backgroundColor: `${accentColor}33` }]} />
        <View style={[styles.line, styles.line2, { backgroundColor: `${accentColor}33` }]} />
        <View style={[styles.line, styles.line3, { backgroundColor: `${accentColor}33` }]} />
      </View>
      <View style={[styles.dotStart, { borderColor: accentColor }]} />
      <View style={[styles.dotEnd, { backgroundColor: accentColor }]} />
    </View>
  );
}

export default memo(RouteThumbnail);

const styles = StyleSheet.create({
  container: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  inner: {
    width: '70%',
    height: '50%',
    justifyContent: 'center',
  },
  line: {
    position: 'absolute',
    height: 3,
    borderRadius: 1.5,
    left: 0,
    right: 0,
  },
  line1: {
    top: 0,
    transform: [{ rotate: '-12deg' }],
  },
  line2: {
    top: '40%',
    transform: [{ rotate: '8deg' }],
  },
  line3: {
    bottom: 0,
    transform: [{ rotate: '-6deg' }],
  },
  dotStart: {
    position: 'absolute',
    left: '15%',
    top: '25%',
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 2,
    backgroundColor: 'transparent',
  },
  dotEnd: {
    position: 'absolute',
    right: '15%',
    bottom: '25%',
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
