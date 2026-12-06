import { startNavLoop, stopNavLoop } from '@/ble/loop';
import { log } from '@/lib/log';
import { startRecorder, stopRecorder } from '@/services/ride-recorder';
import { useNavigation, getCurrentStep, pushStepToTelemetry } from '@/state/navigation';
import { useRide } from '@/state/ride';
import { useTelemetry } from '@/state/telemetry';

const TAG = 'RideSession';

let activeStartToken = 0;
let stopPromise: Promise<void> | null = null;

export async function startRideSession(): Promise<void> {
  const nav = useNavigation.getState();
  if (!nav.route || nav.status !== 'active') {
    log.warn(TAG, 'startRideSession called without active route');
    return;
  }

  const startToken = ++activeStartToken;
  nav.setSessionReady(false);

  try {
    useRide.getState().startRide('ola');
    await startRecorder();

    if (startToken !== activeStartToken || useNavigation.getState().status !== 'active') {
      await stopRideSession({ resetNavigation: false, preserveArrival: true });
      return;
    }

    pushStepToTelemetry(getCurrentStep() ?? undefined);
    startNavLoop();
    useNavigation.getState().setSessionReady(true);
    log.info(TAG, 'Ride session started');
  } catch (error) {
    log.error(TAG, 'Failed to start ride session', error);
    await stopRideSession({ resetNavigation: false, preserveArrival: false });
    throw error;
  }
}

export async function stopRideSession(options?: {
  resetNavigation?: boolean;
  preserveArrival?: boolean;
}): Promise<void> {
  if (stopPromise) {
    await stopPromise;
    return;
  }

  const { resetNavigation = true, preserveArrival = false } = options ?? {};
  activeStartToken++;

  stopPromise = (async () => {
    stopNavLoop();
    await stopRecorder();

    try {
      await useRide.getState().stopRide();
    } catch (error) {
      log.error(TAG, 'Failed to stop ride', error);
    }

    useTelemetry.getState().reset();

    const nav = useNavigation.getState();
    if (preserveArrival) {
      nav.completeArrival();
    } else if (resetNavigation) {
      nav.stopNavigation();
    } else {
      nav.setSessionReady(false);
    }

    log.info(TAG, 'Ride session stopped');
  })();

  try {
    await stopPromise;
  } finally {
    stopPromise = null;
  }
}

export async function completeArrivalSession(): Promise<void> {
  await stopRideSession({ resetNavigation: false, preserveArrival: true });
}
