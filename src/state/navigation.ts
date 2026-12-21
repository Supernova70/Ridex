import { create } from 'zustand';

import { directionForManeuver } from '@/ble/nav-packet';
import { log } from '@/lib/log';
import { validPoint } from '@/services/place-ranking';
import { fetchRoutes, fetchStopRoute, type PlannedRoute, type RouteStep } from '@/services/routing';
import { useTelemetry } from '@/state/telemetry';

const TAG = 'NavStore';

let loadRouteSeq = 0;
let stopRequest: AbortController | undefined;

export type NavStatus = 'idle' | 'loading' | 'preview' | 'active' | 'arrived' | 'error';

interface Destination {
  waypoints?: { name: string; lat: number; lon: number }[];
  name: string;
  pendingPin?: boolean;
  lat: number;
  lon: number;
}

interface NavigationState {
  status: NavStatus;
  destination: Destination | null;
  /** All route alternatives returned by OLA — up to 3. */
  routes: PlannedRoute[];
  /** Active route — shortcut to routes[selectedRouteIndex]. */
  route: PlannedRoute | null;
  selectedRouteIndex: number;
  /** Segment being traveled. Its end is the next step's maneuver location. */
  currentStepIndex: number;
  errorMessage: string | null;
  sessionReady: boolean;

  setDestination: (dest: Destination) => void;
  loadRoute: (fromLat: number, fromLon: number) => Promise<void>;
  /** Switch to a different alternative — instant, no network call. */
  selectRoute: (index: number) => void;
  startNavigation: () => void;
  stopNavigation: () => void;
  advanceStep: () => void;
  setSessionReady: (ready: boolean) => void;
  completeArrival: () => void;
  clearError: () => void;
  reset: () => void;
}

export const useNavigation = create<NavigationState>((set, get) => ({
  status: 'idle',
  destination: null,
  routes: [],
  route: null,
  selectedRouteIndex: 0,
  currentStepIndex: 0,
  errorMessage: null,
  sessionReady: false,

  setDestination: (dest: Destination) => {
    if (dest.name !== '__PIN_DROP__' && !validPoint(dest)) return;
    if (dest.waypoints && (dest.waypoints.length > 4 || !dest.waypoints.every(validPoint))) return;
    stopRequest?.abort();
    loadRouteSeq++;
    set({
      destination: dest,
      status: 'idle',
      routes: [],
      route: null,
      selectedRouteIndex: 0,
      currentStepIndex: 0,
      errorMessage: null,
      sessionReady: false,
    });
    log.info(TAG, 'Destination set');
  },

  loadRoute: async (fromLat: number, fromLon: number) => {
    const { destination } = get();
    if (!destination || destination.pendingPin || destination.name === '__PIN_DROP__') {
      log.warn(TAG, 'loadRoute called with no destination');
      return;
    }

    if (!validPoint({ lat: fromLat, lon: fromLon })) {
      set({ status: 'error', errorMessage: 'No valid starting location.' });
      return;
    }
    const seq = ++loadRouteSeq;
    set({ status: 'loading', errorMessage: null, routes: [], route: null });
    log.info(TAG, 'Fetching routes');

    let routes: PlannedRoute[];
    try {
      if (destination.waypoints?.length) {
        stopRequest?.abort();
        stopRequest = new AbortController();
        routes = [await fetchStopRoute({ lat: fromLat, lon: fromLon },
          [...destination.waypoints, destination], stopRequest.signal)];
      } else {
        routes = await fetchRoutes(fromLat, fromLon, destination.lat, destination.lon);
      }
    } catch (error) {
      if (seq === loadRouteSeq) set({ status: 'error', errorMessage:
        error instanceof Error ? error.message : 'Could not plan this route.' });
      return;
    }

    if (seq !== loadRouteSeq) return;

    if (routes.length === 0) {
      set({
        status: 'error',
        errorMessage: 'Could not find a route. Check your connection or try again.',
      });
      log.warn(TAG, 'No routes returned');
      return;
    }

    set({
      routes,
      route: routes[0],
      selectedRouteIndex: 0,
      status: 'preview',
      currentStepIndex: 0,
    });
    log.info(
      TAG,
      `${routes.length} route(s) loaded. Fastest: ${(routes[0].distance / 1000).toFixed(1)} km,`,
      `${Math.round(routes[0].duration / 60)} min`,
    );
  },

  selectRoute: (index: number) => {
    const { routes } = get();
    if (index < 0 || index >= routes.length) return;
    set({ selectedRouteIndex: index, route: routes[index] });
    log.info(TAG, `Switched to route ${index + 1}`);
  },

  startNavigation: () => {
    const { route } = get();
    if (!route) return;

    set({ status: 'active', currentStepIndex: 0, sessionReady: false, errorMessage: null });
    log.info(TAG, 'Navigation started');
  },

  stopNavigation: () => {
    stopRequest?.abort();
    loadRouteSeq++;
    set({
      status: 'idle',
      routes: [],
      route: null,
      destination: null,
      selectedRouteIndex: 0,
      currentStepIndex: 0,
      errorMessage: null,
      sessionReady: false,
    });
    log.info(TAG, 'Navigation stopped');
  },

  advanceStep: () => {
    const { route, currentStepIndex } = get();
    if (!route) return;

    const next = currentStepIndex + 1;
    if (next >= route.steps.length) {
      set({ status: 'arrived', sessionReady: false });
      log.info(TAG, 'Arrived at destination');
      return;
    }

    set({ currentStepIndex: next });
    pushStepToTelemetry(getGuidanceStep(route, next) ?? undefined);
  },

  setSessionReady: (ready: boolean) => set({ sessionReady: ready }),

  completeArrival: () => {
    set({ status: 'arrived', sessionReady: false });
    log.info(TAG, 'Arrived at destination');
  },

  clearError: () => set({ errorMessage: null }),

  reset: () => {
    stopRequest?.abort();
    loadRouteSeq++;
    set({
      status: 'idle',
      destination: null,
      routes: [],
      route: null,
      selectedRouteIndex: 0,
      currentStepIndex: 0,
      errorMessage: null,
      sessionReady: false,
    });
  },
}));

/** Provider maneuvers occur at step start; distance/duration describe the road after it. */
export function getGuidanceStep(route: PlannedRoute, index: number): RouteStep | null {
  const segment = route.steps[index];
  if (!segment) return null;
  const target = route.steps[index + 1];
  if (!target) {
    if (directionForManeuver(segment.maneuver, 0).dir === 'B') return { ...segment, distance: 0 };
    // Some routes omit an arrival step. Never repeat the turn already passed.
    return { ...segment, maneuver: 'unknown', roundaboutExit: undefined, instruction: 'Follow route to destination' };
  }

  const step = { ...target, distance: segment.distance, duration: segment.duration };
  // An intermediate leg's departure is a stop, not a straight arrow. Don't
  // announce arrival until the rider actually reaches the final coordinate.
  const arrival = directionForManeuver(target.maneuver, 0).dir === 'B';
  if (arrival && index + 2 === route.steps.length) {
    return { ...step, maneuver: 'destination-ahead', instruction: 'Continue to destination' };
  }
  if (target.via || arrival || /^(?:depart|via)(?:$|[-_\s])/i.test(target.maneuver)) {
    return { ...step, maneuver: 'via', roundaboutExit: undefined, instruction: 'Continue to next stop' };
  }
  return step;
}

/** GPS ticks preserve the session ETA and publish just the final matched step. */
export function applyRouteProgress(index: number, distance: number): void {
  const { route, currentStepIndex, status, sessionReady } = useNavigation.getState();
  if (!route || status !== 'active' || !sessionReady || index < currentStepIndex) return;
  const step = getGuidanceStep(route, index);
  if (!step) return;
  if (index !== currentStepIndex) useNavigation.setState({ currentStepIndex: index });
  const arrival = directionForManeuver(step.maneuver, 0).dir === 'B';
  publishManeuver(step, arrival ? 0 : distance, useTelemetry.getState().currentEtaAtMs);
}

function publishManeuver(step: RouteStep, distance: number, etaAtMs: number | null): void {
  const distanceM = Math.max(0, Math.round(distance));
  const { dir, uturn } = directionForManeuver(step.maneuver, distanceM);
  useTelemetry.getState().setManeuver(dir, distanceM, etaAtMs, uturn, step.roundaboutExit);
}

/** Push a route step's maneuver into the telemetry store. */
export function pushStepToTelemetry(step: RouteStep | undefined): void {
  if (!step) return;
  const { route, currentStepIndex } = useNavigation.getState();
  const remainingDurationS = route
    ? route.steps
        .slice(currentStepIndex)
        .reduce((total, routeStep) => total + Math.max(0, routeStep.duration), 0)
    : Math.max(0, step.duration);
  const etaAtMs = Date.now() + remainingDurationS * 1000;
  publishManeuver(step, step.distance, etaAtMs);
}

export function getCurrentStep(): RouteStep | null {
  const { route, currentStepIndex } = useNavigation.getState();
  return route ? getGuidanceStep(route, currentStepIndex) : null;
}
