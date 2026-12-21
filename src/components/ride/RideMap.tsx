import { router } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, Text, Pressable, type NativeSyntheticEvent } from 'react-native';
import {
  Map,
  Camera,
  UserLocation,
  TransformRequestManager,
  LogManager,
  type MapRef,
  type CameraRef,
  type ViewStateChangeEvent,
} from '@maplibre/maplibre-react-native';

import { colors, fonts, radius } from '@/theme';
import { log } from '@/lib/log';
import { mapSources } from '@/services/map-style';
import { useSettingsStore } from '@/state/settings';

import RouteLayer from '@/components/ride/RouteLayer';

const NO_MAP_INSET = { top: 0, right: 0, bottom: 0, left: 0 } as const;

function RideMap({
  cameraRef,
  cameraPadding,
  isNavActive,
  isCentered,
  navIdle,
  focused,
  onLongPress,
  onRegionWillChange,
}: {
  cameraRef: React.RefObject<CameraRef | null>;
  cameraPadding: { top: number; bottom: number; left: number; right: number };
  isNavActive: boolean;
  isCentered: boolean;
  navIdle: boolean;
  /** False when the Navigate tab is not the visible tab. */
  focused: boolean;
  onLongPress: (event: any) => void;
  onRegionWillChange: (event: NativeSyntheticEvent<ViewStateChangeEvent>) => void;
}) {
  const mapRef = useRef<MapRef>(null);
  const hydrated = useSettingsStore(s => s.hydrated);
  const olaKey = useSettingsStore(s => s.olaApiKey);
  const backup = useSettingsStore(s => s.protomapsBackup);
  const protoKey = useSettingsStore(s => s.protomapsBackup ? s.protomapsApiKey : '');
  const style = useSettingsStore(s => s.mapStyle);
  const sources = useMemo(() => mapSources(style, olaKey, backup, protoKey), [style, olaKey, backup, protoKey]);
  const [session, setSession] = useState({ sources, index: 0, attempt: 0, ready: false });
  const source = session.sources === sources ? sources[session.index] : undefined;
  const [authorized, setAuthorized] = useState(-1);
  const [started, setStarted] = useState(-1);
  const mapStatus = !hydrated || session.sources !== sources ? 'loading'
    : !source ? 'error' : session.ready ? 'ready' : 'loading';
  if (session.sources !== sources) {
    setSession({ sources, index: 0, attempt: session.attempt + 1, ready: false });
  } else if (focused && started !== session.attempt) {
    setStarted(session.attempt);
  }
  // Keep credentials out of React props, cache URLs and renderer errors.
  // Register before mounting the Map so style and child requests use the same scope.
  useEffect(() => {
    if (!source || !hydrated) return;
    LogManager.onLog(({ tag, message }) => /transformrequest/i.test(tag) || /[?&](api_)?key=/i.test(message));
    const id = TransformRequestManager.addUrlSearchParam(source.auth);
    // Android dispatches registration to its UI thread.
    const frame = requestAnimationFrame(() => setAuthorized(session.attempt));
    return () => {
      cancelAnimationFrame(frame);
      TransformRequestManager.removeUrlSearchParam(id);
    };
  }, [source, hydrated, session.attempt]);
  const handleMapFailure = useCallback(() => {
    log.warn('RideMap', 'Map style could not load');
    setSession(current => current === session ? {
      sources, index: session.index + 1, attempt: session.attempt + 1, ready: false,
    } : current);
  }, [session, sources]);
  useEffect(() => {
    if (!focused || !source || mapStatus !== 'loading') return;
    const timer = setTimeout(handleMapFailure, 15000);
    return () => clearTimeout(timer);
  }, [focused, source, mapStatus, handleMapFailure]);

  // Battery: the map otherwise renders at the device's max frame rate the whole
  // time it exists. 60 only while actively navigating (smooth camera track),
  // 30 for static browsing, and a trickle while the tab is hidden.
  const preferredFramesPerSecond = !focused ? 5 : isNavActive ? 60 : 30;

  const trackUserLocation = !focused || !isCentered
    ? undefined
    : isNavActive
      ? 'course'
      : isCentered && navIdle
        ? 'default'
        : undefined;

  return (
    <View style={styles.map}>
    {source && authorized === session.attempt && started === session.attempt && <Map
      ref={mapRef}
      key={session.attempt}
      mapStyle={source.url}
      // Map-level insets survive Android's GPS-follow camera updates.
      // Camera-stop padding is overwritten by the native tracking controller.
      contentInset={isNavActive ? cameraPadding : NO_MAP_INSET}
      onDidFinishLoadingMap={() => setSession(current => current === session && !current.ready
        ? { ...current, ready: true } : current)}
      onDidFailLoadingMap={handleMapFailure}
      style={styles.map}
      preferredFramesPerSecond={preferredFramesPerSecond}
      onLongPress={onLongPress}
      onRegionWillChange={onRegionWillChange}
    >
      <Camera
        ref={cameraRef}
        // During active navigation: lock to user heading with tilt
        trackUserLocation={trackUserLocation}
        zoom={isNavActive ? 18 : 16}
        pitch={isNavActive ? 45 : 0}
      />
      {/* minDisplacement stops the native GPS from waking on every metre of
          jitter. Heading is only drawn while navigating (it needs the compass). */}
      <UserLocation
        animated={isNavActive}
        heading={isNavActive}
        minDisplacement={isNavActive ? 5 : 15}
      />
      <RouteLayer
        cameraRef={cameraRef}
        cameraPadding={cameraPadding}
        ready={focused && mapStatus === 'ready'}
      />
    </Map>}
    {source && mapStatus === 'ready' && (
      <Pressable accessibilityRole="button" accessibilityLabel={source.credit + ' · Attribution'}
        hitSlop={8} onPress={() => mapRef.current?.showAttribution()}
        style={[styles.credit, { bottom: cameraPadding.bottom }]}>
        <Text style={styles.creditText}>{source.credit} ⓘ</Text>
      </Pressable>
    )}
    {mapStatus !== 'ready' && (
      <View style={[styles.notice, { top: cameraPadding.top }]}>
        <Text style={styles.noticeTitle}>{mapStatus === 'loading' ? 'Loading street map…' : 'Map unavailable'}</Text>
        {mapStatus === 'error' && <>
          <Text style={styles.noticeText}>{sources.length ? 'Check connection and map key.' : 'Add an Ola Maps key in Settings.'}</Text>
          <View style={styles.actions}>
          {sources.length > 0 && <Pressable accessibilityRole="button" onPress={() => {
            setSession({ sources, index: 0, attempt: session.attempt + 1, ready: false });
          }} style={styles.retry}>
            <Text style={styles.retryText}>Retry map</Text>
          </Pressable>}
          <Pressable accessibilityRole="button" onPress={() => router.push('/(tabs)/settings')} style={styles.retry}>
            <Text style={styles.retryText}>Map settings</Text>
          </Pressable>
          </View>
        </>}
      </View>
    )}
    </View>
  );
}

const styles = StyleSheet.create({
  map: { flex: 1 },
  credit: { position: 'absolute', left: 10, padding: 6, backgroundColor: colors.surfaceContainer, borderRadius: radius.md },
  creditText: { color: colors.onSurface, fontFamily: fonts.body, fontSize: 11 },
  actions: { flexDirection: 'row', gap: 24 },
  notice: { position: 'absolute', left: 24, right: 24, padding: 14, borderRadius: radius.lg, backgroundColor: colors.surfaceContainer },
  noticeTitle: { fontFamily: fonts.bodyBold, fontSize: 16, color: colors.onSurface },
  noticeText: { fontFamily: fonts.body, fontSize: 13, color: colors.onSurfaceVariant, marginTop: 8 },
  retry: { minHeight: 48, justifyContent: 'center', marginTop: 8 },
  retryText: { fontFamily: fonts.bodyBold, color: colors.primary },
});

export default memo(RideMap);
