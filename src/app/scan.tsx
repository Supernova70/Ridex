import { MaterialCommunityIcons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import type { ListRenderItemInfo } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Animated, {
  cancelAnimation, Easing, useAnimatedStyle, useReducedMotion,
  useSharedValue, withRepeat, withTiming,
} from 'react-native-reanimated';

import type { BleDevice } from '@/ble/types';
import DiscoveryBike from '@/components/DiscoveryBike';
import PrimaryButton from '@/components/PrimaryButton';
import { useConnection } from '@/state/connection';
import { colors, fonts } from '@/theme';

// One UI-thread animation; no timer-driven screen renders or animated SVG paths.
function DiscoveryArtwork({ scanning }: { scanning: boolean }) {
  const progress = useSharedValue(0);
  const reducedMotion = useReducedMotion();
  useEffect(() => {
    progress.set(0);
    if (scanning && !reducedMotion) {
      progress.set(withRepeat(withTiming(1, { duration: 2600, easing: Easing.out(Easing.quad) }), -1));
    }
    return () => cancelAnimation(progress);
  }, [scanning, reducedMotion, progress]);
  const pulse = useAnimatedStyle(() => ({
    opacity: 0.35 * (1 - progress.value),
    transform: [{ scale: 0.85 + progress.value * 0.3 }],
  }));
  return (
    <View style={styles.artwork} accessible={false} importantForAccessibility="no-hide-descendants">
      <View style={styles.orbitOuter} />
      <View style={styles.orbitInner} />
      {scanning ? <Animated.View style={[styles.signalWave, pulse]} /> : null}
      <View style={styles.bike}>
        <DiscoveryBike />
      </View>
    </View>
  );
}

const DeviceRow = memo(function DeviceRow({ device, busy, selected, onConnect }: {
  device: BleDevice; busy: boolean; selected: boolean; onConnect: (id: string) => void;
}) {
  const strength = device.rssi >= -60 ? 'Strong signal' : device.rssi >= -75 ? 'Good signal' : 'Weak signal';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Connect to ${device.name}. ${strength}`}
      accessibilityState={{ disabled: busy, busy: selected }}
      disabled={busy}
      onPress={() => onConnect(device.id)}
      style={({ pressed }) => [styles.deviceRow, pressed && styles.pressed]}
    >
      <MaterialCommunityIcons name={device.isHero ? 'motorbike' : 'bluetooth'} size={28}
        color={device.isHero ? colors.accentFg : colors.onSurfaceVariant} />
      <View style={styles.deviceText}>
        <Text style={styles.deviceKind}>{device.isHero ? 'HERO INSTRUMENT CLUSTER' : 'NEARBY DEVICE'}</Text>
        <Text style={styles.deviceName}>{device.name}</Text>
        <Text style={styles.deviceMeta}>{selected ? 'Connecting…' : `${strength} · ${device.id}`}</Text>
      </View>
      {selected ? <ActivityIndicator color={colors.primary} /> : (
        <MaterialCommunityIcons name="arrow-right" color={colors.onSurfaceVariant} size={20} />
      )}
    </Pressable>
  );
});

const deviceKey = (device: BleDevice) => device.id;

export default function ScanScreen() {
  const status = useConnection((s) => s.status);
  const devices = useConnection((s) => s.devices);
  const scanError = useConnection((s) => s.scanError);
  const isVirtual = useConnection((s) => s.isVirtual);
  const startScan = useConnection((s) => s.startScan);
  const stopScan = useConnection((s) => s.stopScan);
  const connect = useConnection((s) => s.connect);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const mounted = useRef(false);
  const connecting = useRef(false);
  const isScanning = status === 'scanning';
  const linked = status === 'connected';
  const busy = selectedId !== null || status === 'connecting';

  useEffect(() => {
    mounted.current = true;
    startScan();
    return () => { mounted.current = false; stopScan(); };
  }, [startScan, stopScan]);

  const handleClose = useCallback(() => {
    stopScan();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [stopScan]);

  const handleConnect = useCallback(async (deviceId: string) => {
    if (connecting.current) return;
    connecting.current = true;
    setSelectedId(deviceId);
    // The store logs failures and exposes them as scanError; its promise doesn't throw.
    await connect(deviceId);
    connecting.current = false;
    if (!mounted.current) return;
    setSelectedId(null);
    const connection = useConnection.getState();
    if (connection.status === 'connected' && connection.deviceId === deviceId) handleClose();
  }, [connect, handleClose]);

  const renderDevice = useCallback(({ item }: ListRenderItemInfo<BleDevice>) => (
    <DeviceRow device={item} busy={busy} selected={item.id === selectedId} onConnect={handleConnect} />
  ), [busy, selectedId, handleConnect]);

  const statusText = isVirtual ? 'Virtual bike mode' : linked ? 'Bike connected' : busy ? 'Connecting to your bike…'
    : scanError ? 'Connection needs attention' : isScanning ? 'Searching nearby…'
      : devices.length ? 'Scan complete' : 'No bike found yet';

  return (
    <SafeAreaView edges={['top', 'bottom']} style={styles.screen}>
      <View style={styles.topBar}>
        <Text style={styles.brand}>RideX <Text style={styles.brandDetail}>/ CONNECT</Text></Text>
        <Pressable accessibilityLabel="Close bike scan" accessibilityRole="button"
          onPress={handleClose} style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
          <MaterialCommunityIcons name="close" size={24} color={colors.onSurface} />
        </Pressable>
      </View>
      <FlatList
        data={devices}
        keyExtractor={deviceKey}
        renderItem={renderDevice}
        extraData={selectedId}
        initialNumToRender={6}
        windowSize={5}
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <View>
            <Text style={styles.title}>{linked ? 'Your bike is linked.' : 'Find your bike.'}</Text>
            <Text style={styles.subtitle}>Your next ride starts here.</Text>
            <DiscoveryArtwork scanning={isScanning} />
            <View style={styles.statusRow} accessibilityLiveRegion="polite">
              <View style={[styles.statusDot, (isScanning || busy) && styles.statusDotActive,
                !!scanError && styles.statusDotError]} />
              <Text style={styles.status}>{statusText}</Text>
            </View>
            <Text style={styles.help}>
              {isVirtual ? 'Switch off virtual bike mode in Settings to discover your motorcycle.'
                : linked ? 'Disconnect in Settings before scanning for another bike.'
                : 'Turn on the ignition and keep your phone near the motorcycle.'}
            </Text>
            {scanError ? <Text accessibilityRole="alert" style={styles.error}>{scanError}</Text> : null}
            {!linked && <View style={styles.listHeading}>
              <Text style={styles.listTitle}>Available bikes</Text>
              <Text style={styles.count}>{devices.length.toString().padStart(2, '0')}</Text>
            </View>}
          </View>
        }
        ListEmptyComponent={linked ? null :
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{isScanning ? 'Listening for your cluster' : 'Your bike will appear here'}</Text>
            <Text style={styles.emptyBody}>Look for the name starting with ADJS1_. Select it to connect.</Text>
          </View>
        }
      />
      <View style={styles.footer}>
        <PrimaryButton
          label={linked ? 'Open Settings' : busy ? 'Connecting…' : isScanning ? 'Stop scanning' : 'Scan again'}
          variant={isScanning ? 'outline' : 'primary'}
          disabled={busy}
          onPress={linked ? () => router.replace('/(tabs)/settings') : isScanning ? stopScan : startScan}
        />
        <Text style={styles.footerNote}>Keep the bike stationary while connecting.</Text>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 24, paddingRight: 12, minHeight: 60 },
  brand: { fontFamily: fonts.displayBold, fontSize: 19, color: colors.onSurface },
  brandDetail: { fontFamily: fonts.mono, fontSize: 10, letterSpacing: 1.6, color: colors.onSurfaceVariant },
  close: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24 },
  pressed: { backgroundColor: colors.surfaceContainerHigh },
  content: { paddingHorizontal: 24, paddingTop: 24, paddingBottom: 24 },
  title: { fontFamily: fonts.displayBold, fontSize: 36, letterSpacing: -1.3, color: colors.onSurface },
  subtitle: { fontFamily: fonts.body, fontSize: 15, lineHeight: 23, color: colors.onSurfaceVariant, marginTop: 8 },
  artwork: { height: 218, alignItems: 'center', justifyContent: 'center', marginVertical: 8 },
  orbitOuter: { position: 'absolute', width: 260, height: 260, borderRadius: 130, borderWidth: 1, borderColor: colors.surfaceContainerHigh, transform: [{ rotate: '-18deg' }, { scaleY: 0.68 }, { scaleX: 1.1 }] },
  orbitInner: { position: 'absolute', width: 210, height: 210, borderRadius: 105, borderWidth: 1, borderColor: colors.outlineVariant, transform: [{ rotate: '-18deg' }, { scaleY: 0.68 }, { scaleX: 1.1 }] },
  signalWave: { position: 'absolute', width: 196, height: 196, borderRadius: 98, borderWidth: 1, borderColor: colors.primary, },
  bike: { paddingVertical: 8 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  statusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.onSurfaceMuted },
  statusDotActive: { backgroundColor: colors.primary },
  statusDotError: { backgroundColor: colors.error },
  status: { flex: 1, fontFamily: fonts.bodyBold, fontSize: 16, color: colors.onSurface },
  help: { fontFamily: fonts.body, fontSize: 14, lineHeight: 22, color: colors.onSurfaceVariant, marginTop: 10 },
  error: { fontFamily: fonts.body, fontSize: 14, lineHeight: 22, color: colors.error, marginTop: 12 },
  listHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 16, marginTop: 32, paddingBottom: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.outlineVariant },
  listTitle: { fontFamily: fonts.bodyBold, fontSize: 15, color: colors.onSurface },
  count: { fontFamily: fonts.mono, fontSize: 12, color: colors.onSurfaceVariant },
  deviceRow: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 22, minHeight: 88, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.outlineVariant },
  deviceText: { flex: 1, gap: 5 },
  deviceKind: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1.1, color: colors.accentFg },
  deviceName: { fontFamily: fonts.bodyBold, fontSize: 16, color: colors.onSurface },
  deviceMeta: { fontFamily: fonts.body, fontSize: 11, lineHeight: 17, color: colors.onSurfaceVariant },
  empty: { paddingVertical: 22, gap: 8 },
  emptyTitle: { fontFamily: fonts.body, fontSize: 15, color: colors.onSurfaceVariant },
  emptyBody: { fontFamily: fonts.body, fontSize: 13, lineHeight: 21, color: colors.onSurfaceVariant },
  footer: { paddingHorizontal: 24, paddingTop: 12, paddingBottom: 12, gap: 12 },
  footerNote: { fontFamily: fonts.body, fontSize: 11, lineHeight: 17, textAlign: 'center', color: colors.onSurfaceVariant },
});
