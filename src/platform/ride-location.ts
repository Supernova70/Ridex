import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';
import { log } from '@/lib/log';

const TASK = 'ridex-active-ride-location-v1';
export type RideLocation = Location.LocationObject;
let receive: ((location: RideLocation) => void | Promise<void>) | null = null;
let stopping: Promise<void> = Promise.resolve();

// Must be registered at module scope, including headless task launches.
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(TASK, async ({ data, error }) => {
  if (error) { log.error('RideLocation', 'Background location task failed', error); return; }
  if (!receive) {
    // No active in-memory ride after process death. Stop rather than silently
    // running GPS forever or attaching points to another ride.
    void stopRideLocation().catch(e => log.error('RideLocation', 'Orphan task cleanup failed', e));
    return;
  }
  const handler = receive;
  for (const location of [...(data?.locations ?? [])].sort((a,b) => a.timestamp-b.timestamp)) {
    if (receive !== handler) break;
    try { await handler(location); }
    catch (error) { log.error('RideLocation', 'Location callback failed', error); }
  }
});

export async function startRideLocation(profile: 'navigation' | 'logging', handler: (location: RideLocation) => void | Promise<void>): Promise<void> {
  await stopping;
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) throw new Error('Location permission is required to record a ride');
  if (!await Location.hasServicesEnabledAsync()) throw new Error('Turn on device location to record a ride');
  if (Platform.OS === 'ios') {
    const background = await Location.requestBackgroundPermissionsAsync();
    if (!background.granted) throw new Error('Always Allow location is required for screen-off recording on iOS');
  }
  receive = handler;
  try {
    await Location.startLocationUpdatesAsync(TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: profile === 'navigation' ? 1000 : 2000,
      distanceInterval: 5,
      deferredUpdatesInterval: 0,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: {
        notificationTitle: 'RideX is recording your ride',
        notificationBody: 'GPS recording continues with the screen off. Open RideX to stop.',
        notificationColor: '#FF6B00',
        killServiceOnDestroy: true,
      },
    });
  } catch (error) {
    receive = null;
    log.error('RideLocation', 'Could not start recording service', error);
    try { await stopRideLocation(); }
    catch (cleanupError) { log.error('RideLocation', 'Partial start cleanup failed', cleanupError); }
    throw error;
  }
}
export function stopRideLocation(): Promise<void> {
  receive = null;
  stopping = stopping.catch(error => log.error('RideLocation','Previous stop failed',error)).then(async () => {
    if (await Location.hasStartedLocationUpdatesAsync(TASK)) await Location.stopLocationUpdatesAsync(TASK);
  });
  return stopping;
}
