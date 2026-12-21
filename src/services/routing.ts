/**
 * routing.ts — Route calculation via OLA Maps Directions API
 *
 * Primary: OLA Maps Directions
 *   - India road network, traffic-aware
 *   - Returns multiple route alternatives
 *   - Response: Google Directions API format (overview_polyline, legs, steps)
 *   - API: POST https://api.olamaps.io/routing/v1/directions
 *
 * Fallback: OSRM public server
 *   - Kicks in silently if OLA fails or times out
 *   - Driving mode only. Never used for the multi-stop planner.
 *
 * Architecture rule: no react/react-native imports here.
 */

import { getOlaApiKey } from '@/config/keys';
import { readRoundaboutExit } from '@/ble/nav-packet';
import { log } from '@/lib/log';

const TAG = 'Route';
const OLA_BASE = 'https://api.olamaps.io';
const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving';
const TIMEOUT_MS = 8000;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface RouteStep {
  maneuver: string;
  /** First step of a subsequent leg, even when the provider omits "depart". */
  via?: boolean;
  roundaboutExit?: number;
  instruction: string;
  name: string;
  distance: number;
  duration: number;
  lat: number;
  lon: number;
}

export interface TrafficInterval {
  start: number;
  end: number;
  level: 0 | 5 | 10 | 15;
}

// Ola Directions describes shared endpoints in decoded overview-polyline indices.
// Reject a partial or mismatched advisory rather than coloring the wrong road.
export function parseTraffic(value: unknown, pointCount: number): TrafficInterval[] | undefined {
  if (typeof value !== 'string' || !value.trim() || pointCount < 2) return;
  const intervals: TrafficInterval[] = [];
  let cursor = 0;
  for (const part of value.split('|')) {
    if (!/^\s*\d+\s*,\s*\d+\s*,\s*\d+\s*$/.test(part)) return;
    const [start, end, level] = part.split(',').map(Number);
    if (start !== cursor || end <= start || end >= pointCount) return;
    if (level !== 0 && level !== 5 && level !== 10 && level !== 15) return;
    intervals.push({ start, end, level });
    cursor = end;
  }
  return cursor === pointCount - 1 ? intervals : undefined;
}

export interface PlannedRoute {
  mode?: 'bike' | 'driving';
  provider?: 'Ola' | 'OSRM';
  traffic?: TrafficInterval[];
  distance: number;  // metres
  duration: number;  // seconds
  coordinates: [number, number][];  // [lat, lon] pairs for map polyline
  steps: RouteStep[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function uuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Strip HTML tags from OLA's html_instructions field. */
function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// Ola can send a string or an OSRM type/modifier pair. A modifier alone is
// ambiguous (e.g. "right" could qualify a merge, fork, or turn).
function routeManeuver(raw: string | { type?: unknown; modifier?: unknown } | null | undefined, describedExit?: number): string {
  const type = typeof raw === 'string' ? raw : raw?.type;
  if (typeof type !== 'string' || !type.trim()) {
    return describedExit === undefined ? 'unknown' : 'roundabout';
  }
  const modifier = typeof raw === 'string' ? undefined : raw?.modifier;
  if (modifier != null && typeof modifier !== 'string') return 'unknown';
  return modifier?.trim() ? `${type.trim()}-${modifier.trim()}` : type.trim();
}

function fallbackInstruction(maneuver: string, name?: string): string {
  if (maneuver === 'unknown') return name || 'Check route';
  const action = maneuver.replace(/[-_]/g, ' ');
  return name ? `${action} on ${name}` : action;
}

/**
 * Decode Google-style encoded polyline to [lat, lon][] array.
 * OLA Directions returns routes[].overview_polyline.points in this format.
 */
function decodePolyline(encoded: string): [number, number][] {
  const result: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let b: number;
    let shift = 0;
    let res = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      if (!Number.isInteger(b) || b < 0 || b > 63 || shift > 25) throw new Error('Invalid polyline');
      res |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += (res & 1) ? ~(res >> 1) : res >> 1;

    shift = 0;
    res = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      if (!Number.isInteger(b) || b < 0 || b > 63 || shift > 25) throw new Error('Invalid polyline');
      res |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += (res & 1) ? ~(res >> 1) : res >> 1;

    result.push([lat / 1e5, lng / 1e5]);
  }
  return result;
}

// ─── OLA Directions API ───────────────────────────────────────────────────────

function parseOlaRoute(route: any): PlannedRoute {
  let coordinates: [number, number][] = [];

  // Format A — OLA returns overview_polyline as a plain string (NOT {points:"..."} like Google)
  const encodedPoly =
    typeof route.overview_polyline === 'string'
      ? route.overview_polyline                    // OLA format ✓
      : (route.overview_polyline?.points ?? '');   // Google format fallback
  if (encodedPoly) {
    coordinates = decodePolyline(encodedPoly);
    log.info(TAG, `  polyline decoded: ${coordinates.length} pts`);
  }

  const traffic = parseTraffic(route.travel_advisory, coordinates.length);

  // Format B — OSRM/GeoJSON style: geometry.coordinates [[lon,lat], ...]
  if (coordinates.length === 0 && route.geometry?.coordinates?.length) {
    coordinates = (route.geometry.coordinates as number[][]).map(
      (c) => [c[1], c[0]] as [number, number],
    );
    log.info(TAG, `  GeoJSON decoded: ${coordinates.length} pts`);
  }

  // Format C — collect coords from individual step polylines as last resort
  if (coordinates.length === 0) {
    const legs: any[] = route.legs ?? [];
    for (const leg of legs) {
      for (const step of (leg.steps ?? [])) {
        const enc = step.polyline?.points ?? step.geometry?.coordinates;
        if (typeof enc === 'string' && enc) {
          coordinates.push(...decodePolyline(enc));
        } else if (Array.isArray(enc)) {
          coordinates.push(...(enc as number[][]).map((c) => [c[1], c[0]] as [number, number]));
        }
      }
    }
    if (coordinates.length) log.info(TAG, `  step-polylines: ${coordinates.length} pts`);
  }

  // Parse steps — handle both Google Directions and OSRM step formats
  const steps: RouteStep[] = [];
  const legs: any[] = route.legs ?? [];
  for (const leg of legs) {
    for (const step of (leg.steps ?? [])) {
      // Instruction: prefer html_instructions (Google), fall back to name (OSRM)
      const rawInstr = step.html_instructions ?? step.instructions ?? step.instruction ?? '';
      const instruction = stripHtml(rawInstr);

      // Location: Google uses start_location {lat,lng}, OSRM uses maneuver.location [lon,lat]
      const startLoc = step.start_location;
      const maneuverLoc = step.maneuver?.location;
      const lat = startLoc?.lat ?? (maneuverLoc ? maneuverLoc[1] : 0);
      const lon = startLoc?.lng ?? (maneuverLoc ? maneuverLoc[0] : 0);

      // Distance/duration: Google uses {value, text}, OSRM uses plain numbers
      const distance = step.distance?.value ?? step.distance ?? 0;
      const duration = step.duration?.value ?? step.duration ?? 0;

      const describedExit = readRoundaboutExit(instruction);
      const maneuver = routeManeuver(step.maneuver, describedExit);

      const roundaboutExit = step.maneuver?.exit ?? describedExit;
      // An arrival at a via point must not end the navigation session.
      if (leg !== legs[legs.length - 1] && /^(?:arrive|arrival|destination|finish|waypoint)(?:[-_\s](?:left|right|straight))?$/i.test(maneuver)) {
        if (distance > 0) {
          steps.push({ maneuver: 'via', instruction: 'Continue to next stop', name: '', distance, duration, lat, lon });
        }
        continue;
      }
      const via = leg !== legs[0] && step === leg.steps[0];
      steps.push({ maneuver, via, roundaboutExit, instruction: instruction || fallbackInstruction(maneuver, step.name),
        name: step.name ?? '', distance, duration, lat, lon });
    }
  }

  const total = (field: 'distance' | 'duration') => {
    const value = route[field]?.value ?? route[field];
    if (Number.isFinite(value)) return value;
    return legs.reduce((sum, leg) => {
      const n = leg[field]?.value ?? leg[field];
      return Number.isFinite(n) && n >= 0 ? sum + n : NaN;
    }, 0);
  };
  return {
    distance: total('distance'), duration: total('duration'), coordinates, steps, traffic,
    provider: 'Ola', mode: 'bike',
  };
}

export type Point = { lat: number; lon: number };

function validPoint({ lat, lon }: Point) {
  return Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lon) && Math.abs(lon) <= 180;
}

function locations(origin: Point, stops: Point[]) {
  if (!stops.length || stops.length > 5 || ![origin, ...stops].every(validPoint)) {
    throw new Error('Choose one to five valid stops.');
  }
  return [origin, ...stops].map(p => `${p.lat},${p.lon}`);
}

class RoutingError extends Error {}

// Single attempt per action. Never include a URL, provider body or fetch exception in an error.
async function olaRequest(
  endpoint: 'distanceMatrix' | 'routeOptimizer' | 'directions',
  query: Record<string, string>, signal?: AbortSignal,
) {
  const key = getOlaApiKey().trim();
  if (!key) throw new RoutingError('Add an Ola Maps key in Settings.');
  if (signal?.aborted) throw new RoutingError('Cancelled.');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel);
  const timer = setTimeout(cancel, TIMEOUT_MS);
  try {
    const params = new URLSearchParams({ ...query, mode: 'bike', api_key: key });
    const response = await fetch(`${OLA_BASE}/routing/v1/${endpoint}?${params}`, {
      method: endpoint === 'distanceMatrix' ? 'GET' : 'POST',
      headers: { 'X-Request-Id': uuid(), 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
    if (response.status === 401 || response.status === 403) throw new RoutingError('Check your Ola Maps key and API access.');
    if (response.status === 429) throw new RoutingError('Ola request limit reached. Try again later.');
    if (!response.ok) throw new RoutingError('Ola routing unavailable. Check the stops or retry later.');
    const data = await response.json();
    if (controller.signal.aborted) throw new Error();
    if (data?.status === 'PARTIAL' && endpoint === 'distanceMatrix') return data;
    if (!['OK', 'SUCCESS'].includes(String(data?.status).toUpperCase())) {
      throw new RoutingError('No bike route found. Check the stops.');
    }
    return data;
  } catch (error) {
    if (signal?.aborted) throw new RoutingError('Cancelled.');
    if (controller.signal.aborted) throw new RoutingError('Ola routing timed out.');
    if (error instanceof RoutingError) throw error;
    throw new RoutingError('Could not reach Ola Maps. Try again.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

export async function fetchMatrix(origin: Point, stops: Point[], signal?: AbortSignal):
  Promise<({ distance: number; duration: number } | null)[]> {
  const [origins, ...destinations] = locations(origin, stops);
  const data = await olaRequest('distanceMatrix', { origins, destinations: destinations.join('|') }, signal);
  const cells = data.rows?.[0]?.elements;
  if (!Array.isArray(cells) || cells.length !== stops.length) throw new Error('Incomplete distance matrix.');
  return cells.map(cell => {
    if (cell?.status !== 'OK') return null;
    const { distance, duration } = cell;
    return Number.isFinite(distance) && distance >= 0 && Number.isFinite(duration) && duration >= 0
      ? { distance, duration } : null;
  });
}

export async function optimizeStops(origin: Point, stops: Point[], signal?: AbortSignal): Promise<number[]> {
  if (stops.length < 3) throw new Error('Add at least two stops before the destination.');
  const data = await olaRequest('routeOptimizer', {
    locations: locations(origin, stops).join('|'), source: 'first', destination: 'last',
    round_trip: 'false', steps: 'false', overview: 'false',
  }, signal);
  const order = data.routes?.[0]?.waypoint_order;
  const n = stops.length;
  if (!Array.isArray(order) || order.length !== n + 1 || order[0] !== 0 || order[n] !== n ||
      new Set(order).size !== n + 1 || !order.every(i => Number.isInteger(i) && i >= 0 && i <= n)) {
    throw new Error('Ola returned an invalid stop order. Original order kept.');
  }
  return order.slice(1).map(i => i - 1);
}

async function directions(start: Point, stops: Point[], alternatives: boolean, signal?: AbortSignal): Promise<PlannedRoute[]> {
  const [origin, ...points] = locations(start, stops);
  const destination = points.pop()!;
  const data = await olaRequest('directions', {
    origin, destination, alternatives: String(alternatives), overview: 'full', traffic_metadata: 'true',
    ...(points.length ? { waypoints: points.join('|') } : {}),
  }, signal);
  if (!Array.isArray(data.routes)) return [];
  return data.routes.flatMap((route: any) => {
    try {
      if (!alternatives && (route.legs?.length !== stops.length ||
          !route.legs.every((leg: any) => leg.steps?.length))) return [];
      const parsed = parseOlaRoute(route);
      return usableRoute(parsed) ? [parsed] : [];
    } catch {
      return [];
    }
  });
}

function usableRoute(route: PlannedRoute) {
  return route.coordinates.length >= 2 && route.coordinates.every(([lat, lon]) => validPoint({ lat, lon })) &&
    Number.isFinite(route.distance) && route.distance > 0 && Number.isFinite(route.duration) && route.duration > 0 &&
    route.steps.length > 0 && route.steps.every(step => validPoint(step) && (step.lat !== 0 || step.lon !== 0)
      && Number.isFinite(step.duration) && step.duration >= 0 && Number.isFinite(step.distance) && step.distance >= 0);
}

export async function fetchStopRoute(origin: Point, stops: Point[], signal?: AbortSignal): Promise<PlannedRoute> {
  const [route] = await directions(origin, stops, false, signal);
  if (!route) {
    throw new Error('Incomplete bike route. Check your stops.');
  }
  return route;
}

// ─── OSRM fallback ────────────────────────────────────────────────────────────

function parseOsrmRoute(route: any): PlannedRoute {
  // OSRM returns GeoJSON: coordinates are [lon, lat] — swap to [lat, lon]
  const coordinates: [number, number][] = (route.geometry?.coordinates ?? []).map(
    (c: number[]) => [c[1], c[0]] as [number, number],
  );

  const steps: RouteStep[] = [];
  for (const leg of (route.legs ?? [])) {
    for (const step of (leg.steps ?? [])) {
      const loc = step.maneuver?.location;
      const maneuver = routeManeuver(step.maneuver);
      steps.push({
        maneuver,
        roundaboutExit: step.maneuver?.exit,
        instruction: fallbackInstruction(maneuver, step.name),
        name: step.name ?? '',
        distance: step.distance ?? 0,
        duration: step.duration ?? 0,
        lat: loc?.[1] ?? 0,
        lon: loc?.[0] ?? 0,
      });
    }
  }

  return { distance: route.distance, duration: route.duration, coordinates, steps, provider: 'OSRM', mode: 'driving' };
}

async function fetchOsrmRoutes(
  fromLat: number, fromLon: number,
  toLat: number, toLon: number,
  signal: AbortSignal,
): Promise<PlannedRoute[]> {
  // OSRM: coordinates as "lon,lat" pairs separated by ;
  const url =
    `${OSRM_URL}/${fromLon},${fromLat};${toLon},${toLat}` +
    `?overview=full&geometries=geojson&steps=true&alternatives=3`;

  log.info(TAG, 'OSRM fallback fetch');
  const resp = await fetch(url, { signal });

  if (!resp.ok) { log.error(TAG, 'OSRM HTTP error', resp.status); return []; }

  const data = await resp.json();
  if (!data.routes?.length) { log.warn(TAG, 'OSRM: 0 routes'); return []; }

  return (data.routes as any[]).map(parseOsrmRoute).filter(usableRoute);
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Fetch up to 3 route alternatives.
 * OLA Maps is tried first. Falls back to OSRM silently on failure.
 * Never throws — returns [] if both fail.
 */
export async function fetchRoutes(
  fromLat: number, fromLon: number,
  toLat: number, toLon: number,
): Promise<PlannedRoute[]> {
  const origin = { lat: fromLat, lon: fromLon };
  const destination = { lat: toLat, lon: toLon };
  if (!validPoint(origin) || !validPoint(destination)) return [];
  try {
    const routes = await directions(origin, [destination], true);
    if (routes.length) return routes;
  } catch {
    log.warn(TAG, 'Ola unavailable, trying OSRM');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetchOsrmRoutes(fromLat, fromLon, toLat, toLon, controller.signal);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Backward compat shim — returns first route or null. */
export async function fetchRoute(
  fromLat: number, fromLon: number,
  toLat: number, toLon: number,
): Promise<PlannedRoute | null> {
  const routes = await fetchRoutes(fromLat, fromLon, toLat, toLon);
  return routes[0] ?? null;
}
