// HudFrame — bracketed corner frame, the signature Cluster OS shape.
// Four L-shaped corners drawn with absolute-positioned Views. Optional
// top-left label notch and a right-side status dot.

import { type ReactNode } from 'react';
import { StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { colors, fonts } from '@/theme';

type Status = 'ok' | 'warn' | 'err' | 'idle';

type Props = {
  label?: string;
  status?: Status;
  accent?: string;
  padding?: number;
  style?: ViewStyle;
  children: ReactNode;
};

const STATUS_COLOR: Record<Status, string> = {
  ok: colors.secondary,
  warn: colors.warning,
  err: colors.error,
  idle: colors.onSurfaceMuted,
};

const CORNER = 14;
const STROKE = 1.5;

export function HudFrame({
  label,
  status,
  accent = colors.primary,
  padding = 16,
  style,
  children,
}: Props) {
  return (
    <View style={[styles.wrap, { padding }, style]}>
      <Corner pos="tl" color={accent} />
      <Corner pos="tr" color={accent} />
      <Corner pos="bl" color={accent} />
      <Corner pos="br" color={accent} />

      {label ? (
        <View style={styles.labelNotch}>
          <Text style={[styles.labelText, { color: accent }]} numberOfLines={1}>
            ◢ {label}
          </Text>
        </View>
      ) : null}

      {status ? (
        <View style={styles.statusNotch}>
          <View style={[styles.statusDot, { backgroundColor: STATUS_COLOR[status] }]} />
        </View>
      ) : null}

      {children}
    </View>
  );
}

function Corner({ pos, color }: { pos: 'tl' | 'tr' | 'bl' | 'br'; color: string }) {
  const isTop = pos === 'tl' || pos === 'tr';
  const isLeft = pos === 'tl' || pos === 'bl';
  const vEdge = isTop ? { top: -STROKE / 2 } : { bottom: -STROKE / 2 };
  const hEdge = isLeft ? { left: -STROKE / 2 } : { right: -STROKE / 2 };
  return (
    <>
      <View
        pointerEvents="none"
        style={[{ position: 'absolute', width: CORNER, height: STROKE, backgroundColor: color }, vEdge, hEdge]}
      />
      <View
        pointerEvents="none"
        style={[{ position: 'absolute', width: STROKE, height: CORNER, backgroundColor: color }, vEdge, hEdge]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'relative',
    backgroundColor: colors.surfaceContainer,
  },
  labelNotch: {
    position: 'absolute',
    top: -7,
    left: CORNER + 4,
    paddingHorizontal: 6,
    backgroundColor: colors.background,
  },
  labelText: {
    fontFamily: fonts.monoBold,
    fontSize: 10,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
  },
  statusNotch: {
    position: 'absolute',
    top: -4,
    right: CORNER + 4,
    paddingHorizontal: 6,
    backgroundColor: colors.background,
    flexDirection: 'row',
    alignItems: 'center',
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
});
