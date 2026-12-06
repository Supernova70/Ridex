import { StyleSheet, Text, View } from 'react-native';

import { colors, radius, spacing, typography } from '@/theme';

export type ConnectionStatus =
  | 'idle'
  | 'scanning'
  | 'connecting'
  | 'connected'
  | 'disconnecting'
  | 'disconnected'
  | 'error';

interface StatusPillProps {
  status: ConnectionStatus;
  deviceName?: string;
}

const statusContent: Record<ConnectionStatus, { label: string; color: string }> = {
  idle: { label: 'READY TO CONNECT', color: colors.onSurfaceVariant },
  scanning: { label: 'SCANNING FOR BIKE', color: colors.warning },
  connecting: { label: 'CONNECTING', color: colors.warning },
  disconnecting: { label: 'DISCONNECTING', color: colors.warning },
  connected: { label: 'CONNECTED', color: colors.secondary },
  disconnected: { label: 'BIKE DISCONNECTED', color: colors.onSurfaceVariant },
  error: { label: 'CONNECTION ERROR', color: colors.error },
};

export default function StatusPill({ status, deviceName }: StatusPillProps) {
  const content = statusContent[status];
  const label = status === 'connected' && deviceName ? `${deviceName} ${content.label}` : content.label;

  return (
    <View
      accessibilityRole="text"
      accessibilityLabel={`Bluetooth status: ${label}`}
      style={styles.container}
    >
      <View style={[styles.dot, { backgroundColor: content.color }]} />
      <Text numberOfLines={1} style={[styles.label, { color: content.color }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    minHeight: 32,
    maxWidth: '100%',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceContainer,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: radius.pill,
  },
  label: {
    ...typography.eyebrow,
    flexShrink: 1,
    textTransform: 'uppercase',
  },
});
