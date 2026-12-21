import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getCurrentIntervalMs, setNavLoopInterval } from '@/ble/loop';
import { baselinePayload, DIRECTION_CLEAR_PACKET, DIRECTION_TEST_GROUPS, directionTestPayload } from '@/ble/direction-diagnostics';
import DirectionLab, { recordDirectionSend } from '@/components/DirectionLab';
import LinkInspector from '@/components/LinkInspector';
import type { DirectionChar } from '@/ble/types';
import AppHeader from '@/components/AppHeader';
import Icon from '@/components/Icon';
import PrimaryButton from '@/components/PrimaryButton';
import SectionLabel from '@/components/SectionLabel';
import { log } from '@/lib/log';
import {
  getNotificationPermissionStatus,
  isNativeBridgeAvailable,
} from '@/services/nav-bridge/listener';
import { useConnection } from '@/state/connection';
import { useGoogleBridgeSetup } from '@/state/google-bridge-setup';
import { useNavSource, type NavMode } from '@/state/nav-source';
import { useNavigation } from '@/state/navigation';
import { useSettingsStore } from '@/state/settings';
import { mapStyles, type MapStyle } from '@/services/map-style';
import { useUpdater } from '@/state/updater';
import { useRide } from '@/state/ride';
import { colors, fonts, radius, spacing, typography } from '@/theme';

const TAG = 'Settings';

const NAV_SEGMENTS: { mode: NavMode; label: string }[] = [
  { mode: 'ola', label: 'In-app' },
  { mode: 'google-maps', label: 'Google Maps' },
  { mode: 'none', label: 'Record only' },
];

const NAV_DESCRIPTION: Record<NavMode, string> = {
  ola: 'In-app draws turn arrows from our own routing and streams them to the cluster over BLE.',
  'google-maps':
    'Google Maps navigates — RideX reads its notification and forwards turn arrows to the cluster.',
  none: 'Logs the ride without sending arrows to the cluster.',
};

const BLE_PRESETS = [
  { ms: 200, label: '200ms' },
  { ms: 300, label: '300ms' },
  { ms: 400, label: '400ms' },
  { ms: 500, label: '500ms' },
  { ms: 600, label: '600ms' },
  { ms: 800, label: '800ms' },
  { ms: 1000, label: '1s' },
];

const PROTOCOL_DETAILS =
  'NAV PACKET   0A [nav] 0A\n' +
  'NAV STRING   1[DIR][DIST5]1[HH][A/P][MM]M[MODE3]\n' +
  'CADENCE      800 ms nav · 3000 ms user id\n' +
  'WRITE CHAR   64AE…6423 (without response)\n' +
  'NOTIFY CHAR  B792…3F00\n' +
  'SERVICE      E837…9CA8';

const DIRECTION_TESTS: {
  label: string;
  direction: DirectionChar;
  distanceM: number;
  isUturn?: boolean;
  rawSuffix?: string;
  etaHour?: number;
}[] = [
  { label: 'STRAIGHT', direction: 'i', distanceM: 30 },
  { label: 'LEFT', direction: 'j', distanceM: 30 },
  { label: 'RIGHT', direction: 'g', distanceM: 30 },
  { label: 'U-TURN', direction: 'u', distanceM: 30, isUturn: true },
  { label: 'CLEAR', direction: 'B', distanceM: 0 },
  ...[0, 50, 199, 200, 500, 999, 1000, 1500].map(distanceM => ({ label: `DIST ${distanceM} m`, direction: 'g' as DirectionChar, distanceM, rawSuffix: '000' })),
  ...[0, 12, 20].map(etaHour => ({ label: `ETA ${etaHour}:07`, direction: 'g' as DirectionChar, distanceM: 30, rawSuffix: '000', etaHour })),
];

const PACKET_EXPERIMENTS = [
  {
    title: 'DISTANCE AND UNIT EXPERIMENTS',
    help: 'Record the number, decimal point and m/km label. M packets use the existing format. K is an unverified unit hypothesis. The number is a raw field value.',
    tests: [
      ...[999, 1000, 1500, 5000, 9999, 10000].map(value => ({
        label: `M / ${value}`, payload: `1g${String(value).padStart(5, '0')}108P37M000`,
      })),
      ...[1, 10, 15, 1000, 1500].map(value => ({
        label: `K? / ${value}`, payload: `1g${String(value).padStart(5, '0')}108P37K000`,
      })),
    ],
  },
  {
    title: 'ETA BOUNDARIES',
    help: 'Only the ETA changes. Record the displayed hour, minutes and AM/PM.',
    tests: [
      ['12:00 AM', '12A00'], ['12:07 AM', '12A07'], ['11:59 AM', '11A59'],
      ['12:00 PM', '12P00'], ['12:07 PM', '12P07'], ['11:59 PM', '11P59'],
    ].map(([label, clock]) => ({ label, payload: `1g000301${clock}M000` })),
  },
  {
    title: 'CLEAR AND PERSISTENCE',
    help: 'Send baseline once and time how long it stays. Compare B at zero and 30 m, then C. Restore baseline after each case.',
    tests: [
      { label: 'BASELINE', payload: '1g00030108P37M000' },
      { label: 'B / 0 m', payload: '1B00000108P37M000' },
      { label: 'B / 30 m', payload: '1B00030108P37M000' },
      { label: 'C / 0 m', payload: '1C00000108P37M000' },
    ],
  },
];

function Divider() {
  return <View style={styles.divider} />;
}

function SettingRow({
  label,
  sub,
  subMono,
  right,
  onPress,
  danger,
  accessibilityLabel,
}: {
  label: string;
  sub?: string;
  subMono?: boolean;
  right?: React.ReactNode;
  onPress?: () => void;
  danger?: boolean;
  accessibilityLabel?: string;
}) {
  const body = (
    <>
      <View style={styles.rowText}>
        <Text style={[styles.rowLabel, danger && styles.rowLabelDanger]}>{label}</Text>
        {sub ? <Text style={subMono ? styles.rowSubMono : styles.rowSub}>{sub}</Text> : null}
      </View>
      {right ? <View style={styles.rowRight}>{right}</View> : null}
    </>
  );

  if (!onPress) {
    return <View style={styles.row}>{body}</View>;
  }

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      {body}
    </Pressable>
  );
}

function ApiKeyRow({
  label,
  value,
  placeholder,
  help,
  onSave,
}: {
  label: string;
  value: string;
  placeholder: string;
  help: string;
  onSave: (key: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  const startEdit = () => {
    setDraft(value);
    setEditing(true);
  };

  const cancelEdit = () => {
    setDraft(value);
    setEditing(false);
  };

  const saveEdit = () => {
    onSave(draft.trim());
    setEditing(false);
  };

  const masked = value
    ? `•••• •••• ${value.slice(-4)}`
    : '';

  return (
    <>
      <View style={[styles.row, editing && styles.keyEditingRow]}>
        <View style={editing ? styles.keyEditingText : styles.rowText}>
          <Text style={styles.rowLabel}>{label}</Text>
          {editing ? (
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              onChangeText={setDraft}
              placeholder={placeholder}
              placeholderTextColor={colors.onSurfaceMuted}
              secureTextEntry
              accessibilityLabel={label}
              returnKeyType="done"
              onSubmitEditing={saveEdit}
              selectionColor={colors.primary}
              style={styles.keyInput}
              value={draft}
            />
          ) : (
            <Text style={styles.rowSubMono}>{value ? masked : 'Not set'}</Text>
          )}
        </View>
        <View style={styles.keyActions}>
          {editing ? (
            <>
              <Pressable
                accessibilityRole="button"
                hitSlop={6}
                onPress={cancelEdit}
                style={styles.keyActionBtn}
              >
                <Text style={[styles.actionText, styles.actionMuted]}>CANCEL</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                hitSlop={6}
                onPress={saveEdit}
                style={styles.keyActionBtn}
              >
                <Text style={[styles.actionText, styles.actionSuccess]}>SAVE</Text>
              </Pressable>
            </>
          ) : (
            <Pressable
              accessibilityLabel={value ? `Edit ${label}` : `Add ${label}`}
              accessibilityRole="button"
              hitSlop={6}
              onPress={startEdit}
              style={styles.keyActionBtn}
            >
              <Text style={[styles.actionText, value ? styles.actionOnSurface : styles.actionPrimary]}>
                {value ? 'EDIT' : 'ADD'}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
      {help && !editing && !value ? <Text style={styles.keyHelp}>{help}</Text> : null}
    </>
  );
}

function BridgeStatusCard() {
  const batteryPromptSeen = useGoogleBridgeSetup((s) => s.batteryPromptSeen);
  const batteryConfiguredByUser = useGoogleBridgeSetup((s) => s.batteryConfiguredByUser);

  const [notifGranted, setNotifGranted] = useState(
    () => isNativeBridgeAvailable() && getNotificationPermissionStatus(),
  );

  useFocusEffect(
    useCallback(() => {
      setNotifGranted(isNativeBridgeAvailable() && getNotificationPermissionStatus());
    }, []),
  );

  const openSetup = useCallback(() => router.push('/notification-access?next=battery'), []);

  const bridgeAvailable = isNativeBridgeAvailable();
  const isSetupComplete = notifGranted && batteryPromptSeen;
  const batteryLabel = batteryConfiguredByUser
    ? 'CONFIRMED'
    : batteryPromptSeen
      ? 'UNKNOWN'
      : 'NOT SET UP';
  const batteryColor = batteryConfiguredByUser ? colors.secondary : colors.warning;

  return (
    <View style={styles.card}>
      {!bridgeAvailable && (
        <>
          <SettingRow
            label="Native bridge"
            right={
              <Text style={[styles.actionText, styles.actionError]}>UNAVAILABLE</Text>
            }
            sub="Needs the dev-client build — not available in Expo Go"
          />
          <Divider />
        </>
      )}
      <SettingRow
        label="Notification access"
        right={
          <Text
            style={[styles.actionText, notifGranted ? styles.actionSuccess : styles.actionError]}
          >
            {notifGranted ? 'GRANTED' : 'MISSING'}
          </Text>
        }
        sub={notifGranted ? 'RideX can read Google Maps turns' : 'Required — grant in setup below'}
      />
      <Divider />
      <SettingRow
        label="Battery optimization"
        right={<Text style={[styles.actionText, { color: batteryColor }]}>{batteryLabel}</Text>}
        sub={batteryConfiguredByUser ? 'App set to Unrestricted' : 'May stop when screen is locked'}
      />
      {!isSetupComplete && (
        <View style={styles.ctaWrap}>
          <PrimaryButton
            icon="solar:settings-linear"
            label="Set up Google Maps bridge"
            onPress={openSetup}
          />
        </View>
      )}
    </View>
  );
}

function RatePicker() {
  const [selected, setSelected] = useState(() => getCurrentIntervalMs());

  const pick = useCallback((ms: number) => {
    setSelected(ms);
    setNavLoopInterval(ms);
  }, []);

  const selectedLabel = selected >= 1000 ? `${selected / 1000} S` : `${selected} MS`;

  return (
    <>
      <SettingRow
        label="BLE packet rate"
        right={<Text style={styles.valueText}>{selectedLabel}</Text>}
        sub="Nav packets written to the cluster on this interval"
      />
      <Divider />
      <View style={styles.rateChips}>
        {BLE_PRESETS.map((preset) => {
          const active = selected === preset.ms;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              key={preset.ms}
              onPress={() => pick(preset.ms)}
              style={({ pressed }) => [
                styles.rateChip,
                active && styles.rateChipActive,
                pressed && !active && styles.rateChipPressed,
              ]}
            >
              <Text style={[styles.rateChipLabel, active && styles.rateChipLabelActive]}>
                {preset.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

function UpdateCard() {
  const status = useUpdater((s) => s.status);
  const currentVersion = useUpdater((s) => s.currentVersion);
  const canInstallUnknownApps = useUpdater((s) => s.canInstallUnknownApps);
  const release = useUpdater((s) => s.release);
  const errorMessage = useUpdater((s) => s.errorMessage);
  const check = useUpdater((s) => s.check);
  const download = useUpdater((s) => s.download);
  const install = useUpdater((s) => s.install);
  const openPermissionSettings = useUpdater((s) => s.openPermissionSettings);
  const refreshInstalledInfo = useUpdater((s) => s.refreshInstalledInfo);

  useFocusEffect(useCallback(() => refreshInstalledInfo(), [refreshInstalledInfo]));
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') refreshInstalledInfo();
    });
    return () => subscription.remove();
  }, [refreshInstalledInfo]);

  const busy = status === 'checking' || status === 'downloading' || status === 'installing';
  const statusLabel =
    status === 'checking'
      ? 'CHECKING'
      : status === 'downloading'
        ? 'DOWNLOADING'
        : status === 'installing'
          ? 'INSTALLING'
          : status === 'available'
            ? `V${release?.version ?? ''} READY`
            : status === 'ready'
              ? 'VERIFIED'
              : status === 'current'
                ? 'UP TO DATE'
                : status === 'unpublished'
                  ? 'NOT PUBLISHED'
                  : status === 'error'
                    ? 'ACTION NEEDED'
                    : 'MANUAL';
  const statusColor =
    status === 'current'
      ? colors.secondary
      : status === 'available' || status === 'ready'
        ? colors.primary
        : status === 'error'
          ? colors.error
          : colors.onSurfaceVariant;

  const runCheck = useCallback(() => void check(), [check]);
  const runDownload = useCallback(() => void download(), [download]);
  const runInstall = useCallback(() => {
    Alert.alert(
      'Install verified update?',
      'Android will show its own confirmation screen. RideX will close while the new version is installed.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Install', onPress: () => void install() },
      ],
    );
  }, [install]);

  return (
    <View style={styles.card}>
      <SettingRow
        label="App updates"
        right={<Text style={[styles.actionText, { color: statusColor }]}>{statusLabel}</Text>}
        sub={`Installed version ${currentVersion} · GitHub stable channel`}
      />
      {(errorMessage || status === 'unpublished') && (
        <Text style={[styles.updateMessage, !!errorMessage && styles.updateMessageError]}>
          {errorMessage ?? 'No public GitHub release exists yet. The updater is ready for the first release.'}
        </Text>
      )}
      {release && (status === 'available' || status === 'downloading') && (
        <Text style={styles.updateMessage}>
          Version {release.version} · {(release.apk.size / (1024 * 1024)).toFixed(1)} MB
          {'\n'}Your download is checked automatically before installation.
        </Text>
      )}
      {status === 'ready' && !canInstallUnknownApps && (
        <Text style={styles.updateMessage}>
          The APK is verified. Android now needs one-time permission to install updates from RideX.
        </Text>
      )}
      <View style={styles.ctaWrap}>
        {status === 'available' ? (
          <PrimaryButton icon="solar:arrow-down-bold" label={errorMessage ? 'Retry download' : `Download update · ${(release!.apk.size / (1024 * 1024)).toFixed(1)} MB`} onPress={runDownload} />
        ) : status === 'ready' && !canInstallUnknownApps ? (
          <PrimaryButton
            icon="solar:settings-linear"
            label="Allow update installs"
            onPress={openPermissionSettings}
          />
        ) : status === 'ready' ? (
          <PrimaryButton icon="solar:check-read-bold" label="Install update" onPress={runInstall} />
        ) : (
          <PrimaryButton
            disabled={busy}
            variant={status === 'downloading' || status === 'installing' ? 'primary' : 'outline'}
            icon="solar:refresh-linear"
            label={status === 'downloading' ? 'Downloading & verifying…' : status === 'installing' ? 'Waiting for Android…' : status === 'checking' ? 'Checking for updates…' : 'Check for updates'}
            loading={busy}
            onPress={runCheck}
          />
        )}
      </View>
    </View>
  );
}

export default function SettingsScreen() {
  const connStatus = useConnection((s) => s.status);
  const reconnectAttempt = useConnection((s) => s.reconnectAttempt);
  const deviceName = useConnection((s) => s.deviceName);
  const deviceId = useConnection((s) => s.deviceId);
  const linkGeneration = useConnection((s) => s.linkGeneration);
  const isVirtual = useConnection((s) => s.isVirtual);
  const rssi = useConnection((s) => s.rssi);
  const setVirtual = useConnection((s) => s.setVirtual);
  const disconnect = useConnection((s) => s.disconnect);

  const navMode = useNavSource((s) => s.mode);
  const setMode = useNavSource((s) => s.setMode);

  const olaApiKey = useSettingsStore((s) => s.olaApiKey);
  const protomapsApiKey = useSettingsStore((s) => s.protomapsApiKey);
  const setOlaApiKey = useSettingsStore((s) => s.setOlaApiKey);
  const setProtomapsApiKey = useSettingsStore((s) => s.setProtomapsApiKey);
  const backup = useSettingsStore((s) => s.protomapsBackup);
  const setBackup = useSettingsStore((s) => s.setProtomapsBackup);
  const mapStyle = useSettingsStore((s) => s.mapStyle);
  const setMapStyle = useSettingsStore((s) => s.setMapStyle);
  const [showStyles, setShowStyles] = useState(false);

  const [showProtocol, setShowProtocol] = useState(false);
  const [packetTab, setPacketTab] = useState<'Guided' | 'Directions' | 'Other tests'>('Guided');
  const [showOtherLetters, setShowOtherLetters] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [customPacket, setCustomPacket] = useState(() => directionTestPayload('g'));
  const [customSending, setCustomSending] = useState(false);
  const customSendLock = useRef<'preview' | 'sending' | null>(null);
  const [lastTest, setLastTest] = useState<{ generation: number; result: string } | null>(null);
  const currentTest = lastTest?.generation === linkGeneration ? lastTest : null;
  const appVersion = useUpdater((s) => s.currentVersion);

  const isConnected = connStatus === 'connected';
  useLayoutEffect(() => {
    // A reconnect to the same device still starts a new test session.
    recordDirectionSend(null, false);
  }, [isConnected, linkGeneration]);

  const handleCustomPacket = async (input: string, label: string) => {
    if (customSendLock.current !== 'preview') return;
    customSendLock.current = 'sending';
    setCustomSending(true);
    try {
      const connection = useConnection.getState();
      if (connection.status !== 'connected' || connection.isVirtual !== isVirtual ||
          connection.deviceId !== deviceId || connection.linkGeneration !== linkGeneration) {
        throw new Error('Connection changed. Preview the packet again.');
      }
      if (useRide.getState().isRecording || useNavSource.getState().isGoogleMapsRiding ||
          useNavigation.getState().status === 'active') {
        throw new Error('End your ride before testing packets.');
      }
      const payload = await connection.sendCustomTest(input);
      const current = useConnection.getState();
      if (current.status !== 'connected' || current.linkGeneration !== linkGeneration) {
        throw new Error('Connection interrupted. Check the dash before repeating.');
      }
      const hex = [10, ...Array.from(payload, c => c.charCodeAt(0)), 10]
        .map(byte => byte.toString(16).padStart(2, '0')).join(' ');
      const result = `${connection.isVirtual ? 'VIRTUAL — not sent' : 'SENT ONCE'}\n${label}\n${payload}\nHEX ${hex}`;
      recordDirectionSend(payload, connection.isVirtual);
      setLastTest({ generation: linkGeneration, result });
      Alert.alert(label, result);
    } catch (error) {
      recordDirectionSend(null, false);
      setLastTest(null);
      Alert.alert('Custom packet', error instanceof Error ? error.message : 'Packet could not be sent');
    } finally {
      customSendLock.current = null;
      setCustomSending(false);
    }
  };

  const previewPacket = (label: string, payload: string) => {
    if (customSendLock.current) return;
    customSendLock.current = 'preview';
    const cancel = () => {
      if (customSendLock.current === 'preview') customSendLock.current = null;
    };
    const message = payload[7] === 'k' ? `${payload}\n\nExperimental kilometre format. Parked testing only.` : payload;
    Alert.alert(label, message, [
      { text: 'Cancel', style: 'cancel', onPress: cancel },
      { text: isVirtual ? 'Preview virtually' : 'Send once', onPress: () => void handleCustomPacket(payload, label) },
    ], { cancelable: true, onDismiss: cancel });
  };

  const directionChip = (code: string, suffix: string) => (
    <Pressable
      key={code}
      accessibilityRole="button"
      accessibilityLabel={`Preview ${code === code.toUpperCase() ? 'uppercase' : 'lowercase'} ${code}, suffix ${suffix}`}
      disabled={customSending}
      onPress={() => previewPacket(`RAW ${code} / ${suffix}`, directionTestPayload(code, suffix))}
      style={({ pressed }) => [styles.rateChip, styles.directionCase, pressed && styles.rateChipPressed]}
    >
      <Text style={styles.rateChipLabel}>{code}</Text>
    </Pressable>
  );

  const openScan = useCallback(() => router.push('/scan'), []);

  const handleDisconnect = useCallback(() => {
    disconnect().catch((e) => log.error(TAG, 'Disconnect failed', e));
  }, [disconnect]);

  const statusText = isConnected
    ? isVirtual
      ? 'VIRTUAL BIKE'
      : (deviceName ?? 'CONNECTED')
    : reconnectAttempt ? 'Reconnecting' : 'Not connected';
  const statusDotColor = isConnected
    ? isVirtual
      ? colors.primary
      : colors.secondary
    : colors.onSurfaceMuted;
  const statusTextColor = isConnected
    ? isVirtual
      ? colors.primary
      : colors.secondary
    : colors.onSurfaceVariant;

  const connectionSub = isConnected
    ? isVirtual
      ? 'Hero Xtreme 125R · simulated cluster'
      : 'Hero Xtreme 125R · linked over BLE'
    : reconnectAttempt ? `Trying to restore the link · Attempt ${reconnectAttempt}` : 'Hero Xtreme 125R · not connected';

  const showRssi = isConnected && !isVirtual && rssi !== null;
  const rssiText = showRssi ? `${rssi} DBM` : '—';
  const rssiSub = showRssi ? 'Live BLE signal from the cluster' : 'Shown only while connected';

  return (
    <SafeAreaView edges={['top']} style={styles.screen}>
      <AppHeader />
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <View style={styles.pageHead}>
          <Text style={styles.pageEyebrow}>04 / SETTINGS</Text>
          <Text style={styles.pageTitle}>Settings</Text>
        </View>

        <View style={styles.group}>
          <SectionLabel>01 / NAVIGATION SOURCE</SectionLabel>
          <View style={styles.navCard}>
            <View style={styles.segTrack}>
              {NAV_SEGMENTS.map((seg) => {
                const active = navMode === seg.mode;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    key={seg.mode}
                    onPress={() => {
                      if (useRide.getState().isRecording) {
                        Alert.alert('Ride in progress', 'Stop and save your ride before changing navigation mode.');
                        return;
                      }
                      void setMode(seg.mode);
                    }}
                    style={({ pressed }) => [
                      styles.segment,
                      active && styles.segmentActive,
                      pressed && !active && styles.segmentPressed,
                    ]}
                  >
                    <Text style={[styles.segmentLabel, active && styles.segmentLabelActive]}>
                      {seg.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.segDescription}>{NAV_DESCRIPTION[navMode]}</Text>
          </View>
          {navMode === 'google-maps' && <BridgeStatusCard />}
        </View>

        <View style={styles.group}>
          <SectionLabel>02 / BIKE CONNECTION</SectionLabel>
          <View style={styles.card}>
            <SettingRow
              accessibilityLabel={isConnected || reconnectAttempt ? statusText : 'Connection status — scan for a bike'}
              label="Connection"
              onPress={isConnected || reconnectAttempt ? undefined : openScan}
              right={
                <View style={styles.pill}>
                  <View style={[styles.pillDot, { backgroundColor: statusDotColor }]} />
                  <Text numberOfLines={1} style={[styles.pillText, { color: statusTextColor }]}>
                    {statusText}
                  </Text>
                </View>
              }
              sub={connectionSub}
            />
            <Divider />
            <SettingRow
              label="Virtual bike"
              right={
                <Switch
                  accessibilityLabel="Virtual bike mode"
                  onValueChange={setVirtual}
                  thumbColor={isVirtual ? colors.primary : colors.onSurfaceMuted}
                  trackColor={{
                    false: colors.outlineVariant,
                    true: `${colors.primary}50`,
                  }}
                  value={isVirtual}
                />
              }
              sub="Simulate cluster for testing"
            />
            <Divider />
            <SettingRow
              label="Signal strength"
              right={
                <Text style={[styles.valueText, showRssi && { color: colors.secondary }]}>
                  {rssiText}
                </Text>
              }
              sub={rssiSub}
            />
            <Divider />
            <LinkInspector />
            <Divider />
            {!isConnected && <>
              {reconnectAttempt ? (
                <SettingRow label="Cancel reconnect" onPress={handleDisconnect}
                  right={<Text style={[styles.actionText, styles.actionPrimary]}>CANCEL</Text>} />
              ) : <SettingRow
                label="Scan for bike"
                onPress={openScan}
                right={<Icon color={colors.onSurfaceVariant} name="solar:alt-arrow-right-linear" size={20} />}
              />}
              <Divider />
              <SettingRow
                label="Direction test results"
                onPress={() => setShowResults(open => !open)}
                right={<Text style={styles.actionText}>{showResults ? 'HIDE' : 'SHOW'}</Text>}
              />
              {showResults && <DirectionLab busy={customSending} isVirtual={false} />}
              <Divider />
            </>}
            {isConnected ? (
              <SettingRow
                accessibilityLabel="Preview straight test packet"
                label="Send test packet"
                onPress={() => previewPacket('Straight · 30 m', baselinePayload(DIRECTION_TESTS[0]))}
                right={<Text style={[styles.actionText, styles.actionPrimary]}>PREVIEW</Text>}
              />
            ) : (
              <SettingRow
                label="Send test packet"
                right={<Text style={[styles.actionText, styles.actionMuted]}>REQUIRES LINK</Text>}
              />
            )}
            {isConnected && (
              <>
                <Divider />
                <View style={styles.directionTests}>
                  <Text style={styles.directionTitle}>CLUSTER PACKET TESTS</Text>
                  <Text style={styles.directionHelp}>
                    Park and stop navigation first. Each confirmed test sends one packet. The BLE rate does not apply.
                  </Text>
                  <View accessibilityRole="tablist" style={[styles.segTrack, styles.packetTabs]}>
                      {(['Guided', 'Directions', 'Other tests'] as const).map(tab => (
                      <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: packetTab === tab }}
                        onPress={() => setPacketTab(tab)} style={[styles.segment, packetTab === tab && styles.segmentActive]}>
                        <Text style={[styles.segmentLabel, packetTab === tab && styles.segmentLabelActive]}>{tab}</Text>
                      </Pressable>
                    ))}
                  </View>
                  {packetTab === 'Guided' ? (
                    <DirectionLab busy={customSending} preview={previewPacket} isVirtual={isVirtual} />
                  ) : packetTab === 'Directions' ? (
                    <>
                      <Text style={styles.directionHelp}>Each pair holds distance at 30 m and ETA at 8:37 PM. Compare lowercase and uppercase with the same suffix. Clear between trials and record the arrow, exit digit, and whether it blinks.</Text>
                      <View style={styles.rateChips}>
                        <Pressable accessibilityRole="button" disabled={customSending}
                          onPress={() => previewPacket('Clear guidance · B / 0 m', DIRECTION_CLEAR_PACKET)}
                          style={({ pressed }) => [styles.rateChip, pressed && styles.rateChipPressed]}>
                          <Text style={styles.rateChipLabel}>Preview clear (B / 0 m)</Text>
                        </Pressable>
                      </View>
                      {DIRECTION_TEST_GROUPS.map((group, index) => (
                        <View key={group.title}>
                          {index === 0 ? <Text style={styles.directionTitle}>{group.title}</Text> : (
                            <SettingRow label={showOtherLetters ? 'Hide other letters' : 'Show other letters (unverified)'}
                              onPress={() => setShowOtherLetters(value => !value)} />
                          )}
                          {(index === 0 || showOtherLetters) && <>
                            <Text style={styles.directionHelp}>{group.help} All these rows use suffix 000.</Text>
                            {group.pairs.map(({ code, note }) => (
                              <View key={code} style={styles.directionPair}>
                                <Text style={styles.directionNote}>{note}</Text>
                                {directionChip(code, '000')}
                                {directionChip(code.toUpperCase(), '000')}
                              </View>
                            ))}
                          </>}
                        </View>
                      ))}
                      <Text style={styles.directionTitle}>ROUNDABOUT AND SUFFIX</Text>
                      <Text style={styles.directionHelp}>Compare each pair without changing the suffix. Only u with 010, 020, and 030 has verified exit digits.</Text>
                      {['u', 'v'].flatMap(code => ['010', '020', '030', '040'].map(suffix => (
                        <View key={`${code}-${suffix}`} style={styles.directionPair}>
                          <Text style={styles.directionNote}>{code}/{code.toUpperCase()} · suffix {suffix}</Text>
                          {directionChip(code, suffix)}
                          {directionChip(code.toUpperCase(), suffix)}
                        </View>
                      )))}
                      {[['i', '001'], ['i', '010'], ['i', '100'], ['g', '020']].map(([code, suffix]) => (
                        <View key={`${code}-${suffix}`} style={styles.directionPair}>
                          <Text style={styles.directionNote}>{code}/{code.toUpperCase()} · suffix {suffix} (unverified)</Text>
                          {directionChip(code, suffix)}
                          {directionChip(code.toUpperCase(), suffix)}
                        </View>
                      ))}
                    </>
                  ) : <>
                  <Text style={styles.directionTitle}>CUSTOM ASCII PACKET</Text>
                  <TextInput
                    accessibilityLabel="Custom ASCII navigation packet"
                    value={customPacket}
                    onChangeText={setCustomPacket}
                    autoCapitalize="none"
                    autoCorrect={false}
                    spellCheck={false}
                    style={{ color: colors.onSurface, borderColor: colors.primary, borderWidth: 1, padding: 12, marginVertical: 8 }}
                  />
                  <PrimaryButton label={customSending ? 'Sending…' : 'Preview custom packet'} onPress={() => previewPacket('Custom packet', customPacket.trim())} loading={customSending} />
                  <Text style={styles.directionHelp}>Paste ASCII from the test worksheet. Newline framing is added automatically. Fixed ETA stays exactly as entered; no +10 minute adjustment.</Text>
                  <Text style={styles.directionTitle}>NEXT PACKET TESTS</Text>
                  <Text style={styles.directionHelp}>Choose a test to preview its exact packet, then send once. All experiments keep ETA at 8:37 PM unless testing ETA.</Text>
                  {PACKET_EXPERIMENTS.map(group => (
                    <View key={group.title}>
                      <Text style={styles.directionTitle}>{group.title}</Text>
                      <Text style={styles.directionHelp}>{group.help}</Text>
                      <View style={styles.rateChips}>
                        {group.tests.map(test => (
                          <Pressable
                            key={test.label}
                            accessibilityLabel={`Preview ${test.label} packet`}
                            disabled={customSending}
                             onPress={() => previewPacket(test.label, test.payload)}
                            style={({ pressed }) => [styles.rateChip, pressed && styles.rateChipPressed]}
                          >
                            <Text style={styles.rateChipLabel}>{test.label}</Text>
                          </Pressable>
                        ))}
                      </View>
                    </View>
                  ))}
                  <Text style={styles.directionTitle}>ORIGINAL BASELINE TESTS</Text>
                  <View style={styles.rateChips}>
                    {DIRECTION_TESTS.map((test) => (
                      <Pressable
                        accessibilityLabel={`Preview ${test.label} test`}
                        disabled={customSending}
                        key={test.label}
                        onPress={() => previewPacket(test.label, baselinePayload(test))}
                        style={({ pressed }) => [styles.rateChip, pressed && styles.rateChipPressed]}
                      >
                        <Text style={styles.rateChipLabel}>{test.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                  </>}
                  {currentTest && <Text selectable style={styles.directionHelp}>{currentTest.result}</Text>}
                </View>
              </>
            )}
            {isConnected && (
              <>
                <Divider />
                <SettingRow
                  danger
                  label="Disconnect"
                  onPress={handleDisconnect}
                  right={<Icon color={colors.error} name="ph:x-circle" size={20} />}
                  sub="Ends the BLE link"
                />
              </>
            )}
          </View>
        </View>

        <View style={styles.group}>
          <SectionLabel>03 / MAPS &amp; API KEYS</SectionLabel>
          <View style={styles.card}>
            <ApiKeyRow
              help="Street map, search and routing · plan limits apply"
              label="OLA Maps API Key"
              onSave={setOlaApiKey}
              placeholder="Enter your OLA Maps key"
              value={olaApiKey}
            />
            <Divider />
            <SettingRow
              label="Ola map style"
              sub="Regional labels use the light map where available."
              onPress={() => setShowStyles(v => !v)}
              right={<Text style={styles.rowLabel}>{mapStyles[mapStyle]} {showStyles ? '▴' : '▾'}</Text>}
            />
            {showStyles && (
              <View style={styles.mapChoices}>
                {(Object.keys(mapStyles) as MapStyle[]).map(style => (
                  <Pressable key={style} accessibilityRole="radio"
                    accessibilityState={{ checked: style === mapStyle }}
                    onPress={() => { void setMapStyle(style); setShowStyles(false); }}
                    style={[styles.mapChoice, style === mapStyle && styles.segmentActive]}>
                    <Text style={[styles.segmentLabel, style === mapStyle && styles.segmentLabelActive]}>
                      {mapStyles[style]}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
            <Divider />
            <SettingRow
              label="Protomaps backup"
              sub={backup && !protomapsApiKey ? 'Add a Protomaps key below to enable backup.' :
                'If Ola is unavailable, load English tiles from Protomaps using your key and quota.'}
              right={<Switch value={backup} onValueChange={setBackup} accessibilityLabel="Protomaps backup"
                thumbColor={backup ? colors.primary : colors.onSurfaceMuted} />}
            />
            <Divider />
            <ApiKeyRow
              help="Optional · used only when backup is enabled"
              label="Protomaps API Key"
              onSave={setProtomapsApiKey}
              placeholder="Enter your Protomaps key"
              value={protomapsApiKey}
            />
          </View>
        </View>

        <View style={styles.group}>
          <SectionLabel>04 / TELEMETRY</SectionLabel>
          <View style={styles.card}>
            <RatePicker />
          </View>
        </View>

        <View style={styles.group}>
          <SectionLabel>05 / APP UPDATE</SectionLabel>
          <UpdateCard />
        </View>

        <View style={styles.group}>
          <SectionLabel>06 / ABOUT</SectionLabel>
          <View style={styles.card}>
            <SettingRow
              label="Version"
              right={<Text style={styles.valueText}>{appVersion}</Text>}
            />
            <Divider />
            <SettingRow
              label="Framework"
              right={<Text style={styles.valueText}>Expo SDK 56</Text>}
            />
            <Divider />
            <SettingRow
              label="Protocol"
              right={<Text style={styles.valueText}>BLE · DIST + ETA</Text>}
            />
            <Divider />
            <SettingRow
              accessibilityLabel={showProtocol ? 'Hide protocol details' : 'Show protocol details'}
              label="Protocol details"
              onPress={() => setShowProtocol((v) => !v)}
              right={
                <Icon
                  color={colors.onSurfaceVariant}
                  name="solar:alt-arrow-right-linear"
                  size={20}
                  style={
                    showProtocol
                      ? { transform: [{ rotate: '90deg' }] }
                      : undefined
                  }
                />
              }
            />
            {showProtocol && (
              <View style={styles.protocolBox}>
                <Text style={styles.protocolText}>{PROTOCOL_DETAILS}</Text>
              </View>
            )}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  mapChoices: { flexDirection: 'row', flexWrap: 'wrap', padding: 12, gap: 6 },
  mapChoice: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: radius.md },
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scroll: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: 100,
    gap: spacing.lg,
  },

  pageHead: {
    gap: spacing.xs,
  },
  pageEyebrow: {
    ...typography.eyebrow,
    color: colors.onSurfaceVariant,
    fontSize: 10,
    letterSpacing: 2,
    textTransform: 'uppercase',
  },
  pageTitle: {
    fontFamily: fonts.displayBold,
    color: colors.onSurface,
    fontSize: 30,
    letterSpacing: 0.5,
    lineHeight: 36,
  },

  group: {
    gap: spacing.sm,
  },

  card: {
    backgroundColor: colors.surfaceContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  navCard: {
    backgroundColor: colors.surfaceContainer,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    padding: spacing.md,
  },

  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.outlineVariant,
  },

  row: {
    minHeight: 48,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  rowPressed: {
    backgroundColor: colors.surfaceContainerHigh,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  rowLabel: {
    fontFamily: fonts.bodyBold,
    color: colors.onSurface,
    fontSize: 15,
    lineHeight: 20,
  },
  rowLabelDanger: {
    color: colors.error,
  },
  rowSub: {
    fontFamily: fonts.body,
    color: colors.onSurfaceVariant,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  rowSubMono: {
    fontFamily: fonts.mono,
    color: colors.onSurfaceVariant,
    fontSize: 12,
    letterSpacing: 0.4,
    lineHeight: 17,
    marginTop: 3,
  },
  rowRight: {
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 1,
  },

  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexShrink: 1,
  },
  pillDot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
  },
  pillText: {
    fontFamily: fonts.monoBold,
    color: colors.onSurfaceVariant,
    fontSize: 10,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
    flexShrink: 1,
  },

  actionText: {
    fontFamily: fonts.monoBold,
    fontSize: 11,
    letterSpacing: 1.5,
    textTransform: 'uppercase',
  },
  actionPrimary: {
    color: colors.primary,
  },
  actionOnSurface: {
    color: colors.onSurface,
  },
  actionMuted: {
    color: colors.onSurfaceVariant,
  },
  actionSuccess: {
    color: colors.secondary,
  },
  actionError: {
    color: colors.error,
  },

  directionTests: {
    paddingTop: spacing.md,
  },
  packetTabs: {
    margin: spacing.md,
  },
  directionPair: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  directionNote: {
    flex: 1,
    fontFamily: fonts.body,
    color: colors.onSurfaceVariant,
    fontSize: 12,
  },
  directionCase: {
    width: 48,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  directionTitle: {
    fontFamily: fonts.monoBold,
    color: colors.onSurface,
    fontSize: 11,
    letterSpacing: 1.5,
    paddingHorizontal: spacing.md,
  },
  directionHelp: {
    fontFamily: fonts.body,
    color: colors.onSurfaceVariant,
    fontSize: 12,
    lineHeight: 17,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
  },

  valueText: {
    fontFamily: fonts.mono,
    color: colors.onSurfaceVariant,
    fontSize: 13,
    letterSpacing: 0.5,
  },

  segTrack: {
    flexDirection: 'row',
    gap: spacing.xs,
    backgroundColor: colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.md,
    padding: spacing.xs,
  },
  segment: {
    flex: 1,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
  },
  segmentActive: {
    backgroundColor: colors.primary,
  },
  segmentPressed: {
    backgroundColor: colors.surfaceContainerHigh,
  },
  segmentLabel: {
    fontFamily: fonts.body,
    color: colors.onSurfaceVariant,
    fontSize: 14,
  },
  segmentLabelActive: {
    fontFamily: fonts.bodyBold,
    color: colors.onPrimary,
  },
  segDescription: {
    fontFamily: fonts.body,
    color: colors.onSurfaceVariant,
    fontSize: 12,
    lineHeight: 18,
    marginTop: spacing.md,
  },

  ctaWrap: {
    padding: spacing.md,
    paddingTop: spacing.sm,
  },
  updateMessage: {
    fontFamily: fonts.body,
    color: colors.onSurfaceVariant,
    fontSize: 12,
    lineHeight: 18,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
  },
  updateMessageError: {
    color: colors.error,
  },

  keyEditingRow: { flexDirection: 'column', alignItems: 'stretch' },
  keyEditingText: { gap: 8 },
  keyInput: {
    fontFamily: fonts.mono,
    color: colors.onSurface,
    fontSize: 13,
    backgroundColor: colors.surfaceContainerHigh,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    marginTop: spacing.xs,
  },
  keyActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  keyActionBtn: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xs,
  },
  keyHelp: {
    fontFamily: fonts.body,
    color: colors.onSurfaceMuted,
    fontSize: 11,
    lineHeight: 16,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
  },

  rateChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    padding: spacing.md,
  },
  rateChip: {
    height: 48,
    minWidth: 64,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    backgroundColor: colors.background,
  },
  rateChipActive: {
    backgroundColor: colors.surfaceContainerHigh,
    borderColor: colors.outline,
  },
  rateChipPressed: {
    backgroundColor: colors.surfaceContainerHigh,
  },
  rateChipLabel: {
    fontFamily: fonts.mono,
    color: colors.onSurfaceVariant,
    fontSize: 12,
    letterSpacing: 0.5,
  },
  rateChipLabelActive: {
    fontFamily: fonts.monoBold,
    color: colors.onSecondaryFg,
  },

  protocolBox: {
    marginHorizontal: spacing.md,
    marginBottom: spacing.md,
    padding: spacing.sm,
    backgroundColor: colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.outlineVariant,
    borderRadius: radius.sm,
  },
  protocolText: {
    fontFamily: fonts.mono,
    color: colors.onSurfaceVariant,
    fontSize: 11,
    lineHeight: 18,
  },
});
