// MonoReadout — a single key:value readout line, the workhorse of the HUD.
// Looks like:  LINK   ▸ ONLINE
// Uses Geist Mono and tabular alignment.

import { StyleSheet, Text, View } from 'react-native';

import { colors, fonts } from '@/theme';

type Tone = 'default' | 'ok' | 'warn' | 'err' | 'accent';

const TONE_COLOR: Record<Tone, string> = {
  default: colors.onSurface,
  ok: colors.secondary,
  warn: colors.warning,
  err: colors.error,
  accent: colors.primary,
};

type Props = {
  label: string;
  value: string;
  tone?: Tone;
  glyph?: string;     // optional symbol between label and value (default ▸)
};

export function MonoReadout({ label, value, tone = 'default', glyph = '▸' }: Props) {
  const color = TONE_COLOR[tone];
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={[styles.glyph, { color }]}>{glyph}</Text>
      <Text style={[styles.value, { color }]} numberOfLines={1}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 2,
  },
  label: {
    fontFamily: fonts.mono,
    fontSize: 11,
    letterSpacing: 1.2,
    color: colors.onSurfaceVariant,
    minWidth: 64,
    textTransform: 'uppercase',
  },
  glyph: {
    fontFamily: fonts.mono,
    fontSize: 11,
  },
  value: {
    fontFamily: fonts.monoBold,
    fontSize: 12,
    letterSpacing: 0.6,
    flex: 1,
    textTransform: 'uppercase',
  },
});
