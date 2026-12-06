import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import RideTraceMap from '@/components/RideTraceMap';

import Icon from '@/components/Icon';
import PrimaryButton from '@/components/PrimaryButton';
import { log } from '@/lib/log';
import { deleteRide, getRide, getRidePoints, type RideSummary } from '@/services/storage-rides';
import type { GpsPoint } from '@/state/ride';
import { colors, fonts, radius, spacing, typography } from '@/theme';

const TAG = 'RideDetail';

type LoadState =
  | { phase: 'loading' }
  | { phase: 'error' }
  | { phase: 'missing' }
  | { phase: 'ready'; ride: RideSummary; points: GpsPoint[] };

function formatKm(distanceM: number): string {
  return (distanceM / 1000).toFixed(1);
}

function formatDuration(durationS: number): { main: string; sub: string } {
  const hours = Math.floor(durationS / 3600);
  const minutes = Math.floor((durationS % 3600) / 60);
  const seconds = durationS % 60;
  if (hours > 0) {
    return {
      main: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`,
      sub: `:${String(seconds).padStart(2, '0')}`,
    };
  }
  return {
    main: `${String(minutes).padStart(2, '0')}`,
    sub: `:${String(seconds).padStart(2, '0')}`,
  };
}

const NAV_SOURCE_LABEL: Record<RideSummary['navSource'], string> = {
  ola: 'IN-APP',
  'google-maps': 'GOOGLE MAPS',
  none: 'RECORD ONLY',
};

export default function RideDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const rideId = Number(id);
      if (!Number.isFinite(rideId)) {
        if (!cancelled) setState({ phase: 'missing' });
        return;
      }
      try {
        const [ride, points] = await Promise.all([getRide(rideId), getRidePoints(rideId)]);
        if (cancelled) return;
        if (!ride) {
          setState({ phase: 'missing' });
          return;
        }
        setState({ phase: 'ready', ride, points });
      } catch (e) {
        log.error(TAG, 'Failed to load ride', e);
        if (!cancelled) setState({ phase: 'error' });
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [id, retry]);

  const handleDelete = useCallback(() => {
    if (state.phase !== 'ready') return;
    const rideId = state.ride.id;
    Alert.alert('Delete ride?', 'This removes the ride and its GPS trace permanently.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          deleteRide(rideId)
            .then(() => router.back())
            .catch((e) => {
              log.error(TAG, 'Failed to delete ride', e);
              Alert.alert('Delete failed', 'The ride could not be deleted.');
            });
        },
      },
    ]);
  }, [state]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/stats');
  }, []);

  if (state.phase === 'loading') {
    return (
      <SafeAreaView edges={['top', 'bottom']} style={styles.safeArea}>
        <Header onBack={handleBack} />
        <View style={styles.centerBox}>
          <ActivityIndicator color={colors.primary} />
          <Text style={styles.centerText}>Loading ride…</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (state.phase === 'missing' || state.phase === 'error') {
    return (
      <SafeAreaView edges={['top', 'bottom']} style={styles.safeArea}>
        <Header onBack={handleBack} />
        <View style={styles.centerBox}>
          <Icon
            color={state.phase === 'error' ? colors.error : colors.onSurfaceMuted}
            name="solar:history-linear"
            size={36}
          />
          <Text style={styles.centerTitle}>
            {state.phase === 'error' ? 'Could not load ride' : 'Ride not found'}
          </Text>
          <Text style={styles.centerText}>
            {state.phase === 'error'
              ? 'Something went wrong reading the ride from local storage.'
              : 'It may have been deleted.'}
          </Text>
          {state.phase === 'error' ? <PrimaryButton label="Try again" onPress={() => {
            setState({ phase: 'loading' });
            setRetry((value) => value + 1);
          }} style={styles.centerButton} /> : null}
          <PrimaryButton label="Go back" onPress={handleBack} style={styles.centerButton} />
        </View>
      </SafeAreaView>
    );
  }

  const { ride, points } = state;
  const started = new Date(ride.startedAt);
  const ended = new Date(ride.endedAt);
  const duration = formatDuration(ride.durationS);
  const dateLine = `${started
    .toLocaleDateString('en-US', { weekday: 'short', day: '2-digit', month: 'short' })
    .toUpperCase()} · ${started.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })}`;

  return (
    <SafeAreaView edges={['top', 'bottom']} style={styles.safeArea}>
      <Header onBack={handleBack} />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View>
          <Text style={styles.eyebrow}>04 / RIDE LOG</Text>
          <Text style={styles.title}>{ride.name ?? `Ride #${ride.id}`}</Text>
          <Text style={styles.dateLine}>{dateLine}</Text>
        </View>

        <View
          style={[styles.traceCard, points.length < 2 && styles.traceCardEmpty]}
        >
          {points.length >= 2 ? (
            <RideTraceMap points={points} />
          ) : (
            <View style={styles.traceEmpty}>
              <Text style={styles.traceEmptyText}>No GPS trace recorded for this ride</Text>
            </View>
          )}
          <View style={styles.traceBadge}>
            <Text style={styles.traceBadgeText}>ROUTE TRACE</Text>
          </View>
          <View style={styles.traceFooter}>
            <Text style={styles.traceFooterText}>
              START ·{' '}
              {started.toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })}
            </Text>
            <Text style={styles.traceFooterText}>
              END ·{' '}
              {ended.toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })}
            </Text>
          </View>
        </View>

        <View style={styles.statsGrid}>
          <View style={[styles.statCard, styles.statCardAccent]}>
            <Text style={styles.statLabel}>DISTANCE</Text>
            <View style={styles.statValueRow}>
              <Text style={[styles.statValue, styles.statValueOrange]}>{formatKm(ride.distanceM)}</Text>
              <Text style={styles.statUnit}>km</Text>
            </View>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>DURATION</Text>
            <View style={styles.statValueRow}>
              <Text style={styles.statValue}>{duration.main}</Text>
              <Text style={styles.statUnit}>{duration.sub}</Text>
            </View>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>AVG SPEED</Text>
            <View style={styles.statValueRow}>
              <Text style={styles.statValueSmall}>{ride.avgSpeedKmh.toFixed(1)}</Text>
              <Text style={styles.statUnitSmall}>km/h</Text>
            </View>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>MAX SPEED</Text>
            <View style={styles.statValueRow}>
              <Text style={styles.statValueSmall}>{Math.round(ride.maxSpeedKmh)}</Text>
              <Text style={styles.statUnitSmall}>km/h</Text>
            </View>
          </View>
        </View>

        <View style={styles.infoCard}>
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>DATE</Text>
            <Text style={styles.infoValue}>
              {started.toLocaleDateString('en-US', {
                weekday: 'short',
                day: '2-digit',
                month: 'short',
                year: 'numeric',
              })}
            </Text>
          </View>
          <View style={styles.infoDivider} />
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>START TIME</Text>
            <Text style={styles.infoValueMono}>
              {started.toLocaleTimeString('en-US', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })}
            </Text>
          </View>
          <View style={styles.infoDivider} />
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>NAV SOURCE</Text>
            <Text style={styles.infoValueMono}>{NAV_SOURCE_LABEL[ride.navSource]}</Text>
          </View>
          <View style={styles.infoDivider} />
          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>GPS POINTS</Text>
            <Text style={styles.infoValueMono}>{points.length}</Text>
          </View>
        </View>

        <PrimaryButton
          label="Delete ride"
          icon="solar:trash-bin-minimalistic-linear"
          variant="destructive"
          onPress={handleDelete}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

function Header({ onBack }: { onBack: () => void }) {
  return (
    <View style={styles.header}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Go back"
        hitSlop={8}
        onPress={onBack}
        style={({ pressed }) => [styles.backButton, pressed && styles.backButtonPressed]}
      >
        <Icon color={colors.onSurface} name="solar:arrow-left-linear" size={24} />
      </Pressable>
      <Text style={styles.headerTitle}>Ride Detail</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    height: 56,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderBottomWidth: 1,
    borderBottomColor: colors.outlineVariant,
  },
  backButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
  },
  backButtonPressed: {
    backgroundColor: colors.surfaceContainerHigh,
  },
  headerTitle: {
    fontFamily: fonts.display,
    fontSize: 16,
    letterSpacing: -0.3,
    color: colors.onSurface,
  },
  content: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.xxl,
    gap: spacing.md,
  },
  eyebrow: {
    ...typography.eyebrow,
    fontSize: 10,
    color: colors.onSurfaceVariant,
    letterSpacing: 1.8,
  },
  title: {
    fontFamily: fonts.displayBold,
    fontSize: 24,
    lineHeight: 30,
    marginTop: 6,
    color: colors.onSurface,
  },
  dateLine: {
    ...typography.eyebrow,
    fontSize: 10,
    color: colors.onSurfaceVariant,
    letterSpacing: 1.2,
    marginTop: 4,
    textTransform: 'uppercase',
  },
  traceCardEmpty: { height: 144 },
  traceCard: {
    height: 224,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    backgroundColor: colors.surfaceContainer,
    overflow: 'hidden',
  },
  traceEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  traceEmptyText: {
    ...typography.bodySmall,
    color: colors.onSurfaceMuted,
    textAlign: 'center',
  },
  traceBadge: {
    position: 'absolute',
    top: 12,
    left: 12,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    backgroundColor: colors.popover,
    alignItems: 'center',
    justifyContent: 'center',
  },
  traceBadgeText: {
    ...typography.eyebrow,
    fontSize: 10,
    color: colors.onSurfaceVariant,
    letterSpacing: 1.8,
  },
  traceFooter: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  traceFooterText: {
    ...typography.eyebrowSmall,
    color: colors.onSurfaceVariant,
    letterSpacing: 1.2,
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  statCard: {
    width: '48%', flexGrow: 1, paddingVertical: 20,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.outlineVariant,
  },
  statCardAccent: { borderTopColor: colors.primaryMuted },
  statLabel: {
    ...typography.eyebrow,
    fontSize: 10,
    color: colors.onSurfaceVariant,
    letterSpacing: 1.8,
  },
  statValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 8,
  },
  statValue: {
    fontFamily: fonts.displayBold,
    fontSize: 30,
    color: colors.onSurface,
  },
  statValueOrange: {
    color: colors.primary,
  },
  statValueSmall: {
    fontFamily: fonts.displayBold,
    fontSize: 24,
    color: colors.onSurface,
  },
  statUnit: {
    fontFamily: fonts.display,
    fontSize: 14,
    color: colors.onSurfaceVariant,
  },
  statUnitSmall: {
    fontFamily: fonts.display,
    fontSize: 12,
    color: colors.onSurfaceVariant,
  },
  infoCard: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    backgroundColor: colors.surfaceContainer,
    overflow: 'hidden',
  },
  infoRow: {
    minHeight: 52,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  infoDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.outlineVariant,
  },
  infoLabel: {
    ...typography.eyebrow,
    fontSize: 10,
    color: colors.onSurfaceVariant,
    letterSpacing: 1.8,
  },
  infoValue: {
    fontFamily: fonts.bodyBold,
    fontSize: 13,
    color: colors.onSurface,
    textTransform: 'capitalize',
  },
  infoValueMono: {
    fontFamily: fonts.mono,
    fontSize: 13,
    color: colors.onSurface,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    gap: spacing.sm,
  },
  centerTitle: {
    ...typography.title,
    color: colors.onSurface,
    marginTop: spacing.sm,
  },
  centerText: {
    ...typography.body,
    color: colors.onSurfaceVariant,
    textAlign: 'center',
  },
  centerButton: {
    marginTop: spacing.md,
    minWidth: 180,
  },
});
