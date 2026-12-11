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
 *   - Ensures routing always works even without internet to OLA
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
  roundaboutExit?: number;
  instruction: string;
  name: string;
  distance: number;
  duration: number;
  lat: number;
  lon: number;
}

export interface PlannedRoute {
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
      res |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += (res & 1) ? ~(res >> 1) : res >> 1;

    shift = 0;
    res = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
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
      const rawInstr = step.html_instructions ?? step.instruction ?? '';
      const instruction = stripHtml(rawInstr) || (step.name ? `Continue on ${step.name}` : 'Continue');

      // Location: Google uses start_location {lat,lng}, OSRM uses maneuver.location [lon,lat]
      const startLoc = step.start_location;
      const maneuverLoc = step.maneuver?.location;
      const lat = startLoc?.lat ?? (maneuverLoc ? maneuverLoc[1] : 0);
      const lon = startLoc?.lng ?? (maneuverLoc ? maneuverLoc[0] : 0);

      // Distance/duration: Google uses {value, text}, OSRM uses plain numbers
      const distance = step.distance?.value ?? step.distance ?? 0;
      const duration = step.duration?.value ?? step.duration ?? 0;

      // OSRM splits the direction across type="turn" and modifier="left".
      const describedExit = readRoundaboutExit(instruction.trim());
      const maneuver = typeof step.maneuver === 'string' && step.maneuver
        ? step.maneuver
        : [step.maneuver?.type, step.maneuver?.modifier].filter(Boolean).join('-') || (describedExit === undefined ? 'straight' : 'roundabout');

      const roundaboutExit = step.maneuver?.exit ?? describedExit;
      steps.push({ maneuver, roundaboutExit, instruction, name: step.name ?? '', distance, duration, lat, lon });
    }
  }

  // Duration/distance at route level: handle {value, text} or plain number
  const leg0 = legs[0] ?? {};
  const distance =
    typeof route.distance === 'number' ? route.distance
    : leg0.distance?.value ?? leg0.distance ?? 0;
  const duration =
    typeof route.duration === 'number' ? route.duration
    : leg0.duration?.value ?? leg0.duration ?? 0;

  return { distance, duration, coordinates, steps };
}

async function fetchOlaRoutes(
  fromLat: number, fromLon: number,
  toLat: number, toLon: number,
  signal: AbortSignal,
): Promise<PlannedRoute[]> {
  // OLA: coordinates as "lat,lon" (NOT lon,lat like OSRM)
  const params = new URLSearchParams({
    origin: `${fromLat},${fromLon}`,
    destination: `${toLat},${toLon}`,
    alternatives: 'true',
    mode: 'driving',
    api_key: getOlaApiKey(),
  });

  const url = `${OLA_BASE}/routing/v1/directions?${params.toString()}`;
  log.info(TAG, 'OLA route fetch:', `${fromLat},${fromLon} → ${toLat},${toLon}`);

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'X-Request-Id': uuid(), 'Content-Type': 'application/json' },
    signal,
  });

  if (!resp.ok) {
    // Log full response body so we can see exactly what OLA rejected
    const errBody = await resp.text().catch(() => '(unreadable)');
    log.error(TAG, `OLA HTTP ${resp.status}:`, errBody.slice(0, 200));
    return [];
  }

  const data = await resp.json();
  const status = (data.status ?? '').toLowerCase();
  if (status !== 'ok' && status !== 'success') {
    log.warn(TAG, 'OLA status:', data.status);
    return [];
  }

  const routes: any[] = data.routes ?? [];
  if (routes.length === 0) {
    log.warn(TAG, 'OLA returned 0 routes in response');
    return [];
  }

  // Debug: show what fields OLA actually returns so we can confirm geometry format
  const firstRouteKeys = Object.keys(routes[0]).join(', ');
  log.info(TAG, `OLA route fields: [${firstRouteKeys}]`);

  const parsed = routes.map(parseOlaRoute);
  const withCoords = parsed.filter((r) => r.coordinates.length > 0);
  log.info(TAG, `OLA: ${parsed.length} route(s) from API, ${withCoords.length} with coords`);
  return withCoords.length > 0 ? withCoords : parsed; // return even if no coords, so we get distance/duration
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
      const maneuver = [step.maneuver?.type, step.maneuver?.modifier]
        .filter(Boolean)
        .join('-') || 'straight';
      steps.push({
        maneuver,
        roundaboutExit: step.maneuver?.exit,
        instruction: step.name
          ? `${maneuver} on ${step.name}`
          : 'Continue',
        name: step.name ?? '',
        distance: step.distance ?? 0,
        duration: step.duration ?? 0,
        lat: loc?.[1] ?? 0,
        lon: loc?.[0] ?? 0,
      });
    }
  }

  return { distance: route.distance, duration: route.duration, coordinates, steps };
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

  return (data.routes as any[]).map(parseOsrmRoute);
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
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
    log.error(TAG, `Request aborted after ${TIMEOUT_MS}ms`);
  }, TIMEOUT_MS);

  try {
    // Primary — OLA Maps (India road data)
    const olaRoutes = await fetchOlaRoutes(fromLat, fromLon, toLat, toLon, controller.signal);
    clearTimeout(timer);
    if (olaRoutes.length > 0) return olaRoutes;

    // Fallback — OSRM (always available, global coverage)
    log.info(TAG, 'Falling back to OSRM');
    const osrmCtrl = new AbortController();
    const osrmTimer = setTimeout(() => osrmCtrl.abort(), TIMEOUT_MS);
    try {
      const osrmRoutes = await fetchOsrmRoutes(fromLat, fromLon, toLat, toLon, osrmCtrl.signal);
      clearTimeout(osrmTimer);
      return osrmRoutes;
    } finally {
      clearTimeout(osrmTimer);
    }
  } catch (e) {
    clearTimeout(timer);
    const isAbort = e instanceof Error && e.name === 'AbortError';
    if (!isAbort) log.error(TAG, 'fetchRoutes failed', e);

    // Last resort OSRM attempt
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
      const r = await fetchOsrmRoutes(fromLat, fromLon, toLat, toLon, ctrl.signal);
      clearTimeout(t);
      return r;
    } catch {
      return [];
    }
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
