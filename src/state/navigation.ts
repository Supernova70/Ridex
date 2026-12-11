import { create } from 'zustand';

import { directionForManeuver } from '@/ble/nav-packet';
import { log } from '@/lib/log';
import { fetchRoutes, type PlannedRoute, type RouteStep } from '@/services/routing';
import { useTelemetry } from '@/state/telemetry';

const TAG = 'NavStore';

let loadRouteSeq = 0;

export type NavStatus = 'idle' | 'loading' | 'preview' | 'active' | 'arrived' | 'error';

interface Destination {
  name: string;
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
    log.info(TAG, 'Destination set:', dest.name);
  },

  loadRoute: async (fromLat: number, fromLon: number) => {
    const { destination } = get();
    if (!destination) {
      log.warn(TAG, 'loadRoute called with no destination');
      return;
    }

    const seq = ++loadRouteSeq;
    set({ status: 'loading', errorMessage: null, routes: [], route: null });
    log.info(TAG, 'Fetching routes to', destination.name);

    const routes = await fetchRoutes(fromLat, fromLon, destination.lat, destination.lon);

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
    pushStepToTelemetry(route.steps[next]);
  },

  setSessionReady: (ready: boolean) => set({ sessionReady: ready }),

  completeArrival: () => {
    set({ status: 'arrived', sessionReady: false });
    log.info(TAG, 'Arrived at destination');
  },

  clearError: () => set({ errorMessage: null }),

  reset: () => {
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

/** Push a route step's maneuver into the telemetry store. */
export function pushStepToTelemetry(step: RouteStep | undefined): void {
  if (!step) return;
  const { route, currentStepIndex } = useNavigation.getState();
  const distanceM = Math.max(0, Math.round(step.distance));
  const remainingDurationS = route
    ? route.steps
        .slice(currentStepIndex)
        .reduce((total, routeStep) => total + Math.max(0, routeStep.duration), 0)
    : Math.max(0, step.duration);
  const etaAtMs = Date.now() + remainingDurationS * 1000;
  const { dir, uturn } = directionForManeuver(step.maneuver, distanceM);
  useTelemetry.getState().setManeuver(dir, distanceM, etaAtMs, uturn, step.roundaboutExit);
}

export function getCurrentStep(): RouteStep | null {
  const { route, currentStepIndex } = useNavigation.getState();
  if (!route || currentStepIndex >= route.steps.length) return null;
  return route.steps[currentStepIndex];
}
