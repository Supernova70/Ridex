import { Buffer } from 'buffer';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { Alert, AppState, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { getConnectedDevice } from '@/ble/client';
import { linkDiagnostics } from '@/ble/diagnostics';
import { BLE_INDICATE_CHAR_UUID, BLE_NOTIFY_CHAR_UUID, BLE_SERVICE_UUID } from '@/ble/types';
import { useConnection } from '@/state/connection';
import { colors, fonts, spacing } from '@/theme';

const age = (ms: number | null) => ms === null ? '—' : `${(ms / 1000).toFixed(1)}s ago`;
const isActive = () => AppState.currentState === 'active';
const subscribeAppState = (update: () => void) => {
  const listener = AppState.addEventListener('change', update);
  return () => listener.remove();
};
const inactive = () => false;
const noSubscription = () => () => {};

export default function LinkInspector() {
  const [open, setOpen] = useState(false);
  const visible = useSyncExternalStore(open ? subscribeAppState : noSubscription, open ? isActive : inactive, inactive);
  const [listen, setListen] = useState(false);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [snapshot, setSnapshot] = useState(() => linkDiagnostics.snapshot());
  const deviceId = useConnection(s => s.status === 'connected' && !s.isVirtual ? s.deviceId : null);
  const generation = useConnection(s => s.linkGeneration);
  const virtual = useConnection(s => s.isVirtual);
  const status = useConnection(s => s.status);

  // The history collector is event-driven. Poll only this expanded panel while focused.
  useFocusEffect(useCallback(() => {
    if (!visible) return;
    const update = () => setSnapshot(linkDiagnostics.snapshot());
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [visible]));

  useFocusEffect(useCallback(() => {
    if (!deviceId || !visible || !listen) return;
    const device = getConnectedDevice();
    if (!device || device.id !== deviceId || useConnection.getState().linkGeneration !== generation) return;
    let active = true;
    const current = () => active && isActive() && getConnectedDevice() === device &&
      useConnection.getState().linkGeneration === generation;
    setUnavailable([]);
    linkDiagnostics.monitor(true);
    const subscriptions = (['indication', 'notification'] as const).map(kind => {
      const uuid = kind === 'indication' ? BLE_INDICATE_CHAR_UUID : BLE_NOTIFY_CHAR_UUID;
      function failed() {
        if (!current()) return;
        if (kind === 'indication') linkDiagnostics.monitor(false);
        setUnavailable(prev => prev.includes(kind) ? prev : [...prev, kind]);
      }
      try {
        return device.monitorCharacteristicForService(BLE_SERVICE_UUID, uuid, (error, characteristic) => {
          if (!current()) return;
          if (error) return failed();
          if (characteristic?.value) {
            linkDiagnostics.received(kind, Buffer.from(characteristic.value, 'base64').toString('hex'));
          }
        }, undefined, kind);
      } catch { failed(); return null; }
    });
    return () => {
      active = false;
      linkDiagnostics.monitor(false);
      for (const subscription of subscriptions) {
        try { subscription?.remove(); } catch { /* A disconnected device may already be gone. */ }
      }
    };
  }, [visible, listen, deviceId, generation]));

  const share = async () => {
    try { await Share.share({ title: 'RideX link events', message: linkDiagnostics.export() }); }
    catch { Alert.alert('Could not share the link report'); }
  };
  return (
    <View style={styles.box}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.row}
        onPress={() => { setOpen(!open); setListen(false); }}>
        <Text style={styles.title}>BLE packet inspector</Text>
        <Text style={styles.action}>{open ? 'Hide' : 'Show'}</Text>
      </Pressable>
      {open && <>
        <Text style={styles.text}>{virtual ? 'Virtual · no radio writes' : `${status} · ${snapshot.status}`}</Text>
        <Text style={styles.text}>Last write: {age(snapshot.txAge)} · Indication: {age(snapshot.rxAge)}</Text>
        {!!deviceId && <Pressable accessibilityRole="switch" accessibilityState={{ checked: listen }}
          style={styles.row} onPress={() => setListen(!listen)}>
          <Text style={styles.action}>{listen ? 'Stop listening' : 'Listen for cluster feedback'}</Text>
        </Pressable>}
        {listen && deviceId && unavailable.length > 0 && <Text style={styles.text}>Unavailable: {unavailable.join(', ')}</Text>}
        <Text style={styles.text}>Listening runs while this panel is visible. A write or indication does not confirm what appeared on the dash.</Text>
        {snapshot.rows.slice(0, 6).map((row, i) => (
          <Text selectable key={`${row.at}-${i}`} style={styles.packet}>
            {row.event} · {row.detail}{row.payload ? `\n${row.payload}` : ''}
          </Text>
        ))}
        {snapshot.rows.length > 0 && <View style={styles.row}>
          <Pressable accessibilityRole="button" onPress={share} style={styles.button}>
            <Text style={styles.action}>Share summary ({snapshot.rows.length})</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.button} onPress={() => {
            linkDiagnostics.clear(); setSnapshot(linkDiagnostics.snapshot());
          }}><Text style={styles.action}>Clear history</Text></Pressable>
        </View>}
      </>}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { paddingHorizontal: spacing.md, gap: spacing.xs },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', minHeight: 48 },
  button: { minHeight: 44, justifyContent: 'center' },
  title: { fontFamily: fonts.body, color: colors.onSurface, fontSize: 15 },
  action: { fontFamily: fonts.monoBold, color: colors.primary, fontSize: 12 },
  text: { fontFamily: fonts.body, color: colors.onSurfaceVariant, fontSize: 13 },
  packet: { fontFamily: fonts.mono, color: colors.onSurface, fontSize: 12, paddingVertical: spacing.xs },
});
