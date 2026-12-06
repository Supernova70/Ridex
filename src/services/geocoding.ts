/**
 * geocoding.ts — Place search + reverse geocoding via OLA Maps
 *
 * Primary: OLA Maps Places Autocomplete
 *   - India-built, Google-quality accuracy for Indian POIs/addresses
 *   - Natively location-biased (lat/lon proximity ranking)
 *   - 5M free calls/month
 *   - API: https://api.olamaps.io/places/v1/autocomplete
 *
 * Fallback: Photon by Komoot (no API key, OSM-based fuzzy search)
 *   - Kicks in only if OLA returns 0 results
 *
 * Exports:
 *   searchPlaces(query)      → GeocodingResult[]
 *   reverseGeocode(lat, lon) → string (human address)
 *   setSearchOrigin(lat, lon)→ void (call from GPS watch)
 *
 * Architecture rule: no react/react-native imports here.
 */

import { getOlaApiKey } from '@/config/keys';
import { log } from '@/lib/log';

const TAG = 'Geocode';
const OLA_BASE = 'https://api.olamaps.io';
const PHOTON_URL = 'https://photon.komoot.io/api/';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface GeocodingResult {
  id: string;
  name: string;
  displayName: string;
  lat: number;
  lon: number;
  type: string;
}

// ─── User location for bias ───────────────────────────────────────────────────

let _userLat: number | null = null;
let _userLon: number | null = null;

export function setSearchOrigin(lat: number, lon: number) {
  _userLat = lat;
  _userLon = lon;
}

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

// ─── OLA Places Autocomplete ──────────────────────────────────────────────────

async function fetchOlaAutocomplete(query: string, signal: AbortSignal): Promise<GeocodingResult[]> {
  const params: Record<string, string> = {
    input: query,
    api_key: getOlaApiKey(),
  };

  // Add location bias if GPS is available
  if (_userLat !== null && _userLon !== null) {
    params.location = `${_userLat},${_userLon}`;
    params.radius = '50000'; // 50km bias radius
  }

  const url = `${OLA_BASE}/places/v1/autocomplete?${new URLSearchParams(params).toString()}`;

  const resp = await fetch(url, { headers: OLA_HEADERS(), signal });

  if (!resp.ok) {
    throw new Error(`OLA search HTTP ${resp.status}`);
  }

  const data = await resp.json();

  if (data.status !== 'ok' && data.status !== 'OK') {
    if (data.status === 'ZERO_RESULTS') return [];
    throw new Error('OLA search unavailable');
  }

  const predictions: any[] = data.predictions ?? [];
  return predictions
    .map((p, i): GeocodingResult | null => {
      // OLA includes geometry.location inline in autocomplete
      const loc = p.geometry?.location;
      if (!Number.isFinite(loc?.lat) || !Number.isFinite(loc?.lng)) return null; // skip if no coordinates

      const main = p.structured_formatting?.main_text ?? p.description?.split(',')[0] ?? 'Unknown';
      const secondary = p.structured_formatting?.secondary_text ?? '';

      return {
        id: p.place_id ?? `ola_${i}`,
        name: main,
        displayName: secondary ? `${main}, ${secondary}` : main,
        lat: loc.lat,
        lon: loc.lng,
        type: p.types?.[0] ?? 'place',
      };
    })
    .filter((r): r is GeocodingResult => r !== null);
}

// ─── OLA Reverse Geocoding ────────────────────────────────────────────────────

/**
 * Convert a lat/lon into a human-readable address string.
 * Used when the user long-presses the map to drop a pin.
 * Returns a short address like "Alkapuri, Vadodara, Gujarat 390007"
 * or an empty string on failure.
 */
export async function reverseGeocode(lat: number, lon: number): Promise<string> {
  try {
    const url =
      `${OLA_BASE}/places/v1/reverse-geocode` +
      `?latlng=${lat},${lon}&api_key=${getOlaApiKey()}`;

    const resp = await fetch(url, { headers: OLA_HEADERS() });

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
  } catch (e) {
    log.error(TAG, 'Reverse geocode failed', e);
    return '';
  }
}

// ─── Photon fallback ──────────────────────────────────────────────────────────

async function fetchPhoton(query: string, signal: AbortSignal): Promise<GeocodingResult[]> {
  const params: Record<string, string> = {
    q: query,
    limit: '6',
    countrycode: 'IN',
    lang: 'en',
  };
  if (_userLat !== null && _userLon !== null) {
    params.lat = String(_userLat);
    params.lon = String(_userLon);
  }

  const resp = await fetch(
    `${PHOTON_URL}?${new URLSearchParams(params).toString()}`,
    { headers: { 'User-Agent': 'RideXCompanion/0.1.0' }, signal },
  );

  if (!resp.ok) throw new Error(`Place search HTTP ${resp.status}`);

  const data = await resp.json();
  return (data.features ?? []).map((f: any, i: number): GeocodingResult => {
    const p = f.properties ?? {};
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const parts = [p.name, p.city, p.state].filter(Boolean);
    return {
      id: p.osm_id ? `${p.osm_type ?? 'N'}${p.osm_id}` : `photon_${i}`,
      name: p.name || p.city || 'Unknown',
      displayName: parts.join(', '),
      lat,
      lon,
      type: p.type ?? 'place',
    };
  }).filter((place: GeocodingResult) => Number.isFinite(place.lat) && Number.isFinite(place.lon));
}

// ─── Word normalisations ──────────────────────────────────────────────────────

const NORMALISE_MAP: [RegExp, string][] = [
  [/\brailways\b/gi, 'railway'],
  [/\bintl\b/gi, 'international'],
  [/\buniv\b/gi, 'university'],
  [/\bcoll\b\.?/gi, 'college'],
  [/\bhosp\b\.?/gi, 'hospital'],
  [/\brd\b\.?(?=\s|$)/gi, 'road'],
  [/\bnr\b\.?/gi, 'near'],
];

function normalise(q: string): string {
  let out = q.trim();
  for (const [pat, rep] of NORMALISE_MAP) out = out.replace(pat, rep);
  return out;
}

// ─── Public search ────────────────────────────────────────────────────────────

export async function searchPlaces(query: string, signal?: AbortSignal): Promise<GeocodingResult[]> {
  if (query.trim().length < 2) return [];
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', cancel);
  const timeout = setTimeout(cancel, 12000);
  const checkCancelled = () => {
    if (controller.signal.aborted) throw new Error('Place search cancelled or timed out');
  };
  try {
    checkCancelled();
    const q = query.trim();
    const merged = new Map<string, GeocodingResult>();
    if (getOlaApiKey()) {
      const norm = normalise(q);
      const words = norm.split(/\s+/);
      const variants = [...new Set([q, norm, ...(words.length >= 3 ? [words.slice(0, -1).join(' ')] : [])])];
      try {
        for (const variant of variants) {
          checkCancelled();
          for (const result of await fetchOlaAutocomplete(variant, controller.signal)) merged.set(result.id, result);
          if (merged.size >= 2) break;
        }
      } catch (error) {
        checkCancelled();
        log.warn(TAG, 'Primary search unavailable; trying fallback', error);
      }
    }
    checkCancelled();
    if (merged.size) return [...merged.values()];
    return await fetchPhoton(q, controller.signal);
  } catch (error) {
    if (!signal?.aborted) log.error(TAG, 'Place search failed', error);
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}
