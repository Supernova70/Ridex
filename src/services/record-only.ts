import { startRecorder, stopRecorder } from '@/services/ride-recorder';
import { useRide } from '@/state/ride';
import { log } from '@/lib/log';

let operation: Promise<void> = Promise.resolve();
function enqueue(action: () => Promise<void>): Promise<void> {
  const next = operation.then(action);
  operation = next.catch(error => log.error('RecordOnly', 'Recording operation failed', error));
  return next;
}

export function startRecordOnly(): Promise<void> {
  return enqueue(async () => {
    if (useRide.getState().isRecording) return;
    // Subscribe only after the ride exists, so the first fix is not discarded.
    useRide.getState().startRide('none');
    try { await startRecorder('logging'); }
    catch (error) {
      try { await stopRecorder(); }
      finally { useRide.getState().reset(); }
      throw error;
    }
  });
}

export function stopRecordOnly(): Promise<void> {
  return enqueue(async () => {
    try { await stopRecorder(); }
    finally { await useRide.getState().stopRide(); }
  });
}
