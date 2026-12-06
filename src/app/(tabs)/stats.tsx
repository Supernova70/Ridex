import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  FlatList,
  type ListRenderItemInfo,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
} from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { routeThumbnail } from '@/lib/route-thumbnail';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import AppHeader from '@/components/AppHeader';
import PrimaryButton from '@/components/PrimaryButton';
import SectionLabel from '@/components/SectionLabel';
import { log } from '@/lib/log';
import {
  getRidePoints,
  listRides,
  renameRide,
  type GpsPoint,
  type RideSummary,
} from '@/services/storage-rides';
import { colors, fonts, radius, spacing } from '@/theme';

const rideKey = (ride: RideRowData) => String(ride.id);

const TAG = 'StatsScreen';

/** Monday-first weekday letters — index with (getDay() + 6) % 7. */
const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

const CHART_HEIGHT = 160;
const BAR_MIN_HEIGHT = 6;
const BAR_MIN_ACTIVE = 10;
const THUMB_SIZE = 64;

const MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

// ─── Formatting helpers ──────────────────────────────────────────────────────

function startOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

/** "14 Mar 2024" — for the SINCE line. */
function formatSince(epochMs: number): string {
  const d = new Date(epochMs);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`.toUpperCase();
}

/** "OCT 10, 18:05" — used for auto-generated ride names. */
function formatStamp(epochMs: number): string {
  const d = new Date(epochMs);
  const month = MONTHS_SHORT[d.getMonth()].toUpperCase();
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${month} ${d.getDate()}, ${h}:${m}`;
}

/** "Today" / "Yesterday" / "12 Mar" / "12 Mar 2024" — list row meta. */
function formatShortDate(epochMs: number): string {
  const d = startOfDay(new Date(epochMs));
  const today = startOfDay(new Date());
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  if (d.getTime() === today.getTime()) return 'Today';
  if (d.getTime() === yesterday.getTime()) return 'Yesterday';

  const stamp = `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  return d.getFullYear() === today.getFullYear() ? stamp : `${stamp} ${d.getFullYear()}`;
}

/** "1h 12m" / "38m". */
function formatDuration(totalS: number): string {
  if (totalS > 0 && totalS < 60) return '<1m';
  const minutes = Math.round(totalS / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m`;
}

/** KPI time — big number + small unit, e.g. { value: '38', unit: 'h' }. */
function formatTimeKpi(totalS: number): { value: string; unit: string } {
  const h = Math.floor(totalS / 3600);
  if (h > 0) return { value: String(h), unit: 'h' };
  return { value: String(Math.round(totalS / 60)), unit: 'm' };
}

/** Thousands-grouped km: 1284 → "1,284", 42.35 → "42.4". */
function formatKm(value: number): string {
  if (value <= 0) return '0';
  const fixed = value >= 100 ? String(Math.round(value)) : value.toFixed(1);
  const [intPart = '0', decPart] = fixed.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart ? `${grouped}.${decPart}` : grouped;
}

// ─── Last 7 days chart data ──────────────────────────────────────────────────

interface DayBucket {
  letter: string;
  km: number;
  isToday: boolean;
}

/** Rolling window: 6 days ago → today, real distance totals per calendar day. */
function computeLast7Days(summaries: RideSummary[]): DayBucket[] {
  const today = startOfDay(new Date());
  const days: DayBucket[] = [];

  for (let back = 6; back >= 0; back--) {
    const d = new Date(today);
    d.setDate(d.getDate() - back);
    days.push({
      letter: DAY_LETTERS[(d.getDay() + 6) % 7] ?? '',
      km: 0,
      isToday: back === 0,
    });
  }

  const dayMs = 86_400_000;
  for (const s of summaries) {
    const rideDay = startOfDay(new Date(s.startedAt));
    const diff = Math.round((today.getTime() - rideDay.getTime()) / dayMs);
    if (diff < 0 || diff > 6) continue;
    const bucket = days[6 - diff];
    if (bucket) bucket.km += s.distanceM / 1000;
  }

  return days;
}

// ─── Trace thumbnail ─────────────────────────────────────────────────────────

const TraceThumb = memo(function TraceThumb({ rideId }: { rideId: number }) {
  const [loaded, setLoaded] = useState<{ id: number; points: GpsPoint[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    getRidePoints(rideId)
      .then((pts) => {
        if (!cancelled) setLoaded({ id: rideId, points: pts });
      })
      .catch((e: unknown) => {
        log.error(TAG, `getRidePoints(${rideId}) failed`, e);
      });
    return () => {
      cancelled = true;
    };
  }, [rideId]);

  // Stays null (placeholder) until THIS ride's points arrive.
  const trace = useMemo(() => {
    if (!loaded || loaded.id !== rideId) return null;
    return routeThumbnail(loaded.points, THUMB_SIZE);
  }, [loaded, rideId]);

  if (!trace) {
    return (
      <View style={styles.thumb}>
        <View style={styles.thumbPlaceholder} />
      </View>
    );
  }

  return (
    <View style={styles.thumb}>
      <Svg width={THUMB_SIZE} height={THUMB_SIZE} viewBox="0 0 64 64">
        <Path d="M0 21H64 M0 43H64 M21 0V64 M43 0V64" stroke={colors.outlineVariant} strokeWidth={0.5} opacity={0.45} />
        <Path d={trace.path} fill="none" stroke={colors.primary} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        <Circle cx={trace.start[0]} cy={trace.start[1]} r={2.5} fill={colors.background} stroke={colors.primary} strokeWidth={1.5} />
        <Circle cx={trace.end[0]} cy={trace.end[1]} r={2.5} fill={colors.onSurface} stroke={colors.background} strokeWidth={1} />
      </Svg>
    </View>
  );
});

// ─── Ride row ────────────────────────────────────────────────────────────────

interface RideRowData {
  id: number;
  name: string;
  meta: string;
  distanceKm: number;
}

const RideRow = memo(function RideRow({
  row,
  index,
  isEditing,
  onStartEdit,
  onEndEdit,
}: {
  row: RideRowData;
  index: number;
  isEditing: boolean;
  onStartEdit: (id: number) => void;
  onEndEdit: (id: number, name: string) => void;
}) {
  const [draft, setDraft] = useState(row.name);
  const inputRef = useRef<TextInput | null>(null);
  // One tap can trigger both onBlur and onPress — collapse them into a single commit.
  const lastCommitAtRef = useRef(0);

  useEffect(() => {
    if (!isEditing) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 80);
    return () => clearTimeout(timer);
  }, [isEditing]);

  const commit = useCallback(() => {
    const now = Date.now();
    if (now - lastCommitAtRef.current < 400) return;
    lastCommitAtRef.current = now;
    onEndEdit(row.id, draft.trim() || row.name);
  }, [draft, onEndEdit, row.id, row.name]);

  const handleRowPress = useCallback(() => {
    if (isEditing) return;
    router.push(`/ride-detail/${row.id}`);
  }, [isEditing, row.id]);

  const handleRenamePress = useCallback(
    (e: GestureResponderEvent) => {
      e.stopPropagation?.();
      if (isEditing) {
        commit();
        return;
      }
      // The press that ended an edit can land after the state already flipped back.
      if (Date.now() - lastCommitAtRef.current < 400) return;
      setDraft(row.name); // seed the input from the latest name on edit start
      onStartEdit(row.id);
    },
    [commit, isEditing, onStartEdit, row.id, row.name],
  );

  return (
    <Animated.View entering={FadeInDown.delay(Math.min(index, 6) * 60).duration(300)}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${row.name}, ${row.meta}, ${row.distanceKm.toFixed(1)} km`}
        onPress={handleRowPress}
        style={({ pressed }) => [styles.rideCard, pressed && styles.rideCardPressed]}
      >
        <TraceThumb rideId={row.id} />

        <View style={styles.rideInfo}>
          <View style={styles.rideNameRow}>
            {isEditing ? (
              <TextInput
                ref={inputRef}
                value={draft}
                onChangeText={setDraft}
                onBlur={commit}
                onSubmitEditing={commit}
                returnKeyType="done"
                maxLength={40}
                selectionColor={colors.primary}
                placeholderTextColor={colors.onSurfaceVariant}
                style={styles.rideNameInput}
              />
            ) : (
              <Text numberOfLines={1} style={styles.rideName}>
                {row.name}
              </Text>
            )}
            <Pressable
              onPress={handleRenamePress}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={isEditing ? 'Save ride name' : 'Rename ride'}
              style={styles.renameBtn}
            >
              <MaterialCommunityIcons
                name={isEditing ? 'check' : 'pencil-outline'}
                size={15}
                color={isEditing ? colors.secondary : colors.onSurfaceVariant}
              />
            </Pressable>
          </View>
          <Text style={styles.rideMeta}>{row.meta}</Text>
        </View>

        <Text style={styles.rideDistance}>{`${row.distanceKm.toFixed(1)} km`}</Text>
      </Pressable>
    </Animated.View>
  );
});

// ─── Screen ──────────────────────────────────────────────────────────────────

export default function StatsScreen() {
  const [summaries, setSummaries] = useState<RideSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [editingRideId, setEditingRideId] = useState<number | null>(null);

  const loadRides = useCallback(async () => {
    try {
      const data = await listRides();
      setSummaries(data);
      setLoadError(false);
    } catch (e) {
      log.error(TAG, 'listRides failed', e);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  // Reload every time this tab comes into focus (stale data after a ride ends).
  useFocusEffect(
    useCallback(() => {
      void loadRides();
    }, [loadRides]),
  );

  const handleStartEdit = useCallback((id: number) => {
    setEditingRideId(id);
  }, []);

  const handleEndEdit = useCallback(
    (id: number, name: string) => {
      setEditingRideId(null);
      const trimmed = name.trim();
      if (!trimmed) return;
      // Optimistic update — renameRide ignores empty names anyway.
      setSummaries((prev) => prev.map((s) => (s.id === id ? { ...s, name: trimmed } : s)));
      renameRide(id, trimmed).catch((e: unknown) => {
        log.error(TAG, `renameRide(${id}) failed`, e);
        void loadRides(); // restore truth from the DB
      });
    },
    [loadRides],
  );

  const handleStartRide = useCallback(() => {
    router.push('/ride');
  }, []);

  const stats = useMemo(() => {
    let totalM = 0;
    let totalS = 0;
    let topSpeed = 0;
    let firstAt = 0;
    for (const s of summaries) {
      totalM += s.distanceM;
      totalS += s.durationS;
      if (s.maxSpeedKmh > topSpeed) topSpeed = s.maxSpeedKmh;
      if (firstAt === 0 || s.startedAt < firstAt) firstAt = s.startedAt;
    }
    return {
      count: summaries.length,
      totalKm: totalM / 1000,
      time: formatTimeKpi(totalS),
      topSpeed: Math.round(topSpeed),
      firstAt,
    };
  }, [summaries]);

  const rows = useMemo<RideRowData[]>(
    () =>
      summaries.map((s) => {
        const name = s.name?.trim();
        return {
          id: s.id,
          name: name ? name : `Ride – ${formatStamp(s.startedAt)}`,
          meta: `${formatShortDate(s.startedAt)} · ${formatDuration(s.durationS)}`,
          distanceKm: s.distanceM / 1000,
        };
      }),
    [summaries],
  );

  const week = useMemo(() => computeLast7Days(summaries), [summaries]);
  const maxWeekKm = useMemo(() => week.reduce((max, d) => (d.km > max ? d.km : max), 0), [week]);

  const renderRide = useCallback(({ item, index }: ListRenderItemInfo<RideRowData>) => (
    <RideRow row={item} index={index} isEditing={editingRideId === item.id}
      onStartEdit={handleStartEdit} onEndEdit={handleEndEdit} />
  ), [editingRideId, handleStartEdit, handleEndEdit]);

  return (
    <SafeAreaView edges={['top']} style={styles.screen}>
      <AppHeader />
      <FlatList
        data={rows}
        keyExtractor={rideKey}
        renderItem={renderRide}
        extraData={editingRideId}
        initialNumToRender={6}
        windowSize={5}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scroll}
        ListHeaderComponent={<View style={styles.summary}>

        {/* ── Page head ── */}
        <Animated.View entering={FadeInDown.duration(280)} style={styles.pageHead}>
          <SectionLabel>03 / RIDES</SectionLabel>
          <Text style={styles.pageTitle}>Rides</Text>
        </Animated.View>

        {/* ── Hero: total distance ── */}
        <Animated.View
          entering={FadeInDown.delay(60).duration(300)}
          style={styles.heroCard}
        >
          <SectionLabel>Total distance</SectionLabel>
          <View style={styles.heroValueRow}>
            <Text style={styles.heroValue}>{formatKm(stats.totalKm)}</Text>
            <Text style={styles.heroUnit}>KM</Text>
          </View>
          {stats.count > 0 ? (
            <Text style={styles.heroSince}>{`SINCE ${formatSince(stats.firstAt)}`}</Text>
          ) : null}
        </Animated.View>

        {/* ── KPI row ── */}
        <Animated.View entering={FadeInDown.delay(100).duration(300)} style={styles.kpiRow}>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>RIDES</Text>
            <Text style={styles.kpiValue}>{String(stats.count)}</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>TIME</Text>
            <View style={styles.kpiValueRow}>
              <Text style={styles.kpiValue}>{stats.time.value}</Text>
              <Text style={styles.kpiUnit}>{stats.time.unit}</Text>
            </View>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>TOP SPEED</Text>
            <View style={styles.kpiValueRow}>
              <Text style={styles.kpiValue}>{String(stats.topSpeed)}</Text>
              <Text style={styles.kpiUnit}> km/h</Text>
            </View>
          </View>
        </Animated.View>

        {/* ── Last 7 days chart ── */}
        <Animated.View entering={FadeInDown.delay(140).duration(300)} style={styles.chartCard}>
          <SectionLabel trailingText="KM">This week</SectionLabel>
          {maxWeekKm === 0 ? <Text style={styles.emptyBody}>No distance recorded in the last 7 days.</Text> : null}
          <View style={[styles.barsRow, maxWeekKm === 0 && styles.emptyBars]}>
            {week.map((day, i) => {
              const hasRides = day.km > 0 && maxWeekKm > 0;
              const height = hasRides
                ? Math.max(BAR_MIN_ACTIVE, (day.km / maxWeekKm) * CHART_HEIGHT)
                : BAR_MIN_HEIGHT;
              const isHighest = hasRides && day.km === maxWeekKm;
              const backgroundColor = isHighest
                ? colors.chart1
                : hasRides
                  ? colors.chart2
                  : colors.chart4;
              return (
                <View key={`bar-${i}`} style={styles.barCol}>
                  <View style={[styles.bar, { height, backgroundColor }]} />
                </View>
              );
            })}
          </View>
          <View style={styles.dayRow}>
            {week.map((day, i) => (
              <Text
                key={`day-${i}`}
                style={[styles.dayLetter, day.isToday && styles.dayLetterToday]}
              >
                {day.letter}
              </Text>
            ))}
          </View>
        </Animated.View>

        <SectionLabel>Ride history</SectionLabel>
        {loadError && <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>Couldn’t load your rides</Text>
          <Text style={styles.emptyBody}>Your saved rides haven’t been changed. Try loading them again.</Text>
          <PrimaryButton label="Try again" onPress={loadRides} variant="outline" />
        </View>}
        </View>}
        ListEmptyComponent={loading ? <ActivityIndicator color={colors.primary} style={styles.loader} />
          : loadError ? null : <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>Your first ride is ahead.</Text>
            <Text style={styles.emptyBody}>Record a ride to see your distance, time and route here.</Text>
            <PrimaryButton label="Start a ride" onPress={handleStartRide} />
          </View>}
      />
    </SafeAreaView>
  );
}

// ─── Styles ──────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scroll: {
    paddingHorizontal: 24,
    paddingTop: spacing.md,
    paddingBottom: 100,
    gap: spacing.md,
  },

  // Page head
  pageHead: {
    gap: spacing.xs,
  },
  pageTitle: {
    fontFamily: fonts.displayBold,
    fontSize: 30,
    lineHeight: 36,
    letterSpacing: -0.5,
    color: colors.onSurface,
  },

  // Hero card
  summary: { gap: 24, paddingBottom: 16 },
  emptyBars: { height: 36 },
  heroCard: { gap: 10, paddingVertical: 12 },
  heroAccent: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 3,
    backgroundColor: colors.primary,
  },
  heroValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
  },
  heroValue: {
    fontFamily: fonts.displayBold,
    fontSize: 64,
    lineHeight: 72,
    letterSpacing: -1,
    color: colors.primary,
  },
  heroUnit: {
    fontFamily: fonts.mono,
    fontSize: 14,
    color: colors.onSurfaceVariant,
  },
  heroSince: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },

  // KPI row
  kpiRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  kpiCard: { flex: 1, gap: 8, paddingVertical: 16, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.outlineVariant },
  kpiLabel: {
    fontFamily: fonts.mono,
    fontSize: 9,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  kpiValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 4,
  },
  kpiValue: {
    fontFamily: fonts.displayBold,
    fontSize: 20,
    lineHeight: 26,
    color: colors.onSurface,
  },
  kpiUnit: {
    fontFamily: fonts.display,
    fontSize: 13,
    color: colors.onSurfaceVariant,
  },

  // Chart card
  chartCard: {
    gap: spacing.sm,
    padding: spacing.md,
    backgroundColor: colors.surfaceContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.lg,
  },
  barsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    height: CHART_HEIGHT,
    marginTop: spacing.sm,
  },
  barCol: {
    flex: 1,
    height: '100%',
    justifyContent: 'flex-end',
  },
  bar: {
    width: '100%',
    borderTopLeftRadius: radius.sm,
    borderTopRightRadius: radius.sm,
  },
  dayRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  dayLetter: {
    flex: 1,
    textAlign: 'center',
    fontFamily: fonts.mono,
    fontSize: 9,
    letterSpacing: 1,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  dayLetterToday: {
    color: colors.primary,
  },

  // Ride log
  logSection: {
    gap: spacing.sm,
  },
  loader: {
    marginTop: spacing.lg,
  },
  rideList: {
    gap: spacing.sm,
  },

  // Ride row
  rideCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 4,
    minHeight: 48,
    padding: spacing.sm + 4,
    backgroundColor: colors.surfaceContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.lg,
  },
  rideCardPressed: {
    opacity: 0.82,
  },
  rideInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rideNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  rideName: {
    flex: 1,
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    lineHeight: 21,
    color: colors.onSurface,
  },
  rideNameInput: {
    flex: 1,
    padding: 0,
    fontFamily: fonts.bodyBold,
    fontSize: 16,
    lineHeight: 21,
    color: colors.onSurface,
    borderBottomWidth: 1,
    borderBottomColor: colors.primary,
    paddingBottom: 2,
  },
  renameBtn: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rideMeta: {
    fontFamily: fonts.body,
    fontSize: 12,
    letterSpacing: 0.2,
    color: colors.onSurfaceVariant,
  },
  rideDistance: {
    fontFamily: fonts.mono,
    fontSize: 14,
    textAlign: 'right',
    color: colors.primary,
  },

  // Trace thumbnail
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
  },
  thumbPlaceholder: {
    width: 18,
    height: 2,
    borderRadius: 1,
    backgroundColor: colors.outline,
  },
  // Empty state
  emptyCard: {
    gap: spacing.sm,
    padding: spacing.lg,
    backgroundColor: colors.surfaceContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.lg,
  },
  emptyTitle: {
    fontFamily: fonts.displayBold,
    fontSize: 18,
    textAlign: 'center',
    color: colors.onSurface,
  },
  emptyBody: {
    fontFamily: fonts.body,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
    color: colors.onSurfaceVariant,
    marginBottom: spacing.xs,
  },
});
