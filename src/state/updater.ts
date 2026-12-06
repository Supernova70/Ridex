import { create } from 'zustand';

import type { DownloadedApk } from '../../modules/ridex-updater';

import { log } from '@/lib/log';
import { useNavigation } from '@/state/navigation';
import { useNavSource } from '@/state/nav-source';
import { useRide } from '@/state/ride';
import {
  checkForUpdate,
  clearDownloadedUpdates,
  downloadAndVerifyUpdate,
  getInstalledAppInfo,
  installVerifiedUpdate,
  isNativeUpdaterAvailable,
  openInstallPermissionSettings,
} from '@/update/updater';
import type { UpdateRelease } from '@/update/github-release';

const TAG = 'Updater';

function isBusy(status: UpdaterStatus): boolean {
  return status === 'checking' || status === 'downloading' || status === 'installing';
}

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'unpublished'
  | 'error';

interface UpdaterState {
  status: UpdaterStatus;
  currentVersion: string;
  canInstallUnknownApps: boolean;
  release: UpdateRelease | null;
  downloadedApk: DownloadedApk | null;
  errorMessage: string | null;
  check: () => Promise<void>;
  download: () => Promise<void>;
  install: () => Promise<void>;
  openPermissionSettings: () => void;
  refreshInstalledInfo: () => void;
  reset: () => Promise<void>;
}

function updateBlockedByRide(): boolean {
  return (
    useRide.getState().isRecording ||
    useNavSource.getState().isGoogleMapsRiding ||
    useNavigation.getState().status === 'active'
  );
}

function messageFrom(error: unknown): string {
  if (error instanceof Error) {
    if (error.message.includes('INSTALL_FAILED_ABORTED')) {
      return 'Installation cancelled. Your verified update is ready to try again.';
    }
    if (error.name === 'AbortError') return 'Update check timed out. Try again on a stable connection.';
    return error.message;
  }
  return 'The update operation failed.';
}

const initialInfo = getInstalledAppInfo();

export const useUpdater = create<UpdaterState>((set, get) => ({
  status: 'idle',
  currentVersion: initialInfo?.versionName ?? '0.1.1',
  canInstallUnknownApps: initialInfo?.canRequestPackageInstalls ?? false,
  release: null,
  downloadedApk: null,
  errorMessage: isNativeUpdaterAvailable() ? null : 'Install a new RideX build to enable updates.',

  refreshInstalledInfo: () => {
    const info = getInstalledAppInfo();
    if (info) {
      set({
        currentVersion: info.versionName,
        canInstallUnknownApps: info.canRequestPackageInstalls,
      });
    }
  },

  check: async () => {
    if (isBusy(get().status)) return;
    if (updateBlockedByRide()) {
      set({ status: 'error', errorMessage: 'End the active ride before checking for updates.' });
      return;
    }
    set({ status: 'checking', errorMessage: null, release: null, downloadedApk: null });
    try {
      await clearDownloadedUpdates();
      const result = await checkForUpdate();
      if (result.kind === 'unpublished') {
        set({
          status: 'unpublished',
          currentVersion: result.installed.versionName,
          canInstallUnknownApps: result.installed.canRequestPackageInstalls,
        });
      } else {
        set({
          status: result.kind,
          currentVersion: result.installed.versionName,
          canInstallUnknownApps: result.installed.canRequestPackageInstalls,
          release: result.release,
        });
      }
    } catch (error) {
      log.error(TAG, 'Update check failed', error);
      set({ status: 'error', errorMessage: messageFrom(error) });
    }
  },

  download: async () => {
    if (isBusy(get().status)) return;
    const release = get().release;
    if (!release || get().status !== 'available') return;
    if (updateBlockedByRide()) {
      set({ status: 'error', errorMessage: 'End the active ride before downloading an update.' });
      return;
    }
    set({ status: 'downloading', errorMessage: null });
    try {
      const downloadedApk = await downloadAndVerifyUpdate(release);
      set({ status: 'ready', downloadedApk });
    } catch (error) {
      log.error(TAG, 'Secure update download failed', error);
      set({ status: 'available', errorMessage: messageFrom(error), downloadedApk: null });
    }
  },

  install: async () => {
    if (isBusy(get().status)) return;
    const apk = get().downloadedApk;
    if (!apk) return;
    if (updateBlockedByRide()) {
      set({ status: 'error', errorMessage: 'End the active ride before installing an update.' });
      return;
    }
    set({ status: 'installing', errorMessage: null });
    try {
      await installVerifiedUpdate(apk);
      set({ status: 'idle', downloadedApk: null, release: null });
    } catch (error) {
      log.error(TAG, 'Update install failed', error);
      const message = messageFrom(error);
      set({
        status: 'ready',
        errorMessage: message,
      });
    }
  },

  openPermissionSettings: () => {
    try {
      openInstallPermissionSettings();
    } catch (error) {
      log.error(TAG, 'Could not open install permission settings', error);
      set({ status: 'error', errorMessage: messageFrom(error) });
    }
  },

  reset: async () => {
    if (isBusy(get().status)) return;
    set({ status: 'checking' });
    try {
      await clearDownloadedUpdates();
    } catch (error) {
      log.error(TAG, 'Could not clean downloaded updates', error);
    }
    set({ status: 'idle', release: null, downloadedApk: null, errorMessage: null });
  },
}));
