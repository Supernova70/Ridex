import { router } from 'expo-router';
import { memo, useCallback, useEffect, useState } from 'react';
import { StyleSheet, View, Text, Pressable, type NativeSyntheticEvent } from 'react-native';
import {
  Map,
  Camera,
  UserLocation,
  type CameraRef,
  type ViewStateChangeEvent,
} from '@maplibre/maplibre-react-native';

import { colors, fonts, radius } from '@/theme';
import { log } from '@/lib/log';

import RouteLayer from '@/components/ride/RouteLayer';

const NO_MAP_INSET = { top: 0, right: 0, bottom: 0, left: 0 } as const;

function RideMap({
  cameraRef,
  mapStyleUrl,
  cameraPadding,
  isNavActive,
  isCentered,
  navIdle,
  focused,
  originLat,
  originLon,
  onLongPress,
  onRegionWillChange,
}: {
  cameraRef: React.RefObject<CameraRef | null>;
  mapStyleUrl: string;
  cameraPadding: { top: number; bottom: number; left: number; right: number };
  isNavActive: boolean;
  isCentered: boolean;
  navIdle: boolean;
  /** False when the Navigate tab is not the visible tab. */
  focused: boolean;
  originLat: number | null;
  originLon: number | null;
  onLongPress: (event: any) => void;
  onRegionWillChange: (event: NativeSyntheticEvent<ViewStateChangeEvent>) => void;
}) {
  const [failedStyle, setFailedStyle] = useState<string | null>(null);
  const [mapStatus, setMapStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const fallback = 'https://tiles.openfreemap.org/styles/dark';
  const effectiveStyle = failedStyle === mapStyleUrl ? fallback : mapStyleUrl;
  const handleMapFailure = useCallback(() => {
    log.warn('RideMap', 'Map style could not load');
    if (effectiveStyle !== fallback) {
      setFailedStyle(mapStyleUrl);
      setMapStatus('loading');
    } else setMapStatus('error');
  }, [effectiveStyle, mapStyleUrl]);
  useEffect(() => {
    if (!focused || mapStatus !== 'loading') return;
    const timer = setTimeout(handleMapFailure, 15000);
    return () => clearTimeout(timer);
  }, [focused, mapStatus, handleMapFailure]);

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
    <Map
      mapStyle={effectiveStyle}
      // Map-level insets survive Android's GPS-follow camera updates.
      // Camera-stop padding is overwritten by the native tracking controller.
      contentInset={isNavActive ? cameraPadding : NO_MAP_INSET}
      onWillStartLoadingMap={() => setMapStatus('loading')}
      onDidFinishLoadingMap={() => setMapStatus('ready')}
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
        originLat={originLat}
        originLon={originLon}
      />
    </Map>
    {mapStatus !== 'ready' && (
      <View style={styles.notice}>
        <Text style={styles.noticeTitle}>{mapStatus === 'loading' ? 'Loading street map…' : 'Map unavailable'}</Text>
        {mapStatus === 'error' && <>
          <Text style={styles.noticeText}>Check your connection and map settings.</Text>
          <Pressable accessibilityRole="button" onPress={() => router.push('/(tabs)/settings')} style={styles.retry}>
            <Text style={styles.retryText}>Map settings</Text>
          </Pressable>
        </>}
      </View>
    )}
    </View>
  );
}

const styles = StyleSheet.create({
  map: { flex: 1 },
  notice: { position: 'absolute', top: '48%', left: 24, right: 24, padding: 20, borderRadius: radius.lg, backgroundColor: colors.surfaceContainer },
  noticeTitle: { fontFamily: fonts.bodyBold, fontSize: 16, color: colors.onSurface },
  noticeText: { fontFamily: fonts.body, fontSize: 13, color: colors.onSurfaceVariant, marginTop: 8 },
  retry: { minHeight: 48, justifyContent: 'center', marginTop: 8 },
  retryText: { fontFamily: fonts.bodyBold, color: colors.primary },
});

export default memo(RideMap);
