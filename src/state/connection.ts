import { create } from 'zustand';

import { log } from '@/lib/log';
import * as ble from '@/ble/client';
import type { BleDevice, ConnectionStatus, DirectionChar } from '@/ble/types';
import type { BleLifecycleEvent } from '@/ble/client';

const TAG = 'ConnectionStore';
const WRITE_FAILURE_THRESHOLD = 5;

type ConnectionStoreState = {
  status: ConnectionStatus;
  deviceName: string | null;
  deviceId: string | null;
  rssi: number | null;
  isVirtual: boolean;
  devices: BleDevice[];
  scanError: string | null;
  writeDegraded: boolean;
  setVirtual: (virtual: boolean) => void;
  startScan: () => void;
  stopScan: () => void;
  connect: (deviceId: string) => Promise<void>;
  disconnect: () => Promise<void>;
  sendTestPacket: () => Promise<void>;
  sendDirectionTest: (direction: DirectionChar, distanceM: number, isUturn?: boolean) => Promise<void>;
};

type DeviceMap = Map<string, BleDevice>;

const scanDevices: DeviceMap = new Map();
let lifecycleSubscribed = false;

function toSortedDevices(devices: DeviceMap) {
  return Array.from(devices.values()).sort((a, b) => {
    const heroDiff = Number(b.isHero) - Number(a.isHero);
    if (heroDiff !== 0) return heroDiff;

    const rssiA = a.rssi ?? -Infinity;
    const rssiB = b.rssi ?? -Infinity;
    if (rssiA !== rssiB) return rssiB - rssiA;

    return a.name.localeCompare(b.name);
  });
}

function resetConnectionState() {
  scanDevices.clear();
  return {
    status: 'idle' as ConnectionStatus,
    deviceName: null,
    deviceId: null,
    rssi: null,
    devices: [],
    scanError: null,
    writeDegraded: false,
  };
}

function upsertScannedDevice(device: BleDevice, set: (partial: Partial<ConnectionStoreState>) => void) {
  const previous = scanDevices.get(device.id);
  const changed =
    !previous ||
    previous.name !== device.name ||
    previous.rssi !== device.rssi ||
    previous.isHero !== device.isHero;

  if (!changed) return;

  scanDevices.set(device.id, device);
  set({ devices: toSortedDevices(scanDevices) });
}

function ensureLifecycleSubscription(set: (partial: Partial<ConnectionStoreState>) => void) {
  if (lifecycleSubscribed) return;
  lifecycleSubscribed = true;

  ble.subscribeToLifecycle((event: BleLifecycleEvent) => {
    // A late scan/disconnect callback from the real radio must not tear down
    // the virtual connection used for bridge field testing.
    if (useConnection.getState().isVirtual) return;
    switch (event.type) {
      case 'scanStarted': {
        scanDevices.clear();
        set({ status: 'scanning', devices: [], scanError: null });
        return;
      }
      case 'scanStopped': {
        const { deviceId, isVirtual, status } = useConnection.getState();
        set({ status: deviceId && !isVirtual ? status : 'idle' });
        return;
      }
      case 'deviceDiscovered': {
        upsertScannedDevice(event.device, set);
        return;
      }
      case 'connectStarted': {
        set({ status: 'connecting', scanError: null });
        return;
      }
      case 'connected': {
        scanDevices.clear();
        set({
          status: 'connected',
          deviceName: event.device.name ?? event.device.localName ?? 'Unknown',
          deviceId: event.device.id,
          rssi: event.device.rssi ?? null,
          devices: [],
          scanError: null,
          writeDegraded: false,
        });
        return;
      }
      case 'connectError': {
        set({ status: 'error', scanError: event.message });
        return;
      }
      case 'disconnecting': {
        set({ status: 'disconnecting' });
        return;
      }
      case 'disconnected': {
        scanDevices.clear();
        set({
          status: event.unexpected ? 'idle' : 'disconnected',
          deviceName: null,
          deviceId: null,
          rssi: null,
          devices: [],
          scanError: null,
          writeDegraded: false,
        });
        return;
      }
      case 'writeError': {
        log.warn(TAG, 'BLE write error', event.message);
        if (event.consecutiveFailures >= WRITE_FAILURE_THRESHOLD && !useConnection.getState().writeDegraded) {
          set({ writeDegraded: true });
        }
        return;
      }
      case 'writeRecovered': {
        if (useConnection.getState().writeDegraded) {
          set({ writeDegraded: false });
        }
        return;
      }
    }
  });
}

export const useConnection = create<ConnectionStoreState>((set, get) => {
  ensureLifecycleSubscription(set);

  return {
    status: 'idle',
    deviceName: null,
    deviceId: null,
    rssi: null,
    isVirtual: false,
    devices: [],
    scanError: null,
    writeDegraded: false,

    setVirtual: (virtual: boolean) => {
      if (virtual) {
        scanDevices.clear();
        set({
          isVirtual: true,
          status: 'connected',
          deviceName: 'VIRTUAL BIKE',
          deviceId: 'virtual',
          rssi: -30,
          devices: [],
          scanError: null,
          writeDegraded: false,
        });
        void ble.stopScan();
        ble.disconnect().catch(error => log.warn(TAG, 'Real connection cleanup failed in virtual mode', error));
        log.info(TAG, 'Switched to virtual mode');
        return;
      }

      set({
        ...resetConnectionState(),
        isVirtual: false,
      });
      log.info(TAG, 'Switched to real mode');
    },

    startScan: () => {
      const { isVirtual } = get();
      if (isVirtual) return;

      void ble.startScan(
        (device) => {
          if (get().isVirtual) return;
          upsertScannedDevice(device, set);
        },
        (error) => {
          if (get().isVirtual) return;
          set({ scanError: error, status: 'idle' });
        },
      );
    },

    stopScan: () => {
      ble.stopScan();
    },

    connect: async (deviceId: string) => {
      const { isVirtual } = get();
      if (isVirtual) return;

      try {
        await ble.connectToDevice(deviceId);
        log.info(TAG, 'Connected to device', deviceId);
      } catch (e) {
        log.error(TAG, 'Connect failed', e);
      }
    },

    disconnect: async () => {
      const { isVirtual } = get();
      if (isVirtual) {
        set({
          ...resetConnectionState(),
          isVirtual: false,
        });
        return;
      }

      try {
        await ble.disconnect();
      } catch (e) {
        log.error(TAG, 'Disconnect error', e);
      }
    },

    sendTestPacket: async () => {
      await get().sendDirectionTest('i', 30, false);
    },

    sendDirectionTest: async (direction, distanceM, isUturn = false) => {
      const { isVirtual, status } = get();
      if (status !== 'connected') return;

      if (isVirtual) {
        log.info(TAG, `[VIRTUAL] Would send: ${direction}, ${distanceM} m, ETA +10 min`);
        return;
      }

      try {
        await ble.writeNavPacket(direction, distanceM, Date.now() + 10 * 60_000, isUturn);
        log.info(TAG, `Direction test sent: ${direction}, ${distanceM} m`);
      } catch (e) {
        log.error(TAG, 'Direction test failed', e);
        throw e;
      }
    },
  };
});
