import NativeUpdater, {
  type DownloadedApk,
  type InstalledAppInfo,
} from '../../modules/ridex-updater';

import { compareVersions, parseGithubRelease, UPDATE_REPOSITORY, type UpdateRelease } from './github-release';

const API_VERSION = '2022-11-28';
const REQUEST_TIMEOUT_MS = 15_000;

export type UpdateCheckResult =
  | { kind: 'available'; installed: InstalledAppInfo; release: UpdateRelease }
  | { kind: 'current'; installed: InstalledAppInfo; release: UpdateRelease }
  | { kind: 'unpublished'; installed: InstalledAppInfo };

export function isNativeUpdaterAvailable(): boolean {
  return NativeUpdater !== null;
}

export function getInstalledAppInfo(): InstalledAppInfo | null {
  return NativeUpdater?.getInstalledAppInfo() ?? null;
}

export async function checkForUpdate(): Promise<UpdateCheckResult> {
  if (!NativeUpdater) throw new Error('Updater needs a new RideX Android build');
  const installed = NativeUpdater.getInstalledAppInfo();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const endpoint = `https://api.github.com/repos/${UPDATE_REPOSITORY.owner}/${UPDATE_REPOSITORY.repo}/releases/latest`;
  try {
    const response = await fetch(endpoint, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': API_VERSION,
      },
      signal: controller.signal,
    });
    if (response.status === 404) return { kind: 'unpublished', installed };
    if (!response.ok) throw new Error(`GitHub update check failed (HTTP ${response.status})`);
    const release = parseGithubRelease(await response.json());
    return compareVersions(release.version, installed.versionName) > 0
      ? { kind: 'available', installed, release }
      : { kind: 'current', installed, release };
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadAndVerifyUpdate(release: UpdateRelease): Promise<DownloadedApk> {
  if (!NativeUpdater) throw new Error('Updater needs a new RideX Android build');
  const apk = await NativeUpdater.downloadAndVerify(release.apk.url, release.apk.sha256, release.apk.size);
  if (apk.versionName !== release.version) {
    await NativeUpdater.clearDownloadedUpdates();
    throw new Error('Downloaded APK version does not match the release. Check for updates again.');
  }
  return apk;
}

export async function installVerifiedUpdate(apk: DownloadedApk): Promise<void> {
  if (!NativeUpdater) throw new Error('Updater needs a new RideX Android build');
  await NativeUpdater.installVerifiedApk(apk.path);
}

export function openInstallPermissionSettings(): void {
  if (!NativeUpdater) throw new Error('Updater needs a new RideX Android build');
  NativeUpdater.openInstallPermissionSettings();
}

export async function clearDownloadedUpdates(): Promise<void> {
  await NativeUpdater?.clearDownloadedUpdates();
}
