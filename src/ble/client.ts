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
const CONNECT_TIMEOUT_MS = 15_000;
const CANCEL_TIMEOUT_MS = 3_000;
const WRITE_TIMEOUT_MS = 5_000;

type PacketKind = 'navigation' | 'diagnostic' | 'identity';

type BleLifecycleEvent =
  | { type: 'scanStarted'; sessionId: number }
  | { type: 'scanStopped'; sessionId: number }
  | { type: 'deviceDiscovered'; sessionId: number; device: BleDevice }
  | { type: 'connectStarted'; deviceId: string }
  | { type: 'connected'; device: Device }
  | { type: 'connectError'; deviceId: string; message: string }
  | { type: 'disconnecting'; deviceId: string }
  | { type: 'disconnected'; deviceId: string | null; unexpected: boolean; error?: string }
  | { type: 'reconnectScheduled'; attempt: number; delayMs: number }
  | { type: 'reconnectStopped' }
  | { type: 'packet'; kind: PacketKind; payload?: string; success: boolean }
  | { type: 'writeError'; message: string; consecutiveFailures: number }
  | { type: 'writeRecovered' };

type BleLifecycleListener = (event: BleLifecycleEvent) => void;

// One owner spans a connection and its retries. Each native attempt gets a
// distinct link, even if PLX returns the same Device object again.
type Link = {
  deviceId: string;
  device?: Device;
  subscription?: Subscription;
  abort?: (error: Error) => void;
  writes: Set<() => void>;
  ready: boolean;
  failures: number;
};

let manager: BleManager | null = null;
let destroying: Promise<void> | null = null;
let owner = 0;
let link: Link | null = null;
let nextWrite = 0;
let disconnecting: { deviceId: string; closing: Promise<void> } | null = null;
const cancellations = new Map<string, Promise<void>>();
let isScanning = false;
let stoppingScan: Promise<void> | null = null;
let scanSessionId = 0;
let scanTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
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
  if (scanTimeoutHandle === null) return;
  clearTimeout(scanTimeoutHandle);
  scanTimeoutHandle = null;
}

function detach(current: Link): void {
  link = null;
  current.abort?.(new Error('Connection cancelled'));
  for (const cancel of current.writes) cancel();
  try {
    current.subscription?.remove();
  } catch {
    // Identity checks still fence a callback left behind by native cleanup.
  }
}

// Native cleanup must not block the next scan or connection indefinitely.
async function boundedCleanup(operation: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('BLE cleanup timed out')), CANCEL_TIMEOUT_MS);
  });
  try {
    await Promise.race([operation(), timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

// PLX cancels by ID, not by Device instance. A replacement for the same
// peripheral must wait for cancellation, but other bikes need not wait.
function cancelNative(deviceId: string, device?: Device): Promise<void> {
  const pending = cancellations.get(deviceId);
  if (pending) return pending;
  const closing = boundedCleanup(async () => {
    if (device) await device.cancelConnection();
    else await manager?.cancelDeviceConnection(deviceId);
  }).finally(() => { cancellations.delete(deviceId); });
  cancellations.set(deviceId, closing);
  // Superseded attempts are best-effort; explicit disconnect still awaits it.
  void closing.catch(() => {});
  return closing;
}

function stopReconnect(): void {
  if (reconnectTimer !== null) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (!reconnectAttempt) return;
  reconnectAttempt = 0;
  emitLifecycleEvent({ type: 'reconnectStopped' });
}

function takeOwnership(manualDisconnect = false) {
  const id = ++owner;
  const previous = link;
  if (previous) {
    detach(previous);
    disconnecting = {
      deviceId: previous.deviceId,
      closing: cancelNative(previous.deviceId, previous.device),
    };
  }
  // Invalidate the old UI state even when a replacement scan never starts.
  // A manual disconnect keeps the closing state until native cleanup settles.
  if (!manualDisconnect && disconnecting) {
    const { deviceId } = disconnecting;
    disconnecting = null;
    emitLifecycleEvent({ type: 'disconnected', deviceId, unexpected: false });
  }
  stopReconnect();
  return id;
}

function scheduleReconnect(deviceId: string, id: number): void {
  if (owner !== id || reconnectTimer !== null || link) return;
  if (reconnectAttempt >= RECONNECT_MAX_ATTEMPTS) {
    stopReconnect();
    return;
  }

  const attempt = ++reconnectAttempt;
  const delayMs = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (attempt - 1));
  const timer = setTimeout(() => {
    if (owner !== id || reconnectTimer !== timer) return;
    reconnectTimer = null;
    void connectToDeviceInternal(deviceId, id).catch(() => scheduleReconnect(deviceId, id));
  }, delayMs);
  reconnectTimer = timer;
  emitLifecycleEvent({ type: 'reconnectScheduled', attempt, delayMs });
}

function attachDisconnectMonitor(mgr: BleManager, current: Link, id: number): void {
  const { deviceId } = current;
  current.subscription = mgr.onDeviceDisconnected(deviceId, (error, device) => {
    if (link !== current || (device && device.id !== deviceId)) return;
    if (!current.ready) {
      current.abort?.(error ?? new Error('Disconnected during discovery'));
      return;
    }
    detach(current);
    emitLifecycleEvent({ type: 'disconnected', deviceId, unexpected: true, error: error?.message });
    scheduleReconnect(deviceId, id);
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
    const { BLUETOOTH_SCAN, BLUETOOTH_CONNECT, ACCESS_FINE_LOCATION } = PermissionsAndroid.PERMISSIONS;
    const required = Platform.Version >= 31
      ? [BLUETOOTH_SCAN, BLUETOOTH_CONNECT, ACCESS_FINE_LOCATION]
      : [ACCESS_FINE_LOCATION];
    const granted = await PermissionsAndroid.requestMultiple(required);
    const allGranted = required.every(permission => granted[permission] === PermissionsAndroid.RESULTS.GRANTED);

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
  const id = takeOwnership();
  if (owner !== id) return;
  if (destroying) return destroying;
  const mgr = manager;
  const stopped = stopScan();
  manager = null;
  destroying = stopped.then(() => mgr?.destroy()).finally(() => { destroying = null; });
  return destroying;
}

export async function startScan(
  onDevice: (device: BleDevice) => void,
  onError: (error: string) => void,
): Promise<void> {
  const id = takeOwnership();
  if (owner !== id) return;
  const stopped = stopScan();
  const sessionId = scanSessionId;
  const current = () => owner === id && scanSessionId === sessionId;
  try {
    await stopped;
    if (destroying) await destroying;
    if (!current()) return;
    const hasPerms = await requestBlePermissions();
    if (!current()) return;
    if (!hasPerms) {
      onError('Bluetooth permissions denied');
      return;
    }

    const mgr = getManager();
    const state = await mgr.state();
    if (!current()) return;
    if (state !== State.PoweredOn) {
      const message =
        state === State.PoweredOff
          ? 'Bluetooth is turned off — turn it on to scan'
          : state === State.Unauthorized
            ? 'Bluetooth permission not granted'
            : state === State.Unsupported
              ? 'Bluetooth is not supported on this device'
              : 'Bluetooth is not ready — try again in a moment';
      onError(message);
      return;
    }

    isScanning = true;
    emitLifecycleEvent({ type: 'scanStarted', sessionId });
    if (!current()) return;
    scheduleScanTimeout(sessionId);
    await mgr.startDeviceScan(
      [BLE_SERVICE_UUID],
      { allowDuplicates: false },
      (error, device) => {
        if (!isScanning || !current()) {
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
        if (current()) onDevice(scannedDevice);
      },
    );
  } catch (e) {
    if (!current()) return;
    const message = e instanceof Error ? e.message : String(e);
    log.error(TAG, 'Scan start failed', e);
    // PLX installs its listener before the native start promise resolves.
    if (isScanning) void stopScan(sessionId);
    onError(message);
  }
}

export async function stopScan(expectedSessionId?: number): Promise<void> {
  if (expectedSessionId !== undefined && expectedSessionId !== scanSessionId) {
    return;
  }

  const sessionId = scanSessionId++;
  clearScanTimeout();
  if (!isScanning || !manager) {
    if (stoppingScan) await stoppingScan;
    return;
  }
  isScanning = false;
  const mgr = manager;
  stoppingScan = boundedCleanup(() => mgr.stopDeviceScan()).catch((error) => {
    log.warn(TAG, 'Failed to stop BLE scan cleanly', error);
  }).finally(() => { stoppingScan = null; });
  emitLifecycleEvent({ type: 'scanStopped', sessionId });
  await stoppingScan;
}

async function connectToDeviceInternal(deviceId: string, id: number): Promise<Device> {
  if (owner !== id) throw new Error('Connection cancelled');
  await stopScan();
  if (destroying) await destroying;
  await cancellations.get(deviceId)?.catch(() => {});
  if (owner !== id) throw new Error('Connection cancelled');
  const mgr = getManager();
  const current: Link = { deviceId, ready: false, failures: 0, writes: new Set() };
  link = current;
  emitLifecycleEvent({ type: 'connectStarted', deviceId });
  if (owner !== id) throw new Error('Connection cancelled');

  let interrupted: Error | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    current.abort = (error) => {
      interrupted = error;
      reject(error);
    };
  });
  // The native connect timeout alone does not cover service discovery.
  const deadline = setTimeout(() => current.abort?.(new Error('Connection timed out')), CONNECT_TIMEOUT_MS);
  const discover = async () => {
    const device = await mgr.connectToDevice(deviceId);
    if (link !== current || device.id !== deviceId || interrupted) {
      if (manager === mgr && link?.deviceId !== device.id) void cancelNative(device.id, device);
      throw new Error('Unexpected or cancelled connection');
    }
    current.device = device;
    attachDisconnectMonitor(mgr, current, id);
    if (interrupted) throw interrupted;
    await device.discoverAllServicesAndCharacteristics();
    return device;
  };

  try {
    const device = await Promise.race([discover(), cancelled]);
    if (interrupted) throw interrupted;
    if (link !== current) throw new Error('Connection cancelled');
    current.abort = undefined;
    stopReconnect();
    if (link !== current) throw new Error('Connection cancelled');
    current.ready = true;
    emitLifecycleEvent({ type: 'connected', device });
    return device;
  } catch (e) {
    if (link === current) {
      current.abort = undefined;
      detach(current);
      if (current.device || interrupted) void cancelNative(deviceId, current.device);
      const message = e instanceof Error ? e.message : String(e);
      emitLifecycleEvent({ type: 'connectError', deviceId, message });
    }
    throw e;
  } finally {
    clearTimeout(deadline);
  }
}

export async function connectToDevice(deviceId: string): Promise<Device> {
  return connectToDeviceInternal(deviceId, takeOwnership());
}

export async function disconnect(): Promise<void> {
  if (disconnecting) return disconnecting.closing;
  const id = takeOwnership(true);
  if (owner !== id) return;
  const stopped = stopScan();
  if (!disconnecting || owner !== id) return stopped;
  const { deviceId, closing } = disconnecting;
  emitLifecycleEvent({ type: 'disconnecting', deviceId });
  try {
    await Promise.all([stopped, closing]);
  } finally {
    if (owner === id) {
      disconnecting = null;
      emitLifecycleEvent({ type: 'disconnected', deviceId, unexpected: false });
    }
  }
}

async function writePacket(kind: PacketKind, bytes: Buffer): Promise<void> {
  const current = link;
  if (!current?.ready || !current.device) throw new Error('Bike is not connected');
  // A hung native write must not hold the single-flight navigation queue or
  // the Settings send lock across a reconnect. Cancel only this transaction.
  const transaction = `ridex-write-${++nextWrite}`;
  const mgr = manager;
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => {
      if (!current.writes.delete(cancel)) return;
      reject(new Error(link === current ? 'BLE write timed out' : 'BLE link closed'));
      try {
        void mgr?.cancelTransaction(transaction).catch(() => {});
      } catch {
        // A torn-down manager can also throw synchronously during cleanup.
      }
    };
  });
  current.writes.add(cancel);
  const deadline = setTimeout(cancel, WRITE_TIMEOUT_MS);
  let success = false;
  try {
    await Promise.race([
      current.device.writeCharacteristicWithoutResponseForService(
        BLE_SERVICE_UUID, BLE_WRITE_CHAR_UUID, bytes.toString('base64'), transaction,
      ),
      cancelled,
    ]);
    if (link !== current) throw new Error('BLE link closed');
    success = true;
    if (current.failures > 0) {
      current.failures = 0;
      emitLifecycleEvent({ type: 'writeRecovered' });
    }
  } catch (error) {
    if (link === current) {
      const message = kind === 'identity' ? 'Identity write failed'
        : error instanceof Error ? error.message : String(error);
      emitLifecycleEvent({ type: 'writeError', message, consecutiveFailures: ++current.failures });
    }
    throw error;
  } finally {
    clearTimeout(deadline);
    current.writes.delete(cancel);
    if (link === current) {
      emitLifecycleEvent(kind === 'identity'
        ? { type: 'packet', kind, success }
        : { type: 'packet', kind, payload: bytes.toString('ascii', 1, bytes.length - 1), success });
    }
  }
}

export async function writeNavPacket(
  direction: DirectionChar,
  distanceM: number,
  etaAtMs: number,
  isUturn = false,
  roundaboutExit?: number,
): Promise<void> {
  const bytes = buildNavPacket(direction, distanceM, etaAtMs, isUturn, roundaboutExit);
  return writePacket('navigation', Buffer.from(bytes));
}

/** One-shot diagnostic write, deliberately bypasses semantic mapping. */
export async function writeDiagnosticPacket(direction: string, distanceM: number, eta: number, suffix: string): Promise<string> {
  const payload = buildRawNavString(direction, distanceM, eta, suffix);
  return writeDiagnosticString(payload);
}

export async function writeDiagnosticString(input: string): Promise<string> {
  const payload = validateDiagnosticString(input);
  await writePacket('diagnostic', Buffer.from(`\n${payload}\n`, 'ascii'));
  return payload;
}

export async function writeUserPacket(name: string): Promise<void> {
  return writePacket('identity', Buffer.from(buildUserPacket(name)));
}

export type { BleLifecycleEvent, BleLifecycleListener };

export function isConnected(): boolean {
  return getConnectedDevice() !== null;
}

export function getConnectedDevice(): Device | null {
  return link?.ready ? link.device ?? null : null;
}
