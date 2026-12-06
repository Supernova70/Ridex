/**
 * storage.ts — search history and saved places, in-memory implementation.
 *
 * We use a pure-JS in-memory store here so this works in any environment
 * (Expo Go, dev client, production) without a native module dependency.
 *
 * History resets on app restart — acceptable for the current phase.
 * When we do the full dev client build, this can be swapped for the
 * expo-sqlite implementation with zero API changes.
 *
 * Architecture rule: files in src/services/ may NOT import from react / react-native.
 */

import { log } from '@/lib/log';

const TAG = 'Storage';
const MAX_HISTORY = 10;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface HistoryEntry {
  id: number;
  name: string;
  displayName: string;
  lat: number;
  lon: number;
  searchedAt: number; // epoch ms
}

export interface SavedPlace {
  id: number;
  label: string;   // "Home", "Work", custom
  icon: string;    // MaterialCommunityIcons name
  name: string;    // place display name
  lat: number;
  lon: number;
}

// ─── In-memory store ──────────────────────────────────────────────────────────

let _history: HistoryEntry[] = [];
let _nextHistoryId = 1;

const _savedPlaces: SavedPlace[] = [
  { id: 1, label: 'Home', icon: 'home-outline',      name: '', lat: 0, lon: 0 },
  { id: 2, label: 'Work', icon: 'briefcase-outline', name: '', lat: 0, lon: 0 },
];

// ─── Search History ───────────────────────────────────────────────────────────

/**
 * Push a new entry to the top of history.
 * Removes any existing entry with the same (name, lat, lon) before inserting.
 * Trims to MAX_HISTORY entries.
 */
export async function pushSearchHistory(entry: {
  name: string;
  displayName: string;
  lat: number;
  lon: number;
}): Promise<void> {
  try {
    // Deduplicate
    _history = _history.filter(
      (h) => !(h.name === entry.name && h.lat === entry.lat && h.lon === entry.lon),
    );

    _history.unshift({
      id: _nextHistoryId++,
      name: entry.name,
      displayName: entry.displayName,
      lat: entry.lat,
      lon: entry.lon,
      searchedAt: Date.now(),
    });

    // Trim
    if (_history.length > MAX_HISTORY) {
      _history = _history.slice(0, MAX_HISTORY);
    }

    log.info(TAG, `History updated — ${_history.length} entries`);
  } catch (e) {
    log.error(TAG, 'pushSearchHistory failed', e);
  }
}

/** Return the most recent `limit` searches (default 3). */
export async function getSearchHistory(limit = 3): Promise<HistoryEntry[]> {
  return _history.slice(0, limit);
}

/** Clear all history. */
export async function clearSearchHistory(): Promise<void> {
  _history = [];
  log.info(TAG, 'History cleared');
}

// ─── Saved Places ─────────────────────────────────────────────────────────────

export async function getSavedPlaces(): Promise<SavedPlace[]> {
  return [..._savedPlaces];
}

/** Update a saved place by label (Home, Work, or custom). */
export async function setSavedPlace(place: {
  label: string;
  icon: string;
  name: string;
  lat: number;
  lon: number;
}): Promise<void> {
  try {
    const existing = _savedPlaces.find((p) => p.label === place.label);
    if (existing) {
      existing.icon = place.icon;
      existing.name = place.name;
      existing.lat = place.lat;
      existing.lon = place.lon;
    } else {
      _savedPlaces.push({
        id: _savedPlaces.length + 10,
        ...place,
      });
    }
    log.info(TAG, `Saved place "${place.label}" updated`);
  } catch (e) {
    log.error(TAG, 'setSavedPlace failed', e);
  }
}
