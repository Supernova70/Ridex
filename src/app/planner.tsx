import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import PrimaryButton from '@/components/PrimaryButton';
import SectionLabel from '@/components/SectionLabel';
import { freshOrigin } from '@/services/geocoding';
import { fetchMatrix, optimizeStops } from '@/services/routing';
import { useNavigation } from '@/state/navigation';
import { useNavSource } from '@/state/nav-source';
import { MAX_STOPS, usePlanner, type Stop } from '@/state/planner';
import { colors, radius, spacing, typography } from '@/theme';

type Estimate = Awaited<ReturnType<typeof fetchMatrix>>[number];

async function locate() {
  if (!(await Location.getForegroundPermissionsAsync()).granted) return;
  const position = await Location.getLastKnownPositionAsync({ maxAge: 60000, requiredAccuracy: 100 })
    ?? await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced, mayShowUserSettingsDialog: false });
  const { latitude: lat, longitude: lon, accuracy } = position.coords;
  return freshOrigin({ lat, lon, accuracy, timestamp: position.timestamp });
}

function formatEstimate(value: Estimate) {
  if (!value) return 'Route unavailable';
  const mins = Math.max(1, Math.ceil(value.duration / 60));
  const distance = value.distance < 1000 ? Math.round(value.distance) + ' m' : (value.distance / 1000).toFixed(1) + ' km';
  return distance + ' · ' + (mins >= 60 ? Math.floor(mins / 60) + ' h ' : '') + mins % 60 + ' min';
}

function Control({ label, icon, onPress }: {
  label: string;
  icon: 'arrow-up' | 'arrow-down' | 'close' | 'arrow-left';
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [styles.control, pressed && styles.pressed]}>
      <MaterialCommunityIcons name={icon} color={colors.onSurface} size={20} />
    </Pressable>
  );
}

export default function PlannerScreen() {
  const { stops, replace } = usePlanner();
  const ola = useNavSource(s => s.mode === 'ola');
  const setDestination = useNavigation(s => s.setDestination);
  const [estimates, setEstimates] = useState<Map<Stop, Estimate> | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<'compare' | 'optimize' | null>(null);
  const request = useRef<AbortController | null>(null);
  const count = stops.length;
  const compared = count > 0 && stops.every(stop => estimates?.has(stop));

  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setBusy(null);
  }, []);
  useFocusEffect(useCallback(() => cancel, [cancel]));

  function edit(next: Stop[]) {
    cancel();
    setNotice('');
    replace(next);
    if (!next.length) setEstimates(null);
  }

  function move(index: number, delta: number) {
    const next = stops.slice();
    next.splice(index + delta, 0, ...next.splice(index, 1));
    edit(next);
  }

  async function run(action: 'compare' | 'optimize') {
    if (request.current || !ola) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setBusy(action);
    setNotice('');
    const timeout = setTimeout(() => {
      if (signal.aborted) return;
      cancel();
      setNotice('Location timed out. Check GPS and try again.');
    }, 12000);
    try {
      const origin = await locate().catch(() => undefined);
      clearTimeout(timeout);
      if (signal.aborted) return;
      if (!origin) {
        setNotice('A recent location is required. Check GPS and location access.');
        return;
      }
      if (action === 'compare') {
        const values = await fetchMatrix(origin, stops, signal);
        if (signal.aborted) return;
        setEstimates(new Map(stops.map((stop, i) => [stop, values[i]])));
        setNotice('Direct estimates from your location are shown under each stop.');
      } else {
        const order = await optimizeStops(origin, stops, signal);
        if (signal.aborted) return;
        replace(order.map(i => stops[i]));
        setNotice(order.every((i, j) => i === j) ? 'Ola kept the current order.' : 'Stops reordered. Your destination stayed fixed.');
      }
    } catch (error) {
      if (!signal.aborted) setNotice((error as Error).message);
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) cancel();
    }
  }

  function preview(list: Stop[]) {
    if (!ola || !list.length || request.current) return;
    const points = list.map(({ name, lat, lon }) => ({ name, lat, lon }));
    const end = points[points.length - 1];
    setDestination(points.length > 1 ? { ...end, waypoints: points.slice(0, -1) } : end);
    router.dismissTo('/(tabs)/ride');
  }

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Control label="Back" icon="arrow-left" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/ride')} />
        <Text style={styles.heading}>Plan a ride</Text>
        {count > 0 && <Pressable accessibilityRole="button" accessibilityLabel="Clear" onPress={() => edit([])} style={styles.control}>
          <Text style={styles.action}>Clear</Text>
        </Pressable>}
      </View>
      {!ola ? <Text style={styles.body}>Choose Ola navigation in Settings to plan stops.</Text> : (
        <ScrollView contentContainerStyle={styles.content}>
          <SectionLabel trailingText={count + ' / ' + MAX_STOPS}>From my location</SectionLabel>
          {count === 0 && <Text style={styles.body}>
            Add places to visit in order, or compare direct trips to pick one. Your last stop is the destination.
          </Text>}
          {stops.map((stop, index) => (
            <View key={stop.lat + ',' + stop.lon} style={styles.card}>
              <View style={styles.row}>
                <Text style={styles.number}>{index + 1}</Text>
                <View style={styles.flex}>
                  <Text style={styles.title} numberOfLines={2}>{stop.name}</Text>
                  {index === count - 1 && <Text style={styles.action}>Destination</Text>}
                </View>
                {index > 0 && <Control label={'Move up ' + stop.name} icon="arrow-up" onPress={() => move(index, -1)} />}
                {index < count - 1 && <Control label={'Move down ' + stop.name} icon="arrow-down" onPress={() => move(index, 1)} />}
                <Control label={'Remove ' + stop.name} icon="close" onPress={() => edit(stops.filter(s => s !== stop))} />
              </View>
              {stop.displayName && stop.displayName !== stop.name && <Text numberOfLines={2} style={styles.body}>{stop.displayName}</Text>}
              {compared && <View style={styles.row}>
                <Text style={[styles.flex, styles.body]}>Direct · {formatEstimate(estimates?.get(stop) ?? null)}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={'Preview only ' + stop.name}
                  disabled={!!busy} style={styles.control} onPress={() => preview([stop])}>
                  <Text style={styles.action}>Only this stop</Text>
                </Pressable>
              </View>}
            </View>
          ))}
          {count < MAX_STOPS && <PrimaryButton label="+ Add a stop" variant={count ? 'outline' : 'primary'} disabled={!!busy}
            onPress={() => {
              setNotice('');
              router.push({ pathname: '/search', params: { pickStop: '1' } });
            }} />}
          {count >= 2 && <>
            <SectionLabel>Ola Maps</SectionLabel>
            <Text style={styles.body}>Compare direct bike trips from here to each stop ({count} matrix pairs). Preview all stops for the full trip time.</Text>
            <PrimaryButton label={compared ? 'Refresh estimates' : 'Compare travel times'} variant="outline"
              disabled={!!busy} loading={busy === 'compare'} onPress={() => run('compare')} />
            {count >= 3 ? <PrimaryButton label="Optimize order · keep destination" variant="outline"
              disabled={!!busy} loading={busy === 'optimize'} onPress={() => run('optimize')} />
              : <Text style={styles.body}>Add a third stop to optimize the order before your destination.</Text>}
          </>}
          {!!notice && <Text accessibilityLiveRegion="polite" style={styles.body}>{notice}</Text>}
          {!!busy && <PrimaryButton variant="outline" label="Cancel" onPress={cancel} />}
        </ScrollView>
      )}
      {ola && count > 0 && <PrimaryButton label={count > 1 ? 'Preview all ' + count + ' stops' : 'Preview route'}
        disabled={!!busy} onPress={() => preview(stops)} />}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background, paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.sm },
  heading: { flex: 1, ...typography.display, fontSize: 28, color: colors.onSurface },
  content: { gap: spacing.md, paddingVertical: spacing.md },
  card: { backgroundColor: colors.surfaceContainerHigh, borderRadius: radius.md, padding: spacing.sm, gap: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center' },
  number: { ...typography.monoLarge, color: colors.accentFg, width: 24, textAlign: 'center', marginRight: spacing.xs },
  title: { ...typography.title, fontSize: 15, color: colors.onSurface },
  flex: { flex: 1 },
  control: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.5 },
  action: { ...typography.bodySmall, color: colors.accentFg },
  body: { ...typography.body, lineHeight: 20, color: colors.onSurfaceVariant },
});
