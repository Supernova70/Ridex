import { kilometres, rankPlaces, shouldBiasLocally, validPoint, type Point, type Candidate } from './place-ranking';
import { getOlaApiKey } from '@/config/keys';
import { log } from '@/lib/log';

const TAG = 'Geocode';
const OLA_BASE = 'https://api.olamaps.io';
const PHOTON_URL = 'https://photon.komoot.io/api/';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Simple UUID v4 for X-Request-Id header (OLA requires this). */
function uuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const OLA_HEADERS = () => ({
  'X-Request-Id': uuid(),
  'Content-Type': 'application/json',
});

// ─── OLA Reverse Geocoding ────────────────────────────────────────────────────

/**
 * Convert a lat/lon into a human-readable address string.
 * Used when the user long-presses the map to drop a pin.
 * Returns a short address like "Alkapuri, Vadodara, Gujarat 390007"
 * or an empty string on failure.
 */
export async function reverseGeocode(lat: number, lon: number): Promise<string> {
  const key = getOlaApiKey().trim();
  if (!key || !validPoint({ lat, lon }) || Date.now() < cooldownUntil) return '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const url =
      `${OLA_BASE}/places/v1/reverse-geocode` +
      `?latlng=${lat},${lon}&api_key=${encodeURIComponent(key)}`;

    const resp = await fetch(url, { headers: OLA_HEADERS(), signal: controller.signal });

    if (!resp.ok) {
      log.error(TAG, 'OLA reverse geocode HTTP error', resp.status);
      return '';
    }

    const data = await resp.json();

    if (data.status !== 'ok' && data.status !== 'OK') {
      log.warn(TAG, 'OLA reverse geocode status:', data.status);
      return '';
    }

    const results: any[] = data.results ?? [];
    if (results.length === 0) return '';

    // First result is the most specific. Use formatted_address.
    return results[0].formatted_address ?? '';
  } catch {
    log.error(TAG, 'Reverse geocode failed');
    return '';
  } finally {
    clearTimeout(timer);
  }
}


// One explicit pin lookup. Never send a ride trace or poll while riding.
export async function roadAtPin(point: Point, signal: AbortSignal) {
  const key = getOlaApiKey().trim();
  if (!key || signal.aborted || !validPoint(point)) return;
  const params = new URLSearchParams({
    points: point.lat + ',' + point.lon, snapStrategy: 'nearestroad', api_key: key,
  });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel);
  const timer = setTimeout(cancel, 9000);
  try {
    const response = await fetch(OLA_BASE + '/routing/v1/speedLimits?' + params,
      { headers: OLA_HEADERS(), signal: controller.signal });
    if (!response.ok) return;
    const data = await response.json();
    if (controller.signal.aborted || !['SUCCESS', 'PARTIAL'].includes(data?.status)) return;
    const location = data.snappedPoints?.find((p: any) => p?.originalIndex === 0)?.location;
    const road = { lat: location?.latitude, lon: location?.longitude };
    if (!validPoint(road)) return;
    const metres = Math.round(1000 * kilometres(point, road));
    if (metres > 200) return;
    const speed = data.speedLimits?.find((p: any) => p?.originalIndex === 0)?.speedLimit;
    return { road, metres, speed: Number.isInteger(speed) && speed > 0 && speed <= 150 ? speed as number : undefined };
  } catch {
    return;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

export interface Fix extends Point {
  timestamp: number;
  accuracy: number | null;
}

export function freshOrigin(fix?: Fix, now = Date.now()): Point | undefined {
  if (!fix || !validPoint(fix) || fix.accuracy == null || !(fix.accuracy >= 0 && fix.accuracy <= 1000)) return;
  const age = now - fix.timestamp;
  if (age >= 0 && age <= 300000) return { lat: fix.lat, lon: fix.lon };
}

const schemaError = 'Unexpected place data. Try another search.';
const cooldownError = 'Ola search limit reached. Please wait before retrying.';
let cooldownUntil = 0;
type Endpoint = 'autocomplete' | 'textsearch' | 'details' | 'photon' | 'nearbysearch';
const categories = new Map([
  ['Petrol pumps', 'gas_station'], ['Parking', 'parking'], ['Pharmacies', 'pharmacy'],
  ['Hospitals', 'hospital'], ['ATMs', 'atm'], ['Cafés', 'cafe'],
]);
export const nearbyCategories = Array.from(categories.keys());

// Only expose fixed messages. Provider errors may echo a request URL or key.
async function olaAccessError(response: Response) {
  const body = await response.text?.().catch(() => '') ?? '';
  const hint = body.slice(0, 4096).toLowerCase().replace(/[_-]+/g, ' ');
  const prefix = `Ola denied access (${response.status}). `;
  if (/quota|rate limit|usage limit|exceeded.*limit|insufficient (credits|balance)/.test(hint)) {
    return prefix + 'Ola reports a usage or account limit.';
  }
  if (/referrer|referer|whitelist|allowlist|not allowed|not enabled|restricted|ip address|not subscribed/.test(hint)) {
    return prefix + 'Ola reports an access restriction. Check API and app permissions.';
  }
  if (/invalid (api ?key|credential)|api ?key (is )?(invalid|expired|revoked)|expired (api ?key|credential)/.test(hint)) {
    return prefix + 'Ola reports an invalid or expired credential. Check the key in Settings.';
  }
  return prefix + (response.status === 401
    ? 'Check your API key in Settings.'
    : 'Check API permissions and account limits.');
}

async function request(endpoint: Endpoint, value: string, signal: AbortSignal, origin?: Point) {
  if (signal.aborted) throw new Error('Cancelled');
  const photon = endpoint === 'photon';
  const params = new URLSearchParams();
  if (photon) {
    params.set('q', value);
    params.set('limit', '10');
    params.set('countrycode', 'IN');
  } else {
    const key = getOlaApiKey().trim();
    if (!key) throw new Error('Add your Ola Maps key in Settings for search and Ola routes.');
    if (Date.now() < cooldownUntil) throw new Error(cooldownError);
    params.set('api_key', key);
    if (endpoint === 'nearbysearch') {
      const type = categories.get(value);
      if (!origin || !type) throw new Error('Nearby needs a recent location. Retry or type a place and city.');
      params.set('types', type);
      params.set('rankBy', 'distance');
      params.set('radius', '5000');
      params.set('limit', '10');
      params.set('withCentroid', 'true');
    } else params.set(endpoint === 'details' ? 'place_id' : 'input', value);
    if (origin) params.set('location', `${origin.lat},${origin.lon}`);
    if (endpoint === 'textsearch') {
      params.set('size', '10');
      // Only generic searches use the local radius.
      if (origin) params.set('radius', '25000');
    }
  }
  const url = (photon ? PHOTON_URL : `${OLA_BASE}/places/v1/${endpoint}`) + '?' + params;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel);
  const timeout = setTimeout(cancel, 9000);
  const check = () => {
    if (signal.aborted) throw new Error('Cancelled');
    if (controller.signal.aborted) throw new Error('Place lookup timed out. Try again.');
  };
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: photon ? { 'User-Agent': 'RideXCompanion/0.1.0' } : OLA_HEADERS(),
    }).catch(() => {
      check();
      throw new Error('Check your connection and try again.');
    });
    check();
    if (!response.ok) {
      if (!photon && response.status === 400) {
        const body = await response.json().catch(() => null);
        check();
        if (String(body?.status).toUpperCase() === 'ZERO_RESULTS') return { status: 'ZERO_RESULTS' };
        throw new Error('Ola could not process this search. Check the place name.');
      }
      if (!photon && response.status === 429) {
        const retry = response.headers?.get('Retry-After') || '60';
        const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
        cooldownUntil = Math.max(Date.now() + 1000, until || Date.now() + 60000);
        throw new Error(cooldownError);
      }
      if (!photon && [401, 403].includes(response.status)) {
        const message = await olaAccessError(response);
        check();
        throw new Error(message);
      }
      throw new Error('Search service unavailable. Try again later.');
    }
    const data = await response.json().catch(() => null);
    check();
    if (!data || typeof data !== 'object') throw new Error(schemaError);
    if (!photon && data.status && !['OK', 'ZERO_RESULTS'].includes(String(data.status).toUpperCase())) {
      throw new Error('Ola could not complete this lookup. Check API access.');
    }
    return data;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
  }
}

const label = (value: unknown) => typeof value === 'string' ? value.trim() : '';

function coordinates(lat: number, lon: number) {
  const point = { lat, lon };
  return validPoint(point) ? point : undefined;
}

function decode(row: any, photon: boolean): Candidate | undefined {
  if (!row || typeof row !== 'object') return;
  const p = photon ? row.properties : row;
  const address = label(p?.formatted_address) || label(p?.description);
  const name = label(p?.structured_formatting?.main_text) || label(p?.name) || address.split(',')[0].trim();
  if (!name || name === '__PIN_DROP__') return;
  const locality = photon
    ? [p.street, p.city, p.state].map(label).filter(Boolean).join(', ')
    : label(p.structured_formatting?.secondary_text) ||
      address.split(',').filter((part: string) => part.trim() !== name).join(',').trim();
  const loc = row.geometry?.location;
  const xy = Array.isArray(row.geometry?.coordinates) ? row.geometry.coordinates : [];
  const point = photon ? coordinates(xy?.[1], xy?.[0]) : coordinates(loc?.lat, loc?.lng);
  const providerId = photon ? undefined : label(p.place_id);
  if (!point && !providerId) return;
  const type = label(p.type) || (Array.isArray(p.types) && p.types.map(label).filter(Boolean).join(' ')) || 'place';
  return {
    id: providerId ? 'ola:' + providerId : JSON.stringify([name, locality, type, point, p.osm_id]),
    providerId, name, locality, point, type,
    displayName: locality && locality !== name ? name + ', ' + locality : name,
  };
}

export async function searchPlaces(
  query: string, signal: AbortSignal, endpoint: Exclude<Endpoint, 'details'> = 'autocomplete',
  fix?: Fix, previous: Candidate[] = [],
): Promise<Candidate[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const origin = endpoint === 'photon' ? undefined : freshOrigin(fix);
  const bias = endpoint === 'nearbysearch' || shouldBiasLocally(q, endpoint === 'textsearch') ? origin : undefined;
  const data = await request(endpoint, q, signal, bias);
  const rows = String(data.status).toUpperCase() === 'ZERO_RESULTS' ? [] :
    endpoint === 'photon' ? data.features : data.predictions;
  if (!Array.isArray(rows)) throw new Error(schemaError);
  const candidates = rows.map(row => decode(row, endpoint === 'photon')).filter((p): p is Candidate => !!p);
  if (rows.length && !candidates.length) throw new Error(schemaError);
  const ranked = rankPlaces(q, endpoint === 'textsearch' ? [...previous, ...candidates] : candidates, origin);
  if (endpoint !== 'nearbysearch') return ranked;
  return ranked.map(place => ({ ...place, weak: false }))
    .sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
}

export async function resolvePlace(place: Pick<Candidate, 'point' | 'providerId'>, signal: AbortSignal): Promise<Point> {
  if (signal.aborted) throw new Error('Cancelled');
  if (validPoint(place.point)) return place.point;
  if (label(place.providerId) && place.providerId) {
    const data = await request('details', place.providerId, signal);
    const result = data.result ?? data;
    const loc = result.geometry?.location;
    const point = coordinates(loc?.lat, loc?.lng);
    if (String(data.status).toUpperCase() !== 'ZERO_RESULTS' && point &&
        (result.place_id === undefined || result.place_id === place.providerId)) return point;
  }
  throw new Error('No verified pin for this place. Choose another result or drop a pin.');
}
