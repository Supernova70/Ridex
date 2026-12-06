import { StyleSheet, Text, View } from 'react-native';

import Icon from '@/components/Icon';
import { useConnection } from '@/state/connection';
import { colors, fonts, radius, typography } from '@/theme';

type DotState = {
  label: string;
  dot: string;
};

function statusPresentation(status: string, isVirtual: boolean): DotState {
  if (status === 'connected') {
    return isVirtual
      ? { label: 'VIRTUAL BIKE', dot: colors.primary }
      : { label: 'BIKE LINKED', dot: colors.secondary };
  }
  if (status === 'connecting' || status === 'scanning' || status === 'disconnecting') {
    return { label: 'LINKING…', dot: colors.warning };
  }
  if (status === 'error') {
    return { label: 'LINK ERROR', dot: colors.error };
  }
  return { label: 'NOT LINKED', dot: colors.onSurfaceMuted };
}

/**
 * App-wide header: bolt logo + wordmark on the left, live link status on the right.
 * Drawn once per screen by each screen (expo-router screens have no shared header).
 */
export default function AppHeader() {
  const status = useConnection((s) => s.status);
  const isVirtual = useConnection((s) => s.isVirtual);
  const presentation = statusPresentation(status, isVirtual);

  return (
    <View style={styles.header}>
      <View style={styles.brandRow}>
        <Icon color={colors.primary} name="solar:bolt-circle-bold" size={20} />
        <Text style={styles.brand}>RideX Companion</Text>
      </View>
      <View style={styles.statusRow}>
        <View style={[styles.dot, { backgroundColor: presentation.dot }]} />
        <Text style={styles.statusLabel}>{presentation.label}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    minHeight: 56,
    paddingVertical: 10,
    gap: 12,
    flexWrap: 'wrap',
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.outlineVariant,
    backgroundColor: colors.background,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brand: {
    fontFamily: fonts.display,
    fontSize: 16,
    letterSpacing: -0.3,
    color: colors.onSurface,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
  },
  statusLabel: {
    ...typography.eyebrowSmall,
    fontSize: 10,
    color: colors.onSurfaceVariant,
    letterSpacing: 1.6,
  },
});
