import { requireOptionalNativeModule } from 'expo-modules-core';

export type InstalledAppInfo = {
  packageName: string;
  versionName: string;
  versionCode: number;
  signerSha256: string;
  canRequestPackageInstalls: boolean;
};

export type DownloadedApk = {
  path: string;
  sha256: string;
  size: number;
  packageName: string;
  versionName: string;
  versionCode: number;
  signerSha256: string;
};

export type InstallResult = {
  status: 'installed';
};

declare class RideXUpdaterModule {
  getInstalledAppInfo(): InstalledAppInfo;
  openInstallPermissionSettings(): void;
  downloadAndVerify(
    url: string,
    expectedSha256: string,
    expectedSize: number,
  ): Promise<DownloadedApk>;
  installVerifiedApk(path: string): Promise<InstallResult>;
  clearDownloadedUpdates(): Promise<void>;
}

export default requireOptionalNativeModule<RideXUpdaterModule>('RideXUpdater');
