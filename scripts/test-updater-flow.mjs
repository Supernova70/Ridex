import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { create } from 'zustand';
import * as metadata from '../src/update/github-release.ts';

let riding = false, checks = 0, downloads = 0, clears = 0;
let finishDownload;
const installed = { versionName: '0.1.3', canRequestPackageInstalls: true };
const release = { version: '0.1.4', apk: { size: 100 } };
const apk = { path: '/private/update.apk' };
const native = {
  getInstalledAppInfo: () => installed,
  isNativeUpdaterAvailable: () => true,
  clearDownloadedUpdates: async () => { clears++; },
  checkForUpdate: async () => { checks++; return { kind: 'available', installed, release }; },
  downloadAndVerifyUpdate: () => { downloads++; return new Promise((resolve, reject) => { finishDownload = { resolve, reject }; }); },
  installVerifiedUpdate: async () => { throw Error('INSTALL_FAILED_ABORTED: User rejected permissions'); },
  openInstallPermissionSettings: () => {},
};
const mocks = {
  zustand: { create },
  '@/lib/log': { log: { error() {} } },
  '@/state/ride': { useRide: { getState: () => ({ isRecording: riding }) } },
  '@/state/nav-source': { useNavSource: { getState: () => ({ isGoogleMapsRiding: false }) } },
  '@/state/navigation': { useNavigation: { getState: () => ({ status: 'idle' }) } },
  '@/update/updater': native,
};
const source = ts.transpileModule(readFileSync(new URL('../src/state/updater.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
new Function('require', 'module', 'exports', source)(name => {
  assert.ok(name in mocks, `Unexpected dependency ${name}`);
  return mocks[name];
}, module, module.exports);
const state = () => module.exports.useUpdater.getState();
await Promise.all([state().check(), state().check()]);
assert.equal(checks, 1);
assert.equal(state().status, 'available');
const pending = state().download();
await Promise.all([state().download(), state().check(), state().reset()]);
assert.equal(downloads, 1);
assert.equal(clears, 1, 'A concurrent action must not delete the active download');
finishDownload.reject(Error('Connection lost'));
await pending;
assert.equal(state().status, 'available', 'Download failure allows direct retry');
const retry = state().download();
finishDownload.resolve(apk);
await retry;
assert.equal(state().status, 'ready');
await state().install();
assert.equal(state().status, 'ready', 'Cancellation retains the verified APK for retry');
assert.equal(state().downloadedApk, apk);
assert.equal(state().errorMessage, 'Installation cancelled. Your verified update is ready to try again.');
riding = true;
await state().install();
assert.match(state().errorMessage, /End the active ride/);
await state().check();
assert.equal(checks, 1);
console.log('Updater flow passed: concurrent actions, download retry, installer cancellation, ride guards.');

// Exercise the real HTTP adapter and its native-version boundary separately.
let candidateVersion = '0.1.4', deleted = 0;
const adapterModule = { exports: {} };
const adapterSource = ts.transpileModule(readFileSync(new URL('../src/update/updater.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const nativeAdapter = {
  getInstalledAppInfo: () => installed,
  downloadAndVerify: async () => ({ ...apk, versionName: candidateVersion }),
  clearDownloadedUpdates: async () => { deleted++; },
};
new Function('require', 'module', 'exports', adapterSource)(name => {
  if (name === '../../modules/ridex-updater') return nativeAdapter;
  if (name === './github-release') return metadata;
  throw Error(`Unexpected dependency ${name}`);
}, adapterModule, adapterModule.exports);
const adapter = adapterModule.exports;
assert.equal((await adapter.downloadAndVerifyUpdate(release)).versionName, '0.1.4');
candidateVersion = '0.1.5';
await assert.rejects(adapter.downloadAndVerifyUpdate(release), /version does not match/);
assert.equal(deleted, 1, 'Mislabeled release must not leave an installable candidate');
const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async (url) => {
    assert.equal(url, 'https://api.github.com/repos/Supernova70/Ridex/releases/latest');
    return { status: 404 };
  };
  assert.equal((await adapter.checkForUpdate()).kind, 'unpublished');
  globalThis.fetch = async () => ({ status: 403, ok: false });
  await assert.rejects(adapter.checkForUpdate(), /HTTP 403/);
} finally {
  globalThis.fetch = originalFetch;
}
console.log('Updater adapter passed: release endpoint, unpublished/rate-limit responses, APK version mismatch cleanup.');
