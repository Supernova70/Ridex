/**
 * Android Google Maps notification adapter.
 *
 * Native details, privacy filtering, health counters and notification-removal
 * handling stay behind this module's small interface. The decoder and
 * dispatcher remain independently testable pure/in-process modules.
 */

import { resolveWireDirection } from '@/ble/nav-packet';
import { log } from '@/lib/log';
import { dispatchManeuver, MANEUVER_FRESH_MS, resetDispatchState, suspendDispatch } from './dispatcher';
import { decodeGoogleMapsNotification, type ManeuverSource } from './parser';
import { iconRecognizer } from './icon-recognizer';

const TAG = 'NavBridge.Listener';
const GMAPS_PACKAGE = 'com.google.android.apps.maps';
const REMOVAL_GRACE_MS = 5_000;

interface NativeNotificationData {
  packageName: string;
  payloadVersion?: number;
  titleSource?: string;
  category?: string;
  id: number;
  title?: string;
  text?: string;
  subText?: string;
  bigText?: string;
  summaryText?: string;
  postTime?: number;
  key?: string;
  largeIconPath?: string;
  iconHash?: string;
  iconMask?: string;
  iconMasks?: readonly string[];
  iconPresent?: boolean;
  locale?: string;
}

interface NativeNotificationRemoved {
  packageName: string;
  category?: string;
  postTime?: number;
  id?: number;
  key?: string;
}

interface NativeListenerModule {
  isNotificationPermissionGranted(): boolean;
  openNotificationListenerSettings(): void;
  setAllowedPackages(packages: string[]): void;
  startForegroundBridge?(): void;
  stopForegroundBridge?(): void;
  replayActiveNotifications?(): void;
  getGoogleMapsIconTemplates?(): Promise<unknown>;
  isListenerConnected?(): boolean;
  requestListenerRebind?(): void;
  addListener(
    event: 'onNotificationReceived',
    callback: (notification: NativeNotificationData) => void,
  ): { remove(): void };
  addListener(
    event: 'onNotificationRemoved',
    callback: (notification: NativeNotificationRemoved) => void,
  ): { remove(): void };
}

export interface BridgeHealth {
  phase: 'stopped' | 'waiting' | 'guiding' | 'rerouting' | 'unsupported' | 'stale' | 'listener-disconnected' | 'ending';
  running: boolean;
  startedAt: number;
  lastNotificationAt: number;
  lastManeuverAt: number;
  notificationCount: number;
  maneuverCount: number;
  unrecognizedCount: number;
  lastParseSource: ManeuverSource | null;
  /** Language-independent diagnostic safe to show/copy during field testing. */
  lastIconHash: string;
  lastFailureReason: string | null;
}

const EMPTY_HEALTH: BridgeHealth = {
  phase: 'stopped',
  running: false,
  startedAt: 0,
  lastNotificationAt: 0,
  lastManeuverAt: 0,
  notificationCount: 0,
  maneuverCount: 0,
  unrecognizedCount: 0,
  lastParseSource: null,
  lastIconHash: '',
  lastFailureReason: null,
};

let health: BridgeHealth = { ...EMPTY_HEALTH };
let eventSubscription: { remove(): void } | null = null;
let removalSubscription: { remove(): void } | null = null;
let removalTimer: ReturnType<typeof setTimeout> | null = null;
let lastNotificationKey = '';
let generation = 0;
let accepting = false;
let lastPostTime = 0;
let lastFailureReason = '';
let lastFailureLogAt = 0;
let removalRevision = 0;
let lastRebindAt = 0;
const timeline: {at: number; phase: BridgeHealth['phase']; reason?: string; dir?: string; distanceM?: number; etaKnown?: boolean}[] = [];
const transitions: {at:number;phase:BridgeHealth['phase'];reason?:string}[] = [];
function recordEvent(event: Omit<(typeof timeline)[number], 'at'>): void {
  const previous = transitions.at(-1);
  if (!previous || previous.phase !== event.phase || previous.reason !== event.reason) {
    if (transitions.length >= 100) transitions.shift();
    transitions.push({at:Date.now(),phase:event.phase,reason:event.reason});
  }
  if (timeline.length >= 300) timeline.shift();
  timeline.push({at:Date.now(), ...event});
}
function holdGuidance(phase: BridgeHealth['phase'], reason: string): void {
  suspendDispatch();
  if (health.phase !== phase || health.lastFailureReason !== reason) recordEvent({phase,reason});
  health = {...health,phase,lastFailureReason:reason,lastParseSource:null};
}
const diagnosticSamples: {key:string;masks:string[];reason:string|null;hasIconPayload:boolean;payloadVersion:number|null;titleSource:string;candidateResults:unknown[];fieldPresence:object;referenceCount:number}[] = [];
export function exportBridgeDiagnostics(): string {
  return JSON.stringify({version:2,health:{...health},transitions,timeline,samples:diagnosticSamples}, null, 2);
}

function getNativeModule(): NativeListenerModule | null {
  try {
    // Lazy loading keeps Expo Go, web and iOS imports from crashing the bundle.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-android-notification-listener-service');
    return (mod?.default ?? mod ?? null) as NativeListenerModule | null;
  } catch (error) {
    log.warn(TAG, 'Native notification listener is not available in this build', error);
    return null;
  }
}

function clearRemovalTimer(): void {
  removalRevision++;
  if (!removalTimer) return;
  clearTimeout(removalTimer);
  removalTimer = null;
}

function scheduleNavigationRemovedStop(notification: NativeNotificationRemoved): void {
  if (!health.running || !accepting || notification.packageName !== GMAPS_PACKAGE) return;
  if (notification.category && notification.category !== 'navigation') return;
  if (!lastNotificationKey || !notification.key || notification.key !== lastNotificationKey) return;
  if (notification.postTime && notification.postTime < lastPostTime) return;

  clearRemovalTimer();
  const session = generation;
  const revision = removalRevision;
  holdGuidance('ending', 'notification-removed');
  removalTimer = setTimeout(() => {
    removalTimer = null;
    log.info(TAG, 'Google Maps navigation notification removed; stopping bridge ride');
    import('@/state/nav-source')
      .then(({ useNavSource }) => {
        if (session === generation && revision === removalRevision && health.running) return useNavSource.getState().stopGoogleMapsRide();
      })
      .catch((error) => log.error(TAG, 'Failed to stop after notification removal', error));
  }, REMOVAL_GRACE_MS);
}

function onNotification(notification: NativeNotificationData): void {
  if (!health.running || !accepting || notification.packageName !== GMAPS_PACKAGE) return;

  if (notification.category !== 'navigation') return;
  if (notification.postTime && notification.postTime < lastPostTime) return;
  lastPostTime = notification.postTime ?? lastPostTime;
  clearRemovalTimer();
  lastNotificationKey = notification.key ?? lastNotificationKey;
  const now = Date.now();
  const observedAt = notification.payloadVersion === 2 && Number.isFinite(notification.postTime) && notification.postTime! > 0
    ? Math.min(now, notification.postTime!) : now;
  health = {
    ...health,
    lastNotificationAt: now,
    notificationCount: health.notificationCount + 1,
    lastIconHash: /^[0-9a-f]{16,64}$/i.test(notification.iconHash ?? '') ? notification.iconHash! : '',
  };
  // A queued/replayed native notification is not a fresh observation merely
  // because JS received it now. Legacy payloads did not guarantee postTime.
  if (now - observedAt >= MANEUVER_FRESH_MS) {
    holdGuidance('stale', 'notification-stale');
    return;
  }

  const decoded = decodeGoogleMapsNotification({
    payloadVersion: notification.payloadVersion,
    titleSource: notification.titleSource,
    title: notification.title,
    text: notification.text,
    subText: notification.subText,
    bigText: notification.bigText,
    summaryText: notification.summaryText,
    iconHash: notification.iconHash,
    iconMask: notification.iconMask,
    iconMasks: notification.iconMasks,
    iconPresent: notification.iconPresent,
    locale: notification.locale,
    largeIconPath: notification.largeIconPath,
  }, now);

  // Maps can name a maneuver the bike cannot display. Use the encoder's
  // fallback rather than maintaining a second list of supported directions.
  // Only a real arrival may enter the arrival lifecycle.
  const step = decoded.ok ? decoded.maneuver : null;
  const result = step && step.dir !== 'B' &&
    resolveWireDirection(step.dir, step.distanceM, step.isUturn, step.roundaboutExit) === 'B'
    ? { ok: false, reason: 'unsupported-maneuver' } as const : decoded;

  const masks = (Array.isArray(notification.iconMasks) ? notification.iconMasks : [notification.iconMask ?? '']).slice(0,2).filter(m => typeof m === 'string' && /^[0-9a-f]{576}$/i.test(m));
  const key = `${health.lastIconHash}:${result.ok ? result.maneuver.source : result.reason}`;
  if (!diagnosticSamples.some(sample => sample.key === key)) {
    if (diagnosticSamples.length >= 20) diagnosticSamples.shift();
    diagnosticSamples.push({key, masks, reason:result.ok ? null : result.reason, hasIconPayload:notification.iconPresent !== undefined,
      payloadVersion:notification.payloadVersion ?? null,
      titleSource:['extras','extras_title_big','remote_views','none'].includes(notification.titleSource ?? '') ? notification.titleSource! : 'legacy',
      candidateResults:masks.map(mask => iconRecognizer.classify(mask)),
      referenceCount:iconRecognizer.referenceCount,
      fieldPresence:{title:Boolean(notification.title),text:Boolean(notification.text),subText:Boolean(notification.subText),bigText:Boolean(notification.bigText)},
    });
  }
  if (!result.ok) {
    holdGuidance(result.reason === 'rerouting' ? 'rerouting' : 'unsupported', result.reason);
    health = { ...health, unrecognizedCount: health.unrecognizedCount + 1, lastParseSource: null, lastFailureReason: result.reason };
    // Do not log street names, destinations or raw notification content.
    if (result.reason !== lastFailureReason || now - lastFailureLogAt >= 30_000) {
      lastFailureReason = result.reason;
      lastFailureLogAt = now;
      log.warn(TAG, `Google Maps notification ignored (${result.reason})`, {
        hasIconHash: Boolean(notification.iconHash),
        hasLargeIcon: Boolean(notification.largeIconPath),
      });
    }
    return;
  }

  lastFailureReason = '';
  health = {
    ...health,
    phase: 'guiding',
    lastManeuverAt: observedAt,
    lastFailureReason: null,
    maneuverCount: health.maneuverCount + 1,
    lastParseSource: result.maneuver.source,
  };
  recordEvent({phase:'guiding',dir:result.maneuver.dir,distanceM:result.maneuver.distanceM,etaKnown:result.maneuver.etaAtMs !== undefined});

  // Development capture contains only non-location diagnostics. The icon is in
  // app-private storage and the hash lets us populate icon-hashes.ts tomorrow.
  log.debug(TAG, 'Maneuver decoded', {
    dir: result.maneuver.dir,
    distanceM: result.maneuver.distanceM,
    source: result.maneuver.source,
    iconHash: notification.iconHash ?? '',
    largeIconPath: notification.largeIconPath ?? '',
  });

  dispatchManeuver({...result.maneuver, observedAtMs:observedAt});
}

export async function startBridge(): Promise<void> {
  if (health.running) return;

  const native = getNativeModule();
  if (!native) throw new Error('Google Maps notification bridge is unavailable in this build');
  if (!native.isNotificationPermissionGranted()) {
    throw new Error('Android notification access is not granted');
  }

  try {
    native.setAllowedPackages([GMAPS_PACKAGE]);
    resetDispatchState();
    iconRecognizer.reset();
    clearRemovalTimer();
    lastNotificationKey = '';
    lastPostTime = 0;
    generation++;
    accepting = false;
    diagnosticSamples.length = 0;
    timeline.length = 0;
    transitions.length = 0;
    lastRebindAt = 0;
    health = { ...EMPTY_HEALTH, phase:'waiting', running: true, startedAt: Date.now() };
    recordEvent({phase:'waiting'});

    const session = generation;
    eventSubscription = native.addListener('onNotificationReceived', notification => {
      if (session === generation) onNotification(notification);
    });
    // Older installed APKs may not yet expose the removal event. The call is
    // guarded so the bridge can still run until the new native build is installed.
    try {
      removalSubscription = native.addListener('onNotificationRemoved', notification => {
        if (session === generation) scheduleNavigationRemovedStop(notification);
      });
    } catch (error) {
      log.warn(TAG, 'Notification-removal event unavailable in this build', error);
      removalSubscription = null;
    }

    native.startForegroundBridge?.();
    iconRecognizer.installReferences([]);
    if (native.getGoogleMapsIconTemplates) {
      try {
        const references = await native.getGoogleMapsIconTemplates();
        if (session !== generation || !health.running) return;
        const count = iconRecognizer.installReferences(references);
        log.info(TAG, `Installed Maps reference masks loaded: ${count}`);
      } catch (error) { log.warn(TAG, 'Using bundled references; installed Maps glyphs unavailable', error); }
    }
    log.info(TAG, 'Google Maps notification bridge started');
  } catch (error) {
    stopBridge();
    log.error(TAG, 'Failed to start bridge', error);
    throw error;
  }
}

/** Recorder and ride state must be ready before a maneuver can start BLE. */
export function activateBridge(): void {
  if (!health.running) return;
  accepting = true;
  try { getNativeModule()?.replayActiveNotifications?.(); } catch (error) {
    log.warn(TAG, 'Unable to replay active navigation notification', error);
  }
}

export function stopBridge(): void {
  const native = getNativeModule();
  generation++;
  accepting = false;
  clearRemovalTimer();

  for (const cleanup of [
    () => eventSubscription?.remove(),
    () => removalSubscription?.remove(),
    () => native?.stopForegroundBridge?.(),
  ]) {
    try { cleanup(); } catch (error) {
      log.error(TAG, 'Failed to stop bridge resource', error);
    }
  }
  eventSubscription = null;
  removalSubscription = null;
  lastNotificationKey = '';
  lastPostTime = 0;
  lastFailureReason = '';
  lastFailureLogAt = 0;
  suspendDispatch();
  recordEvent({phase:'stopped'});
  health = { ...health, phase:'stopped', running:false };

  log.info(TAG, 'Google Maps notification bridge stopped');
}

export function isBridgeRunning(): boolean {
  return health.running;
}

export function getBridgeHealth(): BridgeHealth {
  return { ...health };
}

/** Called by the ride watchdog, independently of the screen. Permission != connection. */
export function checkBridgeHealth(now = Date.now()): void {
  if (!health.running || !accepting) return;
  const native = getNativeModule();
  if (native?.isListenerConnected && !native.isListenerConnected()) {
    holdGuidance('listener-disconnected', 'listener-disconnected');
    if (!lastRebindAt || now - lastRebindAt >= 30_000) {
      lastRebindAt = now;
      native.requestListenerRebind?.();
    }
    return;
  }
  if (health.phase === 'guiding' && now - health.lastManeuverAt >= MANEUVER_FRESH_MS) {
    holdGuidance('stale', 'notification-stale');
  }
}

/** Compatibility helper. A valid maneuver, not merely any Maps event, counts. */
export function getLastEventAt(): number {
  return health.lastManeuverAt;
}

export function getNotificationPermissionStatus(): boolean {
  const native = getNativeModule();
  if (!native) return false;
  try {
    return native.isNotificationPermissionGranted();
  } catch (error) {
    log.warn(TAG, 'Failed to read notification permission status', error);
    return false;
  }
}

export function openNotificationSettings(): void {
  const native = getNativeModule();
  if (!native) {
    log.warn(TAG, 'Native module unavailable; cannot open notification settings');
    return;
  }
  try {
    native.openNotificationListenerSettings();
  } catch (error) {
    log.error(TAG, 'Failed to open notification settings', error);
  }
}

export function isNativeBridgeAvailable(): boolean {
  return getNativeModule() !== null;
}
