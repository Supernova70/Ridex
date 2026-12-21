import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Linking, Pressable, StyleSheet, Text, View, type NativeSyntheticEvent, type LayoutChangeEvent } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { type CameraRef, type ViewStateChangeEvent } from '@maplibre/maplibre-react-native';
import * as Location from 'expo-location';

import AppHeader from '@/components/AppHeader';
import GridBackground from '@/components/GridBackground';
import Icon from '@/components/Icon';
import PrimaryButton from '@/components/PrimaryButton';
import RideMap from '@/components/ride/RideMap';
import RideTopBar from '@/components/ride/RideTopBar';
import {
  BridgePanel,
  NavInstructionCard,
  PinDropHint,
  RecordOnlyPanel,
  RoutePreview,
} from '@/components/ride/NavSheet';
import { extractLngLat } from '@/lib/geojson';
import { log } from '@/lib/log';
import { reverseGeocode, roadAtPin } from '@/services/geocoding';
import { usePlanner } from '@/state/planner';
import {
  getNotificationPermissionStatus,
  isNativeBridgeAvailable,
} from '@/services/nav-bridge/listener';
import { validPoint } from '@/services/place-ranking';
import { startRecordOnly, stopRecordOnly } from '@/services/record-only';
import { useGoogleBridgeSetup } from '@/state/google-bridge-setup';
import { useNavigation } from '@/state/navigation';
import { useNavSource } from '@/state/nav-source';
import { useRide } from '@/state/ride';
import { useTelemetry } from '@/state/telemetry';
import { colors, fonts, radius, spacing } from '@/theme';

type PermState = 'checking' | 'denied' | 'granted';

function PinActions({ pin }: { pin: { lat: number; lon: number; name: string } }) {
  const [road, setRoad] = useState<Awaited<ReturnType<typeof roadAtPin>>>();
  const [status, setStatus] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function check() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus('Checking nearby road…');
    const result = await roadAtPin(pin, controller.signal);
    if (controller.signal.aborted) return;
    request.current = null;
    setRoad(result);
    setStatus(result ? `Ola road · ${result.metres} m away · ${result.speed ? result.speed + ' km/h reported' : 'limit unknown'}. Follow posted signs.`
      : 'Nearby road data unavailable.');
  }
  return <>
    {!!status && <Text accessibilityLiveRegion="polite" style={styles.tapCoords}>{status}</Text>}
    <View style={styles.pinTools}>
      <Pressable accessibilityRole="button" style={styles.pinTool} onPress={() => {
        const error = usePlanner.getState().add({ lat: pin.lat, lon: pin.lon, name: pin.name, displayName: pin.name });
        if (error) return Alert.alert('Plan stops', error);
        useNavigation.getState().reset();
        router.push('/planner');
      }}><Text style={styles.modeControlText}>Add to plan</Text></Pressable>
      {road ? road.metres > 0 && <Pressable accessibilityRole="button" style={styles.pinTool}
        onPress={() => useNavigation.getState().setDestination({ ...road.road, pendingPin: true, name: 'Road near ' + pin.name })}>
        <Text style={styles.modeControlText}>Move pin to road</Text>
      </Pressable> : <Pressable accessibilityRole="button" style={styles.pinTool} onPress={check}>
        <Text style={styles.modeControlText}>Check road &amp; limit</Text>
      </Pressable>}
    </View>
  </>;
}

export default function RideScreen() {
  const insets = useSafeAreaInsets();
  const [topOverlayHeight, setTopOverlayHeight] = useState(0);
  const [bottomOverlayHeight, setBottomOverlayHeight] = useState(0);
  const [mapHeight, setMapHeight] = useState(0);
  const measureTop = useCallback((event: LayoutChangeEvent) => setTopOverlayHeight(event.nativeEvent.layout.height), []);
  const measureBottom = useCallback((event: LayoutChangeEvent) => setBottomOverlayHeight(event.nativeEvent.layout.height), []);
  const measureMap = useCallback((event: LayoutChangeEvent) => setMapHeight(event.nativeEvent.layout.height), []);
  const cameraRef = useRef<CameraRef>(null);
  const isFocused = useIsFocused();
  const [permState, setPermState] = useState<PermState>('checking');
  const [isCentered, setIsCentered] = useState(true);
  const [pinDropMode, setPinDropMode] = useState(false);
  // GPS speed comes from telemetry store (updated by ride-recorder.ts)
  const gpsSpeed = useTelemetry((s) => Math.round(s.currentSpeedKmh));

  const navStatus = useNavigation((s) => s.status);
  const destination = useNavigation((s) => s.destination);
  const setDestination = useNavigation((s) => s.setDestination);
  const tapPoint = destination?.pendingPin ? destination : null;
  const reset = useNavigation((s) => s.reset);
  const isPinDropSentinel = destination?.name === '__PIN_DROP__';
  const cameraPadding = useMemo(() => {
    const top = topOverlayHeight + 16;
    const bottom = destination && !isPinDropSentinel ? bottomOverlayHeight + 32 : 32;
    const scale = mapHeight > 0 ? Math.min(1, Math.max(0, mapHeight - 160) / (top + bottom)) : 1;
    return { top: Math.round(top * scale), bottom: Math.round(bottom * scale), left: 32, right: 32 };
  }, [topOverlayHeight, bottomOverlayHeight, mapHeight, destination, isPinDropSentinel]);

  // nav-source must be read here — hooks cannot be called after a conditional return
  const navMode = useNavSource((s) => s.mode);
  // Bridge ride start control — read unconditionally (Rules of Hooks)
  const startGoogleMapsRide = useNavSource((s) => s.startGoogleMapsRide);
  const setNotificationGranted = useGoogleBridgeSetup((s) => s.setNotificationGranted);
  const [bridgeStartError, setBridgeStartError] = useState<
    'bridge-unavailable' | 'bike-not-connected' | 'start-failed' | null
  >(null);

  // Record-only state — drives the RECORDING pill on every mode variant
  const isRecording = useRide((s) => s.isRecording);
  const [recordStarting, setRecordStarting] = useState(false);

  const requestLocationAccess = useCallback(async () => {
    try {
      const { status, canAskAgain } = await Location.requestForegroundPermissionsAsync();
      setPermState(status === 'granted' ? 'granted' : 'denied');
      if (status !== 'granted' && !canAskAgain) await Linking.openSettings();
    } catch (error) {
      log.error('RideScreen', 'Location permission request failed', error);
      setPermState('denied');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const { status } = await Location.getForegroundPermissionsAsync();
        if (!cancelled) setPermState(status === 'granted' ? 'granted' : 'denied');
      } catch (error) {
        log.error('RideScreen', 'Location permission check failed', error);
        if (!cancelled) setPermState('denied');
      }
    };
    void check();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    return () => { cancelled = true; subscription.remove(); };
  }, []);

  // Detect __PIN_DROP__ sentinel from search screen
  useEffect(() => {
    if (!isPinDropSentinel) return;
    queueMicrotask(() => {
      if (useNavigation.getState().destination !== destination) return;
      setPinDropMode(true);
      reset();
    });
  }, [isPinDropSentinel, destination, reset]);

  const recenter = useCallback(() => {
    setIsCentered(true);
    if (destination && !isPinDropSentinel && navStatus !== 'active') {
      cameraRef.current?.jumpTo({
        center: [destination.lon, destination.lat], zoom: 16, padding: cameraPadding,
      });
    }
  }, [destination, isPinDropSentinel, navStatus, cameraPadding]);

  const openSearch = useCallback(() => router.push('/search'), []);

  // Long-press on map — normalizes all coordinate shapes from different MapLibre versions
  const handleMapLongPress = useCallback(
    async (event: any) => {
      const coords = extractLngLat(event);
      if (!coords || !validPoint(coords)) return;
      const { lon, lat } = coords;
      if (useNavigation.getState().status === 'active') return;

      // Wait for confirmation before starting GPS or requesting a route.
      const pin = { name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, lat, lon, pendingPin: true };
      setPinDropMode(false);
      setDestination(pin);
      const address = await reverseGeocode(lat, lon).catch(() => '');
      if (address && address !== '__PIN_DROP__' && useNavigation.getState().destination === pin) {
        setDestination({ ...pin, name: address });
      }
    },
    [setDestination],
  );

  const handleConfirmTap = useCallback(() => {
    const pin = useNavigation.getState().destination;
    if (pin?.pendingPin) setDestination({ name: pin.name, lat: pin.lat, lon: pin.lon });
  }, [setDestination]);

  const handleRegionWillChange = useCallback((event: NativeSyntheticEvent<ViewStateChangeEvent>) => {
    if (event.nativeEvent.userInteraction) setIsCentered(false);
  }, []);

  // Re-check notification permission whenever user returns from Android Settings
  useEffect(() => {
    const check = () => {
      const granted = isNativeBridgeAvailable() && getNotificationPermissionStatus();
      setNotificationGranted(granted);
    };
    check(); // initial sync on mount
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => appStateSub.remove();
  }, [setNotificationGranted]);

  // Start the notification bridge + BLE loop after pre-flight checks
  const handleStartBridgeRide = useCallback(async () => {
    setBridgeStartError(null);
    const result = await startGoogleMapsRide();
    if (!result.ok) {
      if (result.reason === 'notification-not-granted') {
        // Route to setup — notification-access will forward to battery-optimization
        router.push('/notification-access?next=battery');
      } else if (result.reason === 'battery-setup-required') {
        router.push('/battery-optimization');
      } else if (result.reason === 'bridge-unavailable') {
        // bridge-unavailable: Expo Go / dev client not built yet
        setBridgeStartError('bridge-unavailable');
      } else {
        setBridgeStartError(result.reason);
      }
    }
  }, [startGoogleMapsRide]);

  // Record-only: GPS trace + stats, no cluster arrows
  const handleStartRecordOnly = useCallback(async () => {
    if (permState !== 'granted') {
      log.warn('RideScreen', 'Cannot start recording — location not granted');
      return;
    }
    if (useRide.getState().isRecording) {
      log.warn('RideScreen', 'Record start ignored — already recording');
      return;
    }
    setRecordStarting(true);
    try {
      await startRecordOnly();
    } catch (e) {
      log.error('RideScreen', 'Failed to start record-only ride', e);
      Alert.alert('Recording could not start', e instanceof Error ? e.message : 'Check location access and try again.');
    } finally {
      setRecordStarting(false);
    }
  }, [permState]);

  const handleStopRecordOnly = useCallback(async () => {
    try {
      await stopRecordOnly();
    } catch (e) {
      log.error('RideScreen', 'Failed to stop record-only ride', e);
      Alert.alert('Ride could not be saved', 'Your trace is still retained. Tap Stop recording to retry.');
    }
  }, []);

  // ─ Gate screens ─
  if (permState === 'checking') {
    return (
      <View style={styles.gateScreen}>
        <MaterialCommunityIcons color={colors.primary} name="crosshairs-gps" size={56} />
        <Text style={styles.gateTitle}>Checking Location</Text>
        <Text style={styles.gateSub}>Waiting for permission…</Text>
      </View>
    );
  }

  if (permState === 'denied') {
    return (
      <View style={styles.gateScreen}>
        <MaterialCommunityIcons color={colors.error} name="map-marker-off" size={56} />
        <Text style={styles.gateTitle}>Location Required</Text>
        <Text style={styles.gateSub}>
          RideX needs your location to show the map and track your rides.
        </Text>
        <PrimaryButton
          label="Grant Permission"
          onPress={requestLocationAccess}
          icon="solar:gps-linear"
        />
      </View>
    );
  }

  const isNavActive = navStatus === 'active';
  const showSearchBar =
    navStatus === 'idle' || navStatus === 'loading' || navStatus === 'preview' || navStatus === 'error';

  // ── Google Maps bridge mode ─────────────────────────────────────────────────
  if (navMode === 'google-maps') {
    return (
      <SafeAreaView edges={['top']} style={styles.modeScreen}>
        <GridBackground />
        <AppHeader />
        <View style={styles.eyebrowRow}>
          <Text style={styles.eyebrow}>02 / Google Maps bridge</Text>
          <View style={styles.modePill}>
            <Icon color={colors.onSurfaceMuted} name="solar:link-round-bold" size={14} />
            <Text style={styles.modePillText}>Bridge</Text>
          </View>
        </View>
        <BridgePanel onStart={handleStartBridgeRide} bridgeStartError={bridgeStartError} />
      </SafeAreaView>
    );
  }

  // ── Record-only mode ────────────────────────────────────────────────────────
  if (navMode === 'none') {
    return (
      <SafeAreaView edges={['top']} style={styles.modeScreen}>
        <GridBackground />
        <AppHeader />
        <View style={styles.eyebrowRow}>
          <Text style={styles.eyebrow}>02 / Record only</Text>
          {isRecording && (
            <View style={styles.recPill}>
              <View style={styles.recPillDot} />
              <Text style={styles.recPillText}>Recording</Text>
            </View>
          )}
        </View>
        <RecordOnlyPanel
          onStart={handleStartRecordOnly}
          onStop={handleStopRecordOnly}
          starting={recordStarting}
        />
        <Pressable
          onPress={() => router.push('/(tabs)/settings')}
          style={({ pressed }) => [styles.changeModeLink, pressed && { opacity: 0.5 }]}
        >
          <Text style={styles.changeModeText}>Change mode in Settings</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  // ── In-app (OLA) map mode ───────────────────────────────────────────────────
  return (
    <View style={styles.screen} onLayout={measureMap}>
      <RideMap
        cameraRef={cameraRef}
        cameraPadding={cameraPadding}
        isNavActive={isNavActive}
        isCentered={isCentered}
        navIdle={navStatus === 'idle' && !destination}
        focused={isFocused}
        onLongPress={handleMapLongPress}
        onRegionWillChange={handleRegionWillChange}
      />

      {/* ── Overlay (absolute, box-none) ── */}
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        {/* Top block: eyebrow + mode indicator + search + map controls */}
        <View onLayout={measureTop} style={[styles.topBlock, { paddingTop: insets.top + spacing.sm }]} pointerEvents="box-none">
          <View style={styles.eyebrowRow}>
            <Text style={[styles.eyebrow, styles.eyebrowMap]}>
              {isNavActive ? '02 / Active navigation' : '02 / Navigate'}
            </Text>
            {isRecording && (
              <View style={styles.recPill}>
                <View style={styles.recPillDot} />
                <Text style={styles.recPillText}>Recording</Text>
              </View>
            )}
          </View>

          {!isNavActive && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Navigation mode: In-app. Open settings to change mode"
              onPress={() => router.push('/(tabs)/settings')}
              style={styles.modeControl}
            >
              <Icon name="solar:route-linear" color={colors.primary} size={18} />
              <Text style={styles.modeControlText}>In-app navigation</Text>
              <Icon name="ph:caret-right" color={colors.onSurfaceVariant} size={14} />
            </Pressable>
          )}

          {/* Search bar */}
          {showSearchBar && <RideTopBar onOpenSearch={openSearch} />}

          {/* Speed pill + recenter */}
          <View style={styles.mapControlsRow} pointerEvents="box-none">
            <View style={styles.speedPill} pointerEvents="none">
              <Text style={styles.speedLabel}>Speed</Text>
              <Text style={styles.speedValue}>{gpsSpeed}</Text>
              <Text style={styles.speedUnit}>km/h</Text>
            </View>
            {showSearchBar && navMode === 'ola' && !tapPoint && (
              <Pressable accessibilityRole="button" onPress={() => router.push('/planner')}
                style={[styles.modeControl, { marginHorizontal: 0, paddingHorizontal: 8, flexShrink: 1 }]}>
                <Text style={styles.modeControlText}>Plan stops</Text>
              </Pressable>
            )}
            <Pressable
              accessibilityLabel="Recenter map"
              accessibilityRole="button"
              onPress={recenter}
              pointerEvents="auto"
              style={({ pressed }) => [
                styles.recenterBtn,
                pressed && styles.recenterBtnPressed,
                isCentered && styles.recenterBtnActive,
              ]}
            >
              <Icon color={colors.primary} name="solar:gps-linear" size={20} />
            </Pressable>
          </View>

          {/* Pin drop hint */}
          <View style={styles.hintArea} pointerEvents="none">
            <PinDropHint visible={pinDropMode && !destination} />
          </View>
        </View>

        {/* Tap confirmation card (for long-press drops) */}
        {tapPoint && navStatus === 'idle' && (
          <View pointerEvents="auto" onLayout={measureBottom} style={styles.tapCard}>
            <View style={styles.tapHeader}>
              <View style={styles.tapIconBox}>
                <MaterialCommunityIcons color={colors.primary} name="map-marker-plus" size={18} />
              </View>
              <View style={styles.tapTextCol}>
                <Text style={styles.tapTitle}>Set destination here?</Text>
                <Text style={styles.tapCoords}>
                  {tapPoint.name}
                </Text>
              </View>
            </View>
            <View style={styles.tapActions}>
              {navMode === 'ola' && <PinActions key={tapPoint.lat + ',' + tapPoint.lon} pin={tapPoint} />}
              <PrimaryButton
                label="Get Route"
                onPress={handleConfirmTap}
                icon="solar:route-bold"
              />
              <Pressable
                onPress={reset}
                style={styles.tapCancel}
              >
                <Text style={styles.tapCancelText}>Cancel</Text>
              </Pressable>
            </View>
          </View>
        )}

        {/* Active navigation instruction */}
        <NavInstructionCard onLayout={measureBottom} />
      </View>

      {/* Route preview sheet */}
      <RoutePreview onLayout={measureBottom} />
    </View>
  );
}

const styles = StyleSheet.create({
  pinTools: { flexDirection: 'row', justifyContent: 'space-around', flexWrap: 'wrap' },
  pinTool: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 6 },
  modeControl: {
    alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center',
    minHeight: 48, gap: spacing.sm, marginHorizontal: spacing.md,
    paddingHorizontal: spacing.md, borderRadius: radius.pill,
    backgroundColor: colors.surfaceContainer,
  },
  modeControlText: { fontFamily: fonts.body, fontSize: 13, color: colors.onSurface },
  screen: { flex: 1, backgroundColor: colors.background },
  modeScreen: { flex: 1, backgroundColor: colors.background },

  // Eyebrow + pill row (all mode variants)
  eyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    gap: spacing.sm,
  },
  eyebrow: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.8,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  // Legible over the live map
  eyebrowMap: {
    textShadowColor: 'rgba(0,0,0,0.85)',
    textShadowRadius: 4,
    textShadowOffset: { width: 0, height: 1 },
  },
  recPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 28,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceContainer,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
  },
  recPillDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.secondary,
  },
  recPillText: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: colors.onSurface,
  },
  modePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 28,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceContainerHigh,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
  },
  modePillText: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: colors.onSurfaceMuted,
  },

  // Static mode segmented control (map mode)
  segTrack: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    padding: spacing.xs,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceContainer,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
  },
  segment: {
    flex: 1,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
  },
  segmentActive: {
    backgroundColor: colors.primary,
  },
  segmentLabel: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.onSurfaceVariant,
  },
  segmentLabelActive: {
    fontFamily: fonts.bodyBold,
    color: colors.onPrimary,
  },

  topBlock: {
    paddingTop: spacing.sm,
    gap: spacing.xs,
    pointerEvents: 'box-none',
  },

  // Speed pill + recenter row
  mapControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    marginTop: spacing.sm,
  },
  speedPill: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
    backgroundColor: colors.surfaceContainer,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  speedLabel: {
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    color: colors.onSurfaceVariant,
  },
  speedValue: {
    fontFamily: fonts.displayBold,
    fontSize: 20,
    color: colors.onSurface,
    fontVariant: ['tabular-nums'],
  },
  speedUnit: {
    fontFamily: fonts.mono,
    fontSize: 10,
    color: colors.onSurfaceVariant,
  },
  recenterBtn: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceContainer,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recenterBtnPressed: { backgroundColor: colors.surfaceContainerHigh },
  recenterBtnActive: { borderColor: colors.primaryMuted },

  // Pin drop hint
  hintArea: {
    marginTop: spacing.sm,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
  },

  // Tap drop card
  tapCard: {
    position: 'absolute', bottom: spacing.md, left: 0, right: 0,
    marginHorizontal: spacing.md,
    backgroundColor: colors.surfaceContainer,
    borderWidth: 1,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 8,
    elevation: 6,
  },
  tapHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  tapIconBox: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tapTextCol: {
    flex: 1,
  },
  tapTitle: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
    color: colors.onSurface,
  },
  tapCoords: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: colors.onSurfaceVariant,
    marginTop: 2,
  },
  tapActions: { gap: spacing.xs },
  tapCancel: { alignItems: 'center', paddingVertical: spacing.xs },
  tapCancelText: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.onSurfaceVariant,
  },

  // Change-mode link (bridge + record screens)
  changeModeLink: {
    alignItems: 'center',
    paddingVertical: spacing.md,
  },
  changeModeText: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.onSurfaceMuted,
    textDecorationLine: 'underline',
  },

  // Gate screens
  gateScreen: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.lg,
  },
  gateTitle: {
    fontFamily: fonts.displayBold,
    fontSize: 22,
    color: colors.onSurface,
    textAlign: 'center',
  },
  gateSub: {
    fontFamily: fonts.body,
    fontSize: 14,
    color: colors.onSurfaceVariant,
    textAlign: 'center',
    lineHeight: 22,
    maxWidth: 280,
  },
});
