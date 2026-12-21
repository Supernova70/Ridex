import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Alert, Share, Linking, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import * as Location from 'expo-location';
import * as IntentLauncher from 'expo-intent-launcher';

import { directionForManeuver } from '@/ble/nav-packet';
import Icon from '@/components/Icon';
import PrimaryButton from '@/components/PrimaryButton';
import { trafficLegend } from '@/components/ride/traffic-legend';
import RoutePicker from '@/components/ride/RoutePicker';
import { log } from '@/lib/log';
import { exportBridgeDiagnostics, getBridgeHealth, type BridgeHealth } from '@/services/nav-bridge/listener';
import { useConnection } from '@/state/connection';
import { completeArrivalSession, startRideSession, stopRideSession } from '@/services/ride-session';
import { useGoogleBridgeSetup } from '@/state/google-bridge-setup';
import { getGuidanceStep, useNavigation } from '@/state/navigation';
import { useNavSource } from '@/state/nav-source';
import { useRide } from '@/state/ride';
import { useTelemetry } from '@/state/telemetry';
import { colors, fonts, radius, spacing } from '@/theme';

// ─── Shared helpers ───────────────────────────────────────────────────────────

const BRIDGE_FRESH_MS = 90_000;

function fmtDist(m: number): string {
  return m > 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

function fmtClock(epochMs: number): string {
  const d = new Date(epochMs);
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
}

/** Arrival clock time given a load timestamp + route duration. '--:--' until loaded. */
function fmtEta(loadedAt: number, durationS: number): string {
  if (!loadedAt) return '--:--';
  return fmtClock(loadedAt + durationS * 1000);
}

/** Countdown-style duration — MM:SS, or HH:MM:SS when an hour or more. */
function fmtCountdown(totalS: number): string {
  const s = Math.max(0, Math.round(totalS));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
  }
  return `${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
}

/** Use the same classification as the bike; never invent an arrow for an unknown step. */
function iconForManeuver(maneuver: string): string {
  switch (directionForManeuver(maneuver, 0).dir) {
    case 'u': return 'solar:arrow-down-bold';
    case 'i': return 'solar:arrow-up-bold';
    case 'j': return 'solar:arrow-left-bold';
    case 'g': return 'solar:arrow-right-bold';
    case 'fork-left':
    case 'v': return 'solar:arrow-left-up-bold';
    case 'V': return 'solar:arrow-right-up-bold';
    case 'p': return /left$/i.test(maneuver.trim()) ? 'solar:arrow-left-bold' : 'solar:arrow-right-bold';
    case 'B': return 'ph:map-pin-fill';
    default: return /recalculat/i.test(maneuver) ? 'solar:refresh-linear' : 'solar:route-linear';
  }
}

// ─── Reanimated loading skeleton ──────────────────────────────────────────────

function LoadingSkeleton() {
  const opacity = useSharedValue(1);
  useEffect(() => {
    opacity.value = withRepeat(withTiming(0.25, { duration: 650 }), -1, true);
  }, [opacity]);
  const animStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  return (
    <View style={skelStyles.wrap}>
      <View style={skelStyles.row}>
        <Icon color={colors.primary} name="solar:magnifer-linear" size={18} />
        <Animated.Text style={[skelStyles.title, animStyle]}>
          Finding best routes…
        </Animated.Text>
      </View>
      <View style={skelStyles.chips}>
        {[88, 100, 80].map((w, i) => (
          <Animated.View key={i} style={[skelStyles.chip, { width: w }, animStyle]} />
        ))}
      </View>
      <Animated.View style={[skelStyles.bar, animStyle]} />
    </View>
  );
}

const skelStyles = StyleSheet.create({
  wrap: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { fontFamily: fonts.bodyBold, fontSize: 15, color: colors.onSurfaceVariant },
  chips: { flexDirection: 'row', gap: spacing.sm },
  chip: { height: 64, borderRadius: radius.md, backgroundColor: colors.surfaceMuted },
  bar: { height: 48, borderRadius: radius.md, backgroundColor: colors.surfaceMuted },
});

// ─── Route preview bottom card ────────────────────────────────────────────────

export function RoutePreview({ onLayout }: { onLayout?: (event: LayoutChangeEvent) => void }) {
  const routeError = useNavigation((s) => s.errorMessage);
  const destination = useNavigation((s) => s.destination);
  const routes = useNavigation((s) => s.routes);
  const selectedRouteIndex = useNavigation((s) => s.selectedRouteIndex);
  const status = useNavigation((s) => s.status);
  const loadRoute = useNavigation((s) => s.loadRoute);
  const startNav = useNavigation((s) => s.startNavigation);
  const reset = useNavigation((s) => s.reset);

  const handleStartNavigation = useCallback(() => {
    startNav();
    startRideSession().catch((e) => {
      log.error('NavSheet', 'Failed to start ride session', e);
    });
  }, [startNav]);

  // Epoch ms when the current route finished loading — pure render-time ETA source.
  const [loadedAt, setLoadedAt] = useState(0);

  const [locationAttempt, setLocationAttempt] = useState(0);
  const [locationFailure, setLocationFailure] = useState<object | null>(null);
  const locationFailed = locationFailure === destination;
  const retryLocation = useCallback(() => {
    setLocationFailure(null);
    setLocationAttempt((attempt) => attempt + 1);
  }, []);
  const route = routes[selectedRouteIndex] ?? null;

  // Resolve a recent fix first, then request GPS. Ignore work from dismissed destinations.
  useEffect(() => {
    if (!destination || destination.name === '__PIN_DROP__' || destination.pendingPin) return;
    let cancelled = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        const locate = async () => await Location.getLastKnownPositionAsync({ maxAge: 120000, requiredAccuracy: 200 })
          ?? await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        const loc = await Promise.race([
          locate(),
          new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(new Error('Location lookup timed out')), 20000);
          }),
        ]);
        clearTimeout(deadline);
        if (cancelled) return;
        const current = useNavigation.getState();
        if (current.destination !== destination || current.status !== 'idle') return;
        await loadRoute(loc.coords.latitude, loc.coords.longitude);
        if (!cancelled) setLoadedAt(Date.now());
      } catch (e) {
        log.warn('NavSheet', 'Failed to prepare route', e);
        if (!cancelled) setLocationFailure(destination);
      } finally {
        clearTimeout(deadline);
      }
    })();
    return () => { cancelled = true; clearTimeout(deadline); };
  }, [destination, loadRoute, locationAttempt]);

  if (!destination || destination.pendingPin || destination.name === '__PIN_DROP__') return null;

  if (status === 'idle') {
    return (
      <View style={styles.previewCard} onLayout={onLayout}>
        <Text style={styles.previewError}>{locationFailed ? 'Could not get your location' : 'Finding your location…'}</Text>
        <Text style={styles.locationHint}>{locationFailed ? 'Check location access and try again near a window or outdoors.' : 'Keep location on. A GPS fix may take a moment.'}</Text>
        {locationFailed && <PrimaryButton label="Try again" onPress={retryLocation} />}
        <Pressable accessibilityRole="button" onPress={reset} style={styles.previewBtn}>
          <Text style={styles.previewBtnText}>Cancel</Text>
        </Pressable>
      </View>
    );
  }

  if (status === 'loading') {
    return (
      <View style={styles.previewCard} onLayout={onLayout}>
        <LoadingSkeleton />
      </View>
    );
  }

  if (status === 'error') {
    return (
      <View style={styles.previewCard} onLayout={onLayout}>
        <View style={styles.errorRow}>
          <MaterialCommunityIcons color={colors.error} name="wifi-off" size={20} />
          <Text style={styles.previewError}>{routeError || 'Could not find a route'}</Text>
        </View>
        <PrimaryButton label="Try again" onPress={() => useNavigation.getState().setDestination({ ...destination })} />
        <Pressable onPress={reset} style={styles.previewBtn}>
          <Text style={styles.previewBtnText}>Dismiss</Text>
        </Pressable>
      </View>
    );
  }

  if (status === 'preview' && route) {
    const etaStr = fmtEta(loadedAt, route.duration);
    const levels = [...new Set(route.traffic?.map(segment => segment.level))].sort((a, b) => a - b);

    return (
      <View style={styles.previewCard} onLayout={onLayout}>
        <View style={styles.accentLeft} />

        <View style={styles.cardHeadRow}>
          <Text style={styles.eyebrow}>{route.mode === 'driving' ? 'OSRM · Car route' : 'Ola · Bike route'}</Text>
          <View style={styles.statePill}>
            <Text style={styles.statePillText}>Not navigating</Text>
          </View>
        </View>

        {!!destination.waypoints?.length && (
          <Text numberOfLines={2} style={styles.locationHint}>
            {[...destination.waypoints, destination].map((stop, index) => `${index + 1}. ${stop.name}`).join(' → ')}
          </Text>
        )}
        <RoutePicker />
        {levels.length > 0 && (
          <View accessible style={styles.trafficRow}
            accessibilityLabel={`Ola Maps traffic at route calculation. ${levels.map(level => trafficLegend[level].label).join(', ')}`}>
            <Text style={styles.locationHint}>Ola traffic · {loadedAt ? fmtClock(loadedAt) : 'at search'}</Text>
            {levels.map(level => (
              <View key={level} style={styles.trafficItem}>
                <View style={[styles.trafficLine, { backgroundColor: trafficLegend[level].color }]} />
                <Text style={styles.locationHint}>{trafficLegend[level].label}</Text>
              </View>
            ))}
          </View>
        )}

        <View style={styles.etaBlock}>
          <Text style={styles.eyebrow}>ETA</Text>
          <View style={styles.etaRow}>
            <Text style={styles.etaTime}>{etaStr}</Text>
            <Text style={styles.etaMeta}>· {Math.round(route.duration / 60)} MIN</Text>
          </View>
        </View>

        <PrimaryButton
          label="Start navigation"
          onPress={handleStartNavigation}
          icon="solar:map-arrow-right-bold"
        />
        <Pressable onPress={reset} style={styles.cancelLink}>
          <Text style={styles.cancelLinkText}>Cancel</Text>
        </Pressable>
      </View>
    );
  }

  return null;
}

// ─── Active turn-by-turn card ─────────────────────────────────────────────────

export function NavInstructionCard({ onLayout }: { onLayout?: (event: LayoutChangeEvent) => void }) {
  const route = useNavigation((s) => s.route);
  const stepIndex = useNavigation((s) => s.currentStepIndex);
  const status = useNavigation((s) => s.status);
  const sessionReady = useNavigation((s) => s.sessionReady);
  const liveDistance = useTelemetry((s) => s.hasManeuver ? s.currentDistanceM : null);
  const etaAtMs = useTelemetry((s) => s.currentEtaAtMs);
  const secondsLeft = useTelemetry((s) => s.currentEtaAtMs == null ? null :
    Math.max(0, Math.round((s.currentEtaAtMs - s.lastUpdatedAt) / 1000)));
  const speedKmh = useTelemetry((s) => Math.round(s.currentSpeedKmh));
  const afterTurnM = useMemo(() => {
    let total = 0;
    if (route) {
      for (let i = stepIndex + 1; i < route.steps.length; i++) total += route.steps[i].distance;
    }
    return total;
  }, [route, stepIndex]);

  const handleStopNavigation = useCallback(() => {
    stopRideSession().catch((e) => {
      log.error('NavSheet', 'Failed to stop ride session', e);
    });
  }, []);

  const handleAdvanceStep = useCallback(() => {
    const nav = useNavigation.getState();
    const isLastStep = !nav.route || nav.currentStepIndex + 1 >= nav.route.steps.length;
    nav.advanceStep();
    if (isLastStep) {
      completeArrivalSession().catch((e) => {
        log.error('NavSheet', 'Failed to complete arrival session', e);
      });
    }
  }, []);

  if (status !== 'active' || !route) return null;
  const step = getGuidanceStep(route, stepIndex);
  if (!step) return null;

  const distance = sessionReady && liveDistance !== null ? liveDistance : step.distance;
  const remainingDist = distance + afterTurnM;
  const etaStr = etaAtMs == null ? '--:--' : fmtClock(etaAtMs);
  const nextStep = getGuidanceStep(route, stepIndex + 1);

  const distIsKm = distance >= 1000;
  const distValue = distIsKm ? (distance / 1000).toFixed(1) : `${Math.round(distance)}`;

  return (
    <ScrollView
      onLayout={onLayout}
      style={styles.navDock}
      contentContainerStyle={styles.navCard}
      showsVerticalScrollIndicator
      bounces={false}
    >
      <View style={styles.accentLeft} />

      {/* Current turn */}
      <View style={styles.navMain}>
        <View style={styles.turnBox}>
          <Icon color={colors.onPrimary} name={iconForManeuver(step.maneuver)} size={48} />
        </View>
        <View style={styles.navHeadText}>
          <Text style={styles.eyebrow}>Next instruction</Text>
          <Text style={styles.navInstruction} numberOfLines={2}>
            {step.instruction}
          </Text>
        </View>
      </View>

      {/* Distance to turn + ETA */}
      <View style={styles.navDistRow}>
        <View>
          <Text style={styles.eyebrow}>Distance to turn</Text>
          <View style={styles.distValueRow}>
            <Text style={styles.distValue}>{distValue}</Text>
            <Text style={styles.distUnit}>{distIsKm ? 'km' : 'm'}</Text>
          </View>
        </View>
        <View style={styles.etaCol}>
          <Text style={styles.eyebrow}>ETA</Text>
          <Text style={styles.etaNavValue}>{etaStr}</Text>
        </View>
      </View>

      {/* Then — next maneuver preview */}
      {nextStep && (
        <View style={styles.thenRow}>
          <Text style={styles.thenLabel}>Then</Text>
          <Text style={styles.thenText} numberOfLines={1}>
            {nextStep.instruction}
          </Text>
          <Text style={styles.thenDist}>{fmtDist(nextStep.distance)}</Text>
        </View>
      )}

      {/* Mini stats */}
      <View style={styles.miniStats}>
        <View style={styles.miniStat}>
          <Text style={styles.miniLabel}>Remain</Text>
          <Text style={styles.miniValue}>
            {(remainingDist / 1000).toFixed(1)}
            <Text style={styles.miniUnit}> km</Text>
          </Text>
        </View>
        <View style={styles.miniStat}>
          <Text style={styles.miniLabel}>Speed</Text>
          <Text style={[styles.miniValue, styles.miniValuePrimary]}>
            {speedKmh}
            <Text style={styles.miniUnit}> km/h</Text>
          </Text>
        </View>
        <View style={styles.miniStat}>
          <Text style={styles.miniLabel}>Time</Text>
          <Text style={styles.miniValue}>{secondsLeft == null ? '--:--' : fmtCountdown(secondsLeft)}</Text>
        </View>
      </View>

      <PrimaryButton
        variant="destructive"
        label="Stop navigation"
        icon="solar:stop-bold"
        onPress={handleStopNavigation}
      />

      {/* Manual step advance — auto-advance can't fire past the final step. */}
      {sessionReady && (
        <Pressable onPress={handleAdvanceStep} style={styles.advanceLink}>
          <Text style={styles.advanceLinkText}>Manual: next step</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

// ─── Google Maps bridge panel ─────────────────────────────────────────────────

function ChecklistRow({
  done,
  label,
  doneLabel,
  iconDone,
  iconPending,
  onPress,
}: {
  done: boolean;
  label: string;
  doneLabel: string;
  iconDone: string;
  iconPending: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.checkRow, pressed && { opacity: 0.75 }]}
    >
      <View style={[styles.checkIconBox, done && styles.checkIconBoxDone]}>
        <Icon
          color={done ? colors.secondary : colors.onSurfaceMuted}
          name={done ? iconDone : iconPending}
          size={20}
        />
      </View>
      <View style={styles.checkTextCol}>
        <Text style={styles.checkLabel}>{label}</Text>
        <Text style={[styles.checkState, { color: done ? colors.onSurfaceVariant : colors.primary }]}>
          {done ? doneLabel : 'Action needed'}
        </Text>
      </View>
      <Icon color={colors.onSurfaceMuted} name="solar:alt-arrow-right-linear" size={20} />
    </Pressable>
  );
}

export function BridgePanel({
  onStart,
  bridgeStartError,
}: {
  onStart: () => void;
  bridgeStartError: 'bridge-unavailable' | 'bike-not-connected' | 'start-failed' | null;
}) {
  const riding = useNavSource((s) => s.isGoogleMapsRiding);
  const stopGoogleMapsRide = useNavSource((s) => s.stopGoogleMapsRide);
  const notificationGranted = useGoogleBridgeSetup((s) => s.notificationGranted);
  const batteryPromptSeen = useGoogleBridgeSetup((s) => s.batteryPromptSeen);
  const batteryConfigured = useGoogleBridgeSetup((s) => s.batteryConfiguredByUser);
  const isVirtual = useConnection((s) => s.isVirtual);
  const connected = useConnection((s) => s.status === 'connected');
  const maneuver = useTelemetry(useShallow(s => ({hasManeuver:s.hasManeuver,currentDirection:s.currentDirection,currentDistanceM:s.currentDistanceM,currentEtaAtMs:s.currentEtaAtMs})));

  const setupComplete = notificationGranted && batteryPromptSeen;

  // Poll bridge event freshness while riding — drives the stage chips.
  // setState lives only in the interval callback (external-system subscription).
  const [receivingEvents, setReceivingEvents] = useState(false);
  const [lastIconHash, setLastIconHash] = useState('');
  const [parseFailure, setParseFailure] = useState<string | null>(null);
  const [lastParseSource, setLastParseSource] = useState<'icon' | 'text' | null>(null);
  const [phase, setPhase] = useState<BridgeHealth['phase']>('waiting');
  useEffect(() => {
    if (!riding) return;
    const tick = () => {
      const health = getBridgeHealth();
      setPhase(health.phase);
      setReceivingEvents(
        health.phase === 'guiding' && health.lastManeuverAt > 0 && Date.now() - health.lastManeuverAt < BRIDGE_FRESH_MS,
      );
      setLastIconHash(health.lastIconHash);
      setParseFailure(health.lastFailureReason);
      setLastParseSource(health.lastParseSource);
    };
    tick();
    const id = setInterval(tick, 2000);
    return () => clearInterval(id);
  }, [riding]);

  const fresh = riding && receivingEvents;
  const stage = !setupComplete ? 'setup' : !riding ? 'ready' : fresh ? 'receiving' : 'listening';

  const statusCopy: Record<typeof stage, { title: string; body: string }> = {
    setup: {
      title: 'Setup required',
      body: 'Allow notification access and review battery settings before starting a Maps ride.',
    },
    ready: {
      title: isVirtual ? 'Preview ready' : connected ? 'Bridge ready' : 'Connect your bike',
      body: isVirtual
        ? 'Start a bridge ride, then navigate in Google Maps. Turns appear here only. No Bluetooth packets are sent.'
        : connected
          ? 'Start a bridge ride here, then open Google Maps and begin navigation.'
          : 'Connect your bike in Settings before starting a bridge ride.',
    },
    listening: {
      title: 'Waiting for directions',
      body: isVirtual
        ? 'Start navigation in Google Maps to preview turns here. Nothing is sent to a bike.'
        : 'Listening for Google Maps directions. Start navigation in Maps to share turns with your bike.',
    },
    receiving: {
      title: 'Receiving turn events',
      body: isVirtual ? 'Preview only. No Bluetooth packets are sent.' : 'RideX is reading directions from Google Maps.',
    },
  };

  const holds: Partial<Record<BridgeHealth['phase'], {title:string;body:string}>> = {
    rerouting: {title:'Google Maps is rerouting',body:'Previous guidance is suspended. Waiting for the new maneuver.'},
    stale: {title:'Waiting for fresh guidance',body:'The last Maps update expired. Ride recording continues.'},
    'listener-disconnected': {title:'Reconnecting to Maps notifications',body:'Guidance is suspended while Android reconnects the listener. Ride recording continues.'},
    ending: {title:'Maps navigation stopped',body:'Waiting briefly for a replacement notification before finishing the ride.'},
  };
  const copy = riding && holds[phase] ? holds[phase]! : riding && parseFailure ? {title:'Maps update could not be decoded',body: parseFailure === 'missing-distance' ? 'The notification did not contain a next-turn distance. Waiting for a complete update.' : 'Notifications are arriving, but this maneuver could not be recognized. Export diagnostics so its icon can be checked.'} : statusCopy[stage];
  const waitingForEta = fresh && !isVirtual && maneuver.hasManeuver &&
    maneuver.currentDirection !== 'B' && maneuver.currentEtaAtMs == null;
  const paused = riding && Boolean(holds[phase] || parseFailure || waitingForEta);
  const firstStage = !setupComplete ? 'Setup' : !connected && !riding ? 'Connect' : 'Ready';
  const stageActiveIndex = paused ? 1 : stage === 'receiving' ? 2 : stage === 'listening' ? 1 : 0;

  const openGoogleMaps = useCallback(() => {
    IntentLauncher.startActivityAsync('android.intent.action.VIEW', {data:'geo:0,0',packageName:'com.google.android.apps.maps'}).catch(() =>
      Linking.openURL('https://maps.google.com').catch((e) =>
        log.error('BridgePanel', 'Failed to open Google Maps', e),
      ),
    );
  }, []);

  return (
    <ScrollView
      style={styles.panelFlex}
      contentContainerStyle={styles.panelScroll}
      showsVerticalScrollIndicator={false}
    >
      {/* Status card */}
      <View style={styles.panelCard}>
        <View style={styles.accentLeft} />
        <Text style={styles.eyebrow}>Bridge status</Text>
        <Text style={styles.panelTitle}>{waitingForEta ? 'Waiting for an ETA' : copy.title}</Text>
        <Text style={styles.panelBody}>{waitingForEta
          ? 'Bike guidance will resume when Google Maps provides an arrival time. Ride recording continues.'
          : copy.body}</Text>
        {riding && isVirtual && <Text selectable style={styles.bridgeDiagnostic}>
          {fresh && maneuver.hasManeuver
            ? `VIRTUAL · ${maneuver.currentDirection.toUpperCase() === 'J' ? 'Left' : maneuver.currentDirection.toUpperCase() === 'G' ? 'Right' : maneuver.currentDirection.toUpperCase() === 'U' ? 'U-turn' : maneuver.currentDirection === 'v' ? 'Bear left' : maneuver.currentDirection === 'V' ? 'Bear right' : maneuver.currentDirection === 'fork-left' ? 'Left fork' : maneuver.currentDirection === 'roundabout' ? 'Roundabout' : maneuver.currentDirection === 'C' ? 'Clear' : maneuver.currentDirection === 'B' ? 'Arrival' : maneuver.currentDirection === 'p' ? 'Sharp turn (side unverified)' : 'Straight'} · ${fmtDist(maneuver.currentDistanceM)} · ETA ${maneuver.currentEtaAtMs == null ? 'unknown' : fmtClock(maneuver.currentEtaAtMs)}`
            : 'VIRTUAL · Guidance suspended / waiting'}
        </Text>}
        {riding && lastIconHash ? (
          <Text selectable style={styles.bridgeDiagnostic}>
            ICON {lastIconHash} · {parseFailure ?? lastParseSource ?? 'waiting'}
          </Text>
        ) : null}

        <Pressable accessibilityRole="button" style={styles.diagnosticExport} onPress={() => {
          Share.share({message:exportBridgeDiagnostics(),title:'RideX bridge diagnostics'}).catch(error => log.error('BridgePanel','Diagnostic export failed',error));
        }}><Text style={styles.bridgeDiagnostic}>Export bridge diagnostics</Text></Pressable>
        <View style={styles.stageChips}>
          {[firstStage, paused ? 'Waiting' : 'Listening', 'Receiving'].map((label, i) => {
            const active = i === stageActiveIndex;
            return (
              <View key={label} style={[styles.stageChip, active && styles.stageChipActive]}>
                <Text style={[styles.stageChipText, active && styles.stageChipTextActive]}>
                  {label}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      {/* Dev-client error — shown when Expo Go is running */}
      {bridgeStartError === 'bridge-unavailable' && (
        <View style={styles.errBox}>
          <Text style={styles.errText}>
            Dev client required. Build with:{' '}
            <Text style={{ fontFamily: fonts.mono }}>
              eas build --profile development --platform android
            </Text>
          </Text>
        </View>
      )}
      {bridgeStartError === 'bike-not-connected' && (
        <View style={styles.errBox}>
          <Text style={styles.errText}>Connect your motorcycle before starting the bridge ride.</Text>
        </View>
      )}
      {bridgeStartError === 'start-failed' && (
        <View style={styles.errBox}>
          <Text style={styles.errText}>The bridge could not start cleanly. Nothing was sent; try again.</Text>
        </View>
      )}

      {/* Actions */}
      {riding ? (
        <PrimaryButton
          variant="destructive"
          label="Stop ride"
          icon="solar:stop-bold"
          onPress={() => { void stopGoogleMapsRide().catch(error => {
            log.error('BridgePanel', 'Could not finish ride', error);
            Alert.alert('Could not finish ride', 'Tap Stop ride to retry. Your captured trace is retained.');
          }); }}
        />
      ) : (
        <PrimaryButton label="Start bridge ride" icon="solar:play-bold" onPress={onStart} />
      )}
      <PrimaryButton
        variant="outline"
        label="Open Google Maps"
        icon="solar:map-arrow-right-linear"
        onPress={openGoogleMaps}
      />

      {/* Setup checklist */}
      <Text style={styles.eyebrow}>Setup checklist</Text>
      <ChecklistRow
        done={notificationGranted}
        label="Notification access"
        doneLabel="Granted"
        iconDone="solar:check-read-bold"
        iconPending="ph:bell-ringing"
        onPress={() => router.push('/notification-access?next=battery')}
      />
      <ChecklistRow
        done={batteryConfigured}
        label="Battery settings"
        doneLabel="Confirmed by you"
        iconDone="solar:check-read-bold"
        iconPending="solar:battery-charge-linear"
        onPress={() => router.push('/battery-optimization')}
      />

      <Pressable
        onPress={() => router.push('/(tabs)/settings')}
        style={({ pressed }) => [styles.changeModeLink, pressed && { opacity: 0.5 }]}
      >
        <Text style={styles.changeModeText}>Change mode in Settings</Text>
      </Pressable>
    </ScrollView>
  );
}

// ─── Record-only panel ────────────────────────────────────────────────────────

export function RecordOnlyPanel({
  onStart,
  onStop,
  starting,
}: {
  onStart: () => void;
  onStop: () => void;
  starting: boolean;
}) {
  const isRecording = useRide((s) => s.isRecording);
  const startedAt = useRide((s) => s.startedAt);
  const distanceM = useRide((s) => s.distanceM);
  const maxSpeedKmh = useRide((s) => s.maxSpeedKmh);
  const avgSpeedKmh = useRide((s) => s.avgSpeedKmh);
  // Render driver + clock source — the GPS recorder updates telemetry ~1×/s
  // while running, so elapsed time stays fresh without any timers here.
  const lastUpdatedAt = useTelemetry((s) => s.lastUpdatedAt);

  const elapsedS =
    isRecording && startedAt && lastUpdatedAt
      ? Math.max(0, Math.floor((lastUpdatedAt - startedAt) / 1000))
      : 0;

  if (!isRecording) {
    return (
      <ScrollView
        style={styles.panelFlex}
        contentContainerStyle={styles.panelScroll}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.panelCard}>
          <View style={styles.accentLeft} />
          <Text style={styles.eyebrow}>Session</Text>
          <Text style={styles.panelTitle}>GPS recording only</Text>
          <Text style={styles.panelBody}>
            Track your ride with GPS — distance, speed and full route history saved to this device.
            No turn arrows are sent to the cluster.
          </Text>
        </View>
        <PrimaryButton
          label="Start recording"
          icon="solar:play-bold"
          onPress={onStart}
          loading={starting}
        />
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={styles.panelFlex}
      contentContainerStyle={styles.panelScroll}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.panelCard}>
        <View style={styles.accentLeft} />
        <Text style={styles.eyebrow}>Elapsed time</Text>
        <Text style={styles.recordTime}>{fmtCountdown(elapsedS)}</Text>
        <Text style={styles.panelBody}>Recording GPS trace. Ride saves automatically on stop.</Text>
      </View>

      <View style={styles.miniStats}>
        <View style={styles.miniStat}>
          <Text style={styles.miniLabel}>Distance</Text>
          <Text style={styles.miniValue}>
            {(distanceM / 1000).toFixed(2)}
            <Text style={styles.miniUnit}> km</Text>
          </Text>
        </View>
        <View style={styles.miniStat}>
          <Text style={styles.miniLabel}>Top speed</Text>
          <Text style={[styles.miniValue, styles.miniValuePrimary]}>
            {Math.round(maxSpeedKmh)}
            <Text style={styles.miniUnit}> km/h</Text>
          </Text>
        </View>
        <View style={styles.miniStat}>
          <Text style={styles.miniLabel}>Avg speed</Text>
          <Text style={styles.miniValue}>
            {Math.round(avgSpeedKmh)}
            <Text style={styles.miniUnit}> km/h</Text>
          </Text>
        </View>
      </View>

      <PrimaryButton
        variant="destructive"
        label="Stop recording"
        icon="solar:stop-bold"
        onPress={onStop}
      />
    </ScrollView>
  );
}

// ─── Pin drop hint banner ─────────────────────────────────────────────────────

export function PinDropHint({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <View style={styles.pinHintBanner}>
      <MaterialCommunityIcons color={colors.primary} name="gesture-tap" size={18} />
      <Text style={styles.pinHintText}>Long-press on the map to drop a pin</Text>
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  diagnosticExport: {minHeight:48,justifyContent:'center'},
  eyebrow: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.8,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  accentLeft: {
    position: 'absolute',
    left: 0,
    top: 24,
    bottom: 24,
    width: 2,
    backgroundColor: colors.primary,
  },

  // Pin drop hint
  pinHintBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    alignSelf: 'center',
    backgroundColor: 'rgba(14,12,10,0.92)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.primaryMuted,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  pinHintText: {
    fontFamily: fonts.bodyBold,
    fontSize: 12,
    color: colors.primary,
  },

  // Active nav instruction card
  // Anchor against the full-screen overlay, never a zero-height wrapper.
  // Constrain tall instructions/large text so they scroll instead of leaving the screen.
  navDock: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    bottom: spacing.md,
    maxHeight: '60%',
    borderRadius: radius.lg,
    backgroundColor: colors.surfaceContainer,
  },
  navCard: {
    backgroundColor: colors.surfaceContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.md,

  },
  navMain: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
  },
  turnBox: {
    width: 80,
    height: 80,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  navHeadText: {
    flex: 1,
    gap: spacing.xs,
    paddingTop: spacing.xs,
  },
  navInstruction: {
    fontFamily: fonts.displayBold,
    fontSize: 20,
    lineHeight: 26,
    color: colors.onSurface,
  },
  navDistRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: colors.outlineVariant,
    paddingTop: spacing.md,
    gap: spacing.md,
  },
  distValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
    marginTop: spacing.xs,
  },
  distValue: {
    fontFamily: fonts.displayBold,
    fontSize: 44,
    lineHeight: 46,
    color: colors.primary,
    fontVariant: ['tabular-nums'],
  },
  distUnit: {
    fontFamily: fonts.displayBold,
    fontSize: 20,
    color: colors.primary,
  },
  etaCol: {
    alignItems: 'flex-end',
  },
  etaNavValue: {
    fontFamily: fonts.displayBold,
    fontSize: 20,
    color: colors.onSurface,
    marginTop: spacing.xs,
    fontVariant: ['tabular-nums'],
  },
  thenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  thenLabel: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  thenText: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.onSurface,
  },
  thenDist: {
    fontFamily: fonts.monoBold,
    fontSize: 12,
    color: colors.onSurfaceVariant,
  },
  miniStats: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  miniStat: {
    flex: 1,
    backgroundColor: colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    padding: spacing.sm,
    gap: 2,
  },
  miniLabel: {
    fontFamily: fonts.mono,
    fontSize: 9,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  miniValue: {
    fontFamily: fonts.displayBold,
    fontSize: 18,
    color: colors.onSurface,
    fontVariant: ['tabular-nums'],
  },
  miniValuePrimary: {
    color: colors.primary,
  },
  miniUnit: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: colors.onSurfaceVariant,
  },
  advanceLink: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: spacing.xs,
  },
  advanceLinkText: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    color: colors.onSurfaceMuted,
  },

  // Route preview bottom sheet
  trafficRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10 },
  trafficItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  trafficLine: { height: 5, width: 14, borderRadius: 3 },
  locationHint: {
    fontFamily: fonts.body, fontSize: 13, lineHeight: 20, color: colors.onSurfaceVariant,
  },
  previewCard: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    bottom: spacing.md,
    backgroundColor: colors.surfaceContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.md,

  },
  cardHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  statePill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  statePillText: {
    fontFamily: fonts.mono,
    fontSize: 9,
    letterSpacing: 1.4,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  etaBlock: {
    gap: 2,
  },
  etaRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
  },
  etaTime: {
    fontFamily: fonts.displayBold,
    fontSize: 28,
    lineHeight: 32,
    color: colors.onSurface,
    fontVariant: ['tabular-nums'],
  },
  etaMeta: {
    fontFamily: fonts.mono,
    fontSize: 12,
    color: colors.onSurfaceVariant,
  },
  cancelLink: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: spacing.xs,
  },
  cancelLinkText: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.onSurfaceVariant,
  },
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  previewError: {
    flex: 1,
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.error,
  },
  previewBtn: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: spacing.sm,
  },
  previewBtnText: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
    color: colors.primary,
  },

  // Bridge / record panels
  panelFlex: {
    flex: 1,
  },
  panelScroll: {
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl,
  },
  panelCard: {
    backgroundColor: colors.surfaceContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.sm,
  },
  panelTitle: {
    fontFamily: fonts.displayBold,
    fontSize: 24,
    lineHeight: 30,
    color: colors.onSurface,
  },
  panelBody: {
    fontFamily: fonts.body,
    fontSize: 13,
    lineHeight: 20,
    color: colors.onSurfaceVariant,
  },
  bridgeDiagnostic: {
    fontFamily: fonts.mono,
    fontSize: 11,
    lineHeight: 17,
    color: colors.primary,
  },
  recordTime: {
    fontFamily: fonts.displayBold,
    fontSize: 48,
    lineHeight: 52,
    color: colors.primary,
    fontVariant: ['tabular-nums'],
  },

  stageChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  stageChip: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 96,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  stageChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  stageChipText: {
    fontFamily: fonts.mono,
    fontSize: 9,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  stageChipTextActive: {
    color: colors.onPrimary,
  },

  errBox: {
    backgroundColor: colors.statusError,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.error,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  errText: {
    fontFamily: fonts.body,
    fontSize: 12,
    lineHeight: 18,
    color: colors.error,
  },

  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surfaceContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  checkIconBox: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  checkIconBoxDone: {
    backgroundColor: colors.statusConnected,
    borderColor: colors.secondary,
  },
  checkTextCol: {
    flex: 1,
    gap: 2,
  },
  checkLabel: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
    color: colors.onSurface,
  },
  checkState: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },

  changeModeLink: {
    alignItems: 'center',
    paddingVertical: spacing.sm,
  },
  changeModeText: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.onSurfaceMuted,
    textDecorationLine: 'underline',
  },
});
