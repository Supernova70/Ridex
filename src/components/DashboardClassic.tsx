import { router, useFocusEffect } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import AppHeader from '@/components/AppHeader';
import Icon from '@/components/Icon';
import PrimaryButton from '@/components/PrimaryButton';
import SectionLabel from '@/components/SectionLabel';
import DiscoveryBike from '@/components/DiscoveryBike';
import { log } from '@/lib/log';
import { listRides, type RideSummary } from '@/services/storage-rides';
import { useConnection } from '@/state/connection';
import { useNavSource } from '@/state/nav-source';
import { colors, fonts, radius, spacing, typography } from '@/theme';

const TAG = 'Dashboard';

// ─── Ride formatting (mirrors stats.tsx so both screens agree) ───────────────

const MONTHS = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
];

function formatDate(epochMs: number): string {
  const d = new Date(epochMs);
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${h}:${m}`;
}

function formatDuration(s: number): string {
  if (s > 0 && s < 60) return '<1m';
  const minutes = Math.round(s / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatDistance(m: number): string {
  return `${(m / 1000).toFixed(1)} km`;
}

interface RecentRide {
  id: number;
  title: string;
  meta: string;
  distance: string;
}

function toRecentRide(summary: RideSummary): RecentRide {
  return {
    id: summary.id,
    title: summary.name ?? `Ride #${summary.id}`,
    meta: `${formatDate(summary.startedAt)} · ${formatDuration(summary.durationS)}`,
    distance: formatDistance(summary.distanceM),
  };
}

// ─── Shared row components ───────────────────────────────────────────────────

interface QuickAction {
  id: string;
  label: string;
  icon: string;
  active?: boolean;
  onPress: () => void;
}

const QuickActionCard = memo(function QuickActionCard({
  label,
  icon,
  active = false,
  onPress,
}: Omit<QuickAction, 'id'>) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionCard,
        active && styles.actionCardActive,
        pressed && styles.cardPressed,
      ]}
    >
      <Icon
        color={active ? colors.primary : colors.onSurface}
        name={icon}
        size={24}
      />
      <Text style={styles.actionLabel}>{label}</Text>
    </Pressable>
  );
});

const RecentRideRow = memo(function RecentRideRow({
  ride,
  isLast,
  onOpen,
}: {
  ride: RecentRide;
  isLast: boolean;
  onOpen: (id: number) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${ride.title}, ${ride.meta}, ${ride.distance}`}
      onPress={() => onOpen(ride.id)}
      style={({ pressed }) => [
        styles.rideRow,
        !isLast && styles.rideRowBorder,
        pressed && styles.rowPressed,
      ]}
    >
      <View style={styles.rideDetails}>
        <Text numberOfLines={1} style={styles.rideName}>
          {ride.title}
        </Text>
        <Text style={styles.rideMeta}>{ride.meta}</Text>
      </View>
      <Text style={styles.rideDistance}>{ride.distance}</Text>
    </Pressable>
  );
});

// ─── Screen ──────────────────────────────────────────────────────────────────

export default function DashboardScreen() {
  const connStatus = useConnection((s) => s.status);
  const connDeviceName = useConnection((s) => s.deviceName);
  const connIsVirtual = useConnection((s) => s.isVirtual);
  const connWriteDegraded = useConnection((s) => s.writeDegraded);
  const navMode = useNavSource((s) => s.mode);

  const [ridesFailed, setRidesFailed] = useState(false);
  const [recentRides, setRecentRides] = useState<RecentRide[]>([]);

  const openRide = useCallback(() => router.push('/ride'), []);
  const openStats = useCallback(() => router.push('/stats'), []);
  const openSettings = useCallback(() => router.push('/settings'), []);
  const openScan = useCallback(() => router.push('/scan'), []);
  const openRideDetail = useCallback(
    (id: number) => router.push(`/ride-detail/${id}`),
    [],
  );

  const handleSearchPress = useCallback(() => {
    if (navMode === 'google-maps') {
      Linking.openURL('https://maps.google.com').catch((e) =>
        log.error(TAG, 'Failed to open Google Maps', e),
      );
    } else {
      router.push('/search');
    }
  }, [navMode]);

  const loadRides = useCallback(async () => {
    try {
      const data = await listRides();
      setRecentRides(data.slice(0, 3).map(toRecentRide));
      setRidesFailed(false);
    } catch (e) {
      log.error(TAG, 'Failed to load recent rides', e);
      setRidesFailed(true);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadRides();
    }, [loadRides]),
  );

  const isConnected = connStatus === 'connected';
  const quickActions: QuickAction[] = useMemo(
    () => [
      { id: 'navigate', label: navMode === 'google-maps' ? 'Maps ride' : 'Navigate', icon: 'solar:map-arrow-right-linear', active: true, onPress: openRide },
      { id: 'history', label: 'History', icon: 'solar:history-linear', onPress: openStats },
      { id: 'scan', label: isConnected ? 'Bike link' : 'Scan bike', icon: 'solar:bluetooth-linear', onPress: isConnected ? openSettings : openScan },
      { id: 'settings', label: 'Settings', icon: 'solar:settings-linear', onPress: openSettings },
    ],
    [navMode, openRide, openStats, openScan, openSettings, isConnected],
  );


  const offlineLine =
    connStatus === 'scanning'
      ? 'Searching for instrument cluster…'
      : connStatus === 'connecting'
        ? 'Connecting to instrument cluster…'
        : connStatus === 'error'
          ? 'Connection error — not linked to instrument cluster'
          : 'Not connected to instrument cluster';

  return (
    <SafeAreaView edges={['top']} style={styles.safeArea}>
      <AppHeader />
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.heroCard}>
          <View style={styles.heroTop}>
            <View style={styles.heroText}>
              <Text style={styles.eyebrow}>Your motorcycle</Text>
              <Text style={styles.bikeName}>XTREME 125R</Text>

              {isConnected && connIsVirtual ? (
                <Text style={styles.connVirtual}>Virtual bike · preview mode</Text>
              ) : isConnected ? (
                <View style={styles.connBlock}>
                  <View style={styles.connRow}>
                    <View
                      style={[
                        styles.connDot,
                        {
                          backgroundColor: connWriteDegraded
                            ? colors.warning
                            : colors.secondary,
                        },
                      ]}
                    />
                    <Text numberOfLines={1} style={styles.connDevice}>
                      {connDeviceName ?? 'Unknown device'}
                    </Text>
                  </View>
                  <Text style={connWriteDegraded ? styles.connWarn : styles.connLive}>
                    {connWriteDegraded
                      ? 'Link degraded — packets failing'
                      : 'Live link active'}
                  </Text>
                </View>
              ) : (
                <Text style={styles.connOffline}>{offlineLine}</Text>
              )}
            </View>
            <View accessible={false} importantForAccessibility="no-hide-descendants" style={styles.bikeArtwork}>
              <DiscoveryBike width={150} />
            </View>
          </View>

          {!isConnected ? (
            <PrimaryButton
              icon="solar:bluetooth-linear"
              label="Scan for bike"
              onPress={openScan}
              style={styles.scanButton}
            />
          ) : null}
        </View>

        <SectionLabel>{navMode === 'google-maps' ? 'MAPS SHORTCUT' : 'NAVIGATE TO'}</SectionLabel>
        <Pressable
          accessibilityHint={
            navMode === 'google-maps' ? 'Opens Google Maps without starting a RideX ride' : 'Opens destination search'
          }
          accessibilityRole="button"
          onPress={handleSearchPress}
          style={({ pressed }) => [styles.searchCard, pressed && styles.cardPressed]}
        >
          <Icon
            color={colors.onSurfaceVariant}
            name={
              navMode === 'google-maps'
                ? 'solar:map-arrow-right-linear'
                : 'solar:magnifer-linear'
            }
            size={20}
          />
          <Text style={styles.searchHint}>
            {navMode === 'google-maps' ? 'Open Google Maps only' : 'Navigate to…'}
          </Text>
<Icon color={colors.onSurfaceVariant} name="solar:alt-arrow-right-linear" size={18} />
        </Pressable>

        <SectionLabel>Quick actions</SectionLabel>
        <View style={styles.actionsGrid}>
          {quickActions.map((action) => (
            <QuickActionCard
              key={action.id}
              active={action.active}
              icon={action.icon}
              label={action.label}
              onPress={action.onPress}
            />
          ))}
        </View>

        <Pressable
          accessibilityLabel="View all rides"
          accessibilityRole="button"
          hitSlop={8}
          onPress={openStats}
        >
          <SectionLabel trailingText="VIEW ALL">Recent rides</SectionLabel>
        </Pressable>
        {ridesFailed ? <Pressable accessibilityRole="button" onPress={loadRides} style={styles.retryRides}>
          <Text style={styles.emptyText}>Couldn’t load recent rides. Tap to retry.</Text>
        </Pressable> : null}
        <View style={styles.ridesCard}>
          {recentRides.length > 0 ? (
            recentRides.map((ride, index) => (
              <RecentRideRow
                key={ride.id}
                isLast={index === recentRides.length - 1}
                onOpen={openRideDetail}
                ride={ride}
              />
            ))
          ) : !ridesFailed ? (
            <Pressable
              accessibilityLabel="View ride statistics"
              accessibilityRole="button"
              onPress={openStats}
              style={({ pressed }) => [styles.emptyRow, pressed && styles.rowPressed]}
            >
              <Text style={styles.emptyText}>
                No rides yet — complete a ride to see it here
              </Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollContent: {
    paddingHorizontal: 24,
    paddingTop: spacing.md,
    paddingBottom: spacing.xxl,
    gap: spacing.lg,
  },
  pillRow: {
    alignItems: 'flex-start',
  },

  // ── Hero bike card ──
  heroCard: { paddingVertical: 20, gap: 12 },
  heroTop: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  bikeArtwork: { marginLeft: 'auto' },
  retryRides: { minHeight: 48, justifyContent: 'center' },
  heroText: {
    flex: 1,
    minWidth: 180,
  },
  eyebrow: {
    ...typography.eyebrow,
    color: colors.onSurfaceVariant,
    textTransform: 'uppercase',
    marginBottom: spacing.xs,
  },
  bikeName: {
    fontFamily: fonts.displayBold,
    fontSize: 28,
    letterSpacing: -0.5,
    color: colors.onSurface,
  },
  connBlock: {
    marginTop: spacing.sm,
    gap: spacing.xs,
  },
  connRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  connDot: {
    width: 7,
    height: 7,
    borderRadius: radius.pill,
  },
  connDevice: {
    ...typography.body,
    flexShrink: 1,
    color: colors.onSurface,
  },
  connLive: {
    ...typography.bodySmall,
    color: colors.secondary,
  },
  connWarn: {
    ...typography.bodySmall,
    color: colors.warning,
  },
  connOffline: {
    ...typography.body,
    marginTop: spacing.sm,
    color: colors.onSurfaceVariant,
  },
  connVirtual: {
    ...typography.eyebrow,
    marginTop: spacing.sm,
    color: colors.primary,
    textTransform: 'uppercase',
  },
  scanButton: {
    marginTop: spacing.md,
  },

  // ── Search entry ──
  searchCard: {
    minHeight: 56,
    paddingVertical: 12,
    paddingHorizontal: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceContainer,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  searchHint: {
    flex: 1,
    ...typography.body,
    fontSize: 15,
    color: colors.onSurfaceVariant,
  },
  searchIndex: {
    ...typography.eyebrowSmall,
    color: colors.onSurfaceMuted,
  },

  // ── Quick actions ──
  actionsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  actionCard: {
    width: '48%',
    flexGrow: 1,
    minHeight: 64,
    padding: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceContainer,
    flexDirection: 'row',
    gap: spacing.sm,
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  actionCardActive: {
    backgroundColor: colors.accentSurface,
    borderColor: colors.primaryMuted,
  },
  actionLabel: {
    flexShrink: 1,
    ...typography.title,
    fontSize: 14,
    color: colors.onSurface,
  },
  cardPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.96 }],
  },

  // ── Recent rides ──
  ridesCard: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.outlineVariant },
  rideRow: {
    minHeight: 72,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  rideRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: colors.outlineVariant,
  },
  rowPressed: {
    backgroundColor: colors.surfaceContainerHigh,
  },
  rideDetails: {
    flex: 1,
    minWidth: 0,
  },
  rideName: {
    ...typography.title,
    fontSize: 16,
    color: colors.onSurface,
  },
  rideMeta: {
    ...typography.bodySmall,
    marginTop: spacing.xs,
    color: colors.onSurfaceVariant,
  },
  rideDistance: {
    ...typography.mono,
    fontSize: 15,
    color: colors.onSurface,
  },
  emptyRow: {
    minHeight: 72,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
  },
  emptyText: {
    ...typography.body,
    color: colors.onSurfaceMuted,
  },
});
