import { BleManager, Device, State, type Subscription } from 'react-native-ble-plx';
import { Buffer } from 'buffer';
import { Platform, PermissionsAndroid } from 'react-native';

import { log } from '@/lib/log';
import {
  BLE_DEVICE_PREFIX,
  BLE_SERVICE_UUID,
  BLE_WRITE_CHAR_UUID,
  type BleDevice,
  type DirectionChar,
} from './types';
import { buildNavPacket, buildRawNavString, buildUserPacket, validateDiagnosticString } from './nav-packet';

const TAG = 'BLE';
const SCAN_TIMEOUT_MS = 15000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 16_000;
const RECONNECT_MAX_ATTEMPTS = 5;

type BleLifecycleEvent =
  | { type: 'scanStarted'; sessionId: number }
  | { type: 'scanStopped'; sessionId: number }
  | { type: 'deviceDiscovered'; sessionId: number; device: BleDevice }
  | { type: 'connectStarted'; deviceId: string }
  | { type: 'connected'; device: Device }
  | { type: 'connectError'; deviceId: string; message: string }
  | { type: 'disconnecting'; deviceId: string }
  | { type: 'disconnected'; deviceId: string | null; unexpected: boolean; error?: string }
  | { type: 'writeError'; message: string; consecutiveFailures: number }
  | { type: 'writeRecovered' };

type BleLifecycleListener = (event: BleLifecycleEvent) => void;

let manager: BleManager | null = null;
let connectedDevice: Device | null = null;
let isScanning = false;
let consecutiveWriteFailures = 0;
let scanSessionId = 0;
let scanTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
let disconnectSubscription: Subscription | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let manualDisconnectRequested = false;
const lifecycleListeners = new Set<BleLifecycleListener>();

function emitLifecycleEvent(event: BleLifecycleEvent): void {
  for (const listener of lifecycleListeners) {
    try {
      listener(event);
    } catch (error) {
      log.error(TAG, 'Lifecycle listener error', error);
    }
  }
}

function clearScanTimeout(): void {
  if (!scanTimeoutHandle) return;
  clearTimeout(scanTimeoutHandle);
  scanTimeoutHandle = null;
}

function clearDisconnectSubscription(): void {
  disconnectSubscription?.remove();
  disconnectSubscription = null;
}

function cancelReconnect(): void {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  reconnectAttempt = 0;
}

function scheduleReconnect(deviceId: string): void {
  if (manualDisconnectRequested || reconnectTimer || connectedDevice) return;
  if (reconnectAttempt >= RECONNECT_MAX_ATTEMPTS) {
    log.error(TAG, `Auto-reconnect stopped after ${RECONNECT_MAX_ATTEMPTS} attempts`);
    return;
  }

  const attempt = ++reconnectAttempt;
  const delayMs = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (attempt - 1));
  log.warn(TAG, `Scheduling reconnect attempt ${attempt}/${RECONNECT_MAX_ATTEMPTS} in ${delayMs} ms`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToDeviceInternal(deviceId, true).catch((error) => {
      log.warn(TAG, `Reconnect attempt ${attempt} failed`, error);
      scheduleReconnect(deviceId);
    });
  }, delayMs);
}

function setConnectedDevice(device: Device | null): void {
  connectedDevice = device;
}

function recordWriteSuccess(): void {
  if (consecutiveWriteFailures > 0) {
    consecutiveWriteFailures = 0;
    emitLifecycleEvent({ type: 'writeRecovered' });
  }
}

function recordWriteFailure(message: string): void {
  consecutiveWriteFailures++;
  emitLifecycleEvent({ type: 'writeError', message, consecutiveFailures: consecutiveWriteFailures });
}

function handleDisconnect(deviceId: string | null, unexpected: boolean, error?: unknown): void {
  clearDisconnectSubscription();
  connectedDevice = null;
  consecutiveWriteFailures = 0;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;
  emitLifecycleEvent({ type: 'disconnected', deviceId, unexpected, error: message });
  if (unexpected && deviceId && !manualDisconnectRequested) scheduleReconnect(deviceId);
}

function attachDisconnectMonitor(device: Device): void {
  clearDisconnectSubscription();
  const mgr = getManager();
  disconnectSubscription = mgr.onDeviceDisconnected(device.id, (error, disconnectedDevice) => {
    const disconnectedId = disconnectedDevice?.id ?? device.id;
    if (!connectedDevice || connectedDevice.id !== disconnectedId) {
      return;
    }

    if (error) {
      log.warn(TAG, 'Unexpected disconnect', error);
    } else {
      log.info(TAG, 'Device disconnected', disconnectedId);
    }

    handleDisconnect(disconnectedId, true, error ?? undefined);
  });
}

function scheduleScanTimeout(sessionId: number): void {
  clearScanTimeout();
  scanTimeoutHandle = setTimeout(() => {
    void stopScan(sessionId);
  }, SCAN_TIMEOUT_MS);
}

function getManager(): BleManager {
  if (!manager) {
    manager = new BleManager();
  }
  return manager;
}

async function requestBlePermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;

  try {
    const granted = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN!,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT!,
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION!,
    ].filter(Boolean) as any[]);

    const allGranted = Object.values(granted).every(
      (v) => v === PermissionsAndroid.RESULTS.GRANTED,
    );

    if (!allGranted) {
      log.warn(TAG, 'Some BLE permissions denied', granted);
    }
    return allGranted;
  } catch (e) {
    log.error(TAG, 'Permission request failed', e);
    return false;
  }
}

export function subscribeToLifecycle(listener: BleLifecycleListener): () => void {
  lifecycleListeners.add(listener);
  return () => {
    lifecycleListeners.delete(listener);
  };
}

export async function destroyManager(): Promise<void> {
  manualDisconnectRequested = true;
  cancelReconnect();
  await stopScan();
  clearDisconnectSubscription();
  setConnectedDevice(null);
  if (manager) {
    manager.destroy();
    manager = null;
  }
  isScanning = false;
  clearScanTimeout();
  manualDisconnectRequested = false;
}

export async function startScan(
  onDevice: (device: BleDevice) => void,
  onError: (error: string) => void,
): Promise<void> {
  cancelReconnect();
  const hasPerms = await requestBlePermissions();
  if (!hasPerms) {
    onError('Bluetooth permissions denied');
    return;
  }

  const mgr = getManager();

  const state = await mgr.state();
  if (state !== State.PoweredOn) {
    const message =
      state === State.PoweredOff
        ? 'Bluetooth is turned off — turn it on to scan'
        : state === State.Unauthorized
          ? 'Bluetooth permission not granted'
          : state === State.Unsupported
            ? 'Bluetooth is not supported on this device'
            : 'Bluetooth is not ready — try again in a moment';
    log.warn(TAG, 'Cannot scan, adapter not powered on', { state });
    onError(message);
    return;
  }

  await stopScan();

  const sessionId = ++scanSessionId;
  log.info(TAG, 'Starting scan', { sessionId });
  isScanning = true;
  emitLifecycleEvent({ type: 'scanStarted', sessionId });

  try {
    mgr.startDeviceScan(
      [BLE_SERVICE_UUID],
      { allowDuplicates: false },
      (error, device) => {
        if (!isScanning || sessionId !== scanSessionId) {
          return;
        }

        if (error) {
          const message = error.message || 'Unknown scan error';
          log.error(TAG, 'Scan error', error);
          onError(message);
          void stopScan(sessionId);
          return;
        }
        if (!device || !device.name) return;

        const scannedDevice = {
          id: device.id,
          name: device.name,
          rssi: device.rssi ?? -100,
          isHero: device.name.startsWith(BLE_DEVICE_PREFIX),
        } satisfies BleDevice;

        emitLifecycleEvent({ type: 'deviceDiscovered', sessionId, device: scannedDevice });
        onDevice(scannedDevice);
      },
    );
    scheduleScanTimeout(sessionId);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log.error(TAG, 'Scan start failed', e);
    isScanning = false;
    clearScanTimeout();
    onError(message);
  }
}

export async function stopScan(expectedSessionId?: number): Promise<void> {
  if (expectedSessionId !== undefined && expectedSessionId !== scanSessionId) {
    return;
  }

  clearScanTimeout();
  if (manager && isScanning) {
    await manager.stopDeviceScan().catch((error) => {
      log.warn(TAG, 'Failed to stop BLE scan cleanly', error);
    });
  }
  if (isScanning) {
    emitLifecycleEvent({ type: 'scanStopped', sessionId: scanSessionId });
  }
  isScanning = false;
  log.info(TAG, 'Scan stopped', { sessionId: scanSessionId });
}

async function connectToDeviceInternal(deviceId: string, isReconnect: boolean): Promise<Device> {
  const mgr = getManager();
  await stopScan();

  if (!isReconnect) {
    cancelReconnect();
    manualDisconnectRequested = false;
  }

  log.info(TAG, 'Connecting to', deviceId);
  emitLifecycleEvent({ type: 'connectStarted', deviceId });

  try {
    const device = await mgr.connectToDevice(deviceId);
    await device.discoverAllServicesAndCharacteristics();
    setConnectedDevice(device);
    reconnectAttempt = 0;
    attachDisconnectMonitor(device);
    emitLifecycleEvent({ type: 'connected', device });
    log.info(TAG, 'Connected to', device.name ?? deviceId);
    return device;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    emitLifecycleEvent({ type: 'connectError', deviceId, message });
    throw e;
  }
}

export async function connectToDevice(deviceId: string): Promise<Device> {
  return connectToDeviceInternal(deviceId, false);
}

export async function disconnect(): Promise<void> {
  manualDisconnectRequested = true;
  cancelReconnect();
  if (!connectedDevice) {
    manualDisconnectRequested = false;
    return;
  }
  const device = connectedDevice;
  clearDisconnectSubscription();
  emitLifecycleEvent({ type: 'disconnecting', deviceId: device.id });
  try {
    log.info(TAG, 'Disconnecting from', device.id);
    await device.cancelConnection();
  } catch (e) {
    log.error(TAG, 'Disconnect error', e);
    throw e;
  } finally {
    handleDisconnect(device.id, false);
    manualDisconnectRequested = false;
  }
}

export async function writeNavPacket(
  direction: DirectionChar,
  distanceM: number,
  etaAtMs: number,
  isUturn = false,
  roundaboutExit?: number,
): Promise<void> {
  if (!connectedDevice) {
    const error = new Error('Cannot write nav packet: bike is not connected');
    log.warn(TAG, error.message);
    throw error;
  }

  const bytes = buildNavPacket(direction, distanceM, etaAtMs, isUturn, roundaboutExit);
  const base64 = Buffer.from(bytes).toString('base64');

  try {
    await connectedDevice.writeCharacteristicWithoutResponseForService(
      BLE_SERVICE_UUID,
      BLE_WRITE_CHAR_UUID,
      base64,
    );
    recordWriteSuccess();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log.error(TAG, 'Write nav error', e);
    recordWriteFailure(message);
    throw e;
  }
}

/** One-shot diagnostic write, deliberately bypasses semantic mapping. */
export async function writeDiagnosticPacket(direction: string, distanceM: number, eta: number, suffix: string): Promise<string> {
  const payload = buildRawNavString(direction, distanceM, eta, suffix);
  return writeDiagnosticString(payload);
}

export async function writeDiagnosticString(input: string): Promise<string> {
  const payload = validateDiagnosticString(input);
  if (!connectedDevice) throw new Error('Bike is not connected');
  await connectedDevice.writeCharacteristicWithoutResponseForService(
    BLE_SERVICE_UUID, BLE_WRITE_CHAR_UUID,
    Buffer.from(`\n${payload}\n`, 'ascii').toString('base64'),
  );
  return payload;
}

export async function writeUserPacket(name: string): Promise<void> {
  if (!connectedDevice) {
    const error = new Error('Cannot write user packet: bike is not connected');
    log.warn(TAG, error.message);
    throw error;
  }

  const bytes = buildUserPacket(name);
  const base64 = Buffer.from(bytes).toString('base64');

  try {
    await connectedDevice.writeCharacteristicWithoutResponseForService(
      BLE_SERVICE_UUID,
      BLE_WRITE_CHAR_UUID,
      base64,
    );
    recordWriteSuccess();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    log.error(TAG, 'Write user error', e);
    recordWriteFailure(message);
    throw e;
  }
}

export type { BleLifecycleEvent, BleLifecycleListener };

export function isConnected(): boolean {
  return connectedDevice !== null;
}

export function getConnectedDevice(): Device | null {
  return connectedDevice;
}
