/**
 * storage-rides.ts — SQLite persistence for ride history.
 *
 * Tables:
 *   rides       — one row per completed ride (stats summary)
 *   ride_points — many rows per ride (GPS trace)
 *
 * All writes happen in a single transaction on saveRide() to avoid
 * SQLite write amplification on the GPS-hot path.
 *
 * Architecture rule: no react/react-native UI imports here.
 * Only storage-rides.ts touches SQLite — all other code calls these functions.
 *
 * IMPORTANT — lazy import pattern:
 *   expo-sqlite requires a native module (ExpoSQLite) that is only available
 *   after a full native build (eas build / npx expo run:android). If you run
 *   `npx expo start` against an OLD APK that doesn't include expo-sqlite yet,
 *   a top-level `import * as SQLite from 'expo-sqlite'` will crash the entire
 *   JS bundle and prevent ANY screen from rendering (expo-router reports
 *   "missing default export" for every route because the module tree is broken).
 *
 *   Solution: import expo-sqlite lazily inside getDb(). The module-level code
 *   never throws; only actual DB operations fail gracefully when called.
 */

import { log } from '@/lib/log';
import type { GpsPoint, NavSource } from '@/state/ride';
export type { GpsPoint } from '@/state/ride';

const TAG = 'StorageRides';
const DB_NAME = 'ridex_rides.db';

// Types for lazy-loaded SQLite module
type SQLiteModule = typeof import('expo-sqlite');
type SQLiteDatabase = import('expo-sqlite').SQLiteDatabase;

let _db: SQLiteDatabase | null = null;
let opening: Promise<SQLiteDatabase> | null = null;
let writes: Promise<unknown> = Promise.resolve();
function serialize<T>(action: () => Promise<T>): Promise<T> {
  const result = writes.then(action);
  writes = result.catch(error => log.error(TAG, 'Ride write failed', error));
  return result;
}
let _sqliteModule: SQLiteModule | null = null;

/**
 * Lazily require expo-sqlite using CommonJS require().
 *
 * Returns null if the native module is not linked (old APK, Expo Go).
 * Callers must null-check before using.
 *
 * Why require() instead of dynamic import():
 *   Metro bundler does NOT support dynamic import() for native modules — it
 *   compiles them into a chunk-split call that doesn't exist at runtime,
 *   producing "Requiring unknown module <id>" errors.
 *   require() inside a function is still lazy (runs when the function is called,
 *   not at bundle load time) but Metro handles it correctly.
 */
function getSQLiteSync(): SQLiteModule | null {
  if (_sqliteModule) return _sqliteModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-sqlite') as SQLiteModule;
    // Sanity-check: the module must expose openDatabaseAsync (not just a stub)
    if (typeof mod?.openDatabaseAsync !== 'function') {
      log.warn(TAG, 'expo-sqlite loaded but openDatabaseAsync missing — native module not linked yet');
      return null;
    }
    _sqliteModule = mod;
    return _sqliteModule;
  } catch (e) {
    log.warn(TAG, 'expo-sqlite not available (build dev-client APK to enable ride history)', e);
    return null;  // ← return null, don't rethrow — keep error inside our own catch blocks
  }
}

async function getDb(): Promise<SQLiteDatabase> {
  if (_db) return _db;
  if (opening) return opening;
  opening = openDb().finally(() => { opening = null; });
  return opening;
}

async function openDb(): Promise<SQLiteDatabase> {
  const SQLite = getSQLiteSync();
  if (!SQLite) {
    throw new Error(
      'expo-sqlite native module not available. ' +
      'Run: eas build --profile development --platform android, then install the new APK.',
    );
  }
  const db = await SQLite.openDatabaseAsync(DB_NAME);
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  await initSchema(db);
  await recoverCheckpoints(db);
  _db = db;
  return db;
}

async function initSchema(db: SQLiteDatabase): Promise<void> {
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS rides (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at   INTEGER NOT NULL,
      ended_at     INTEGER NOT NULL,
      duration_s   INTEGER NOT NULL,
      distance_m   REAL    NOT NULL,
      max_speed    REAL    NOT NULL,
      avg_speed    REAL    NOT NULL,
      nav_source   TEXT    NOT NULL
                   CHECK (nav_source IN ('ola','google-maps','none'))
    );
    CREATE INDEX IF NOT EXISTS idx_rides_started_at ON rides(started_at DESC);

    CREATE TABLE IF NOT EXISTS ride_points (
      ride_id  INTEGER NOT NULL,
      ts       INTEGER NOT NULL,
      lat      REAL    NOT NULL,
      lon      REAL    NOT NULL,
      speed    REAL,
      FOREIGN KEY (ride_id) REFERENCES rides(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ride_points_ride_id_ts
      ON ride_points(ride_id, ts);
    CREATE TABLE IF NOT EXISTS ride_checkpoints (
      started_at INTEGER PRIMARY KEY, summary TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS checkpoint_points (
      started_at INTEGER NOT NULL, ts INTEGER NOT NULL,
      lat REAL NOT NULL, lon REAL NOT NULL, speed REAL,
      PRIMARY KEY (started_at, ts)
    );
  `);

  // Migration: add name column if it doesn't exist yet.
  // SQLite throws on duplicate column — safe to ignore.
  const columns = await db.getAllAsync<{name: string}>('PRAGMA table_info(rides)');
  if (!columns.some(column => column.name === 'name')) {
    await db.execAsync('ALTER TABLE rides ADD COLUMN name TEXT;');
    log.info(TAG, 'Migrated: added name column to rides');
  }

  log.info(TAG, 'Schema ready');
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface RideSummary {
  id: number;
  startedAt: number;
  endedAt: number;
  durationS: number;
  distanceM: number;
  maxSpeedKmh: number;
  avgSpeedKmh: number;
  navSource: NavSource;
  /** User-defined label, e.g. "City Morning Loop". Null = auto-generated. */
  name: string | null;
}

export interface RideInsert {
  startedAt: number;
  endedAt: number;
  durationS: number;
  distanceM: number;
  maxSpeedKmh: number;
  avgSpeedKmh: number;
  navSource: NavSource;
}

// ─── Public API ───────────────────────────────────────────────────────────────

export async function saveRide(
  ride: RideInsert,
  points: GpsPoint[],
): Promise<number> {
  return serialize(async () => {
  const db = await getDb();
  let rideId = 0;
  await db.withExclusiveTransactionAsync(async tx => {
  const rideResult = await tx.runAsync(
    `INSERT INTO rides
       (started_at, ended_at, duration_s, distance_m, max_speed, avg_speed, nav_source)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      ride.startedAt,
      ride.endedAt,
      ride.durationS,
      ride.distanceM,
      ride.maxSpeedKmh,
      ride.avgSpeedKmh,
      ride.navSource,
    ],
  );

  rideId = rideResult.lastInsertRowId;

  if (points.length > 0) {
      for (const pt of points) {
        await tx.runAsync(
          'INSERT INTO ride_points (ride_id, ts, lat, lon, speed) VALUES (?, ?, ?, ?, ?)',
          [rideId, pt.ts, pt.lat, pt.lon, pt.speed ?? null],
        );
      }
  }
    await tx.runAsync('DELETE FROM checkpoint_points WHERE started_at = ?', [ride.startedAt]);
    await tx.runAsync('DELETE FROM ride_checkpoints WHERE started_at = ?', [ride.startedAt]);
  });

  log.info(TAG, `Saved ride #${rideId} with ${points.length} GPS points`);
  return rideId;
  });
}

/** Append only new samples; metadata and points commit together. */
export function checkpointRide(ride: RideInsert, points: GpsPoint[]): Promise<void> {
  return serialize(async () => {
    const db = await getDb();
    await db.withExclusiveTransactionAsync(async tx => {
      await tx.runAsync('INSERT OR REPLACE INTO ride_checkpoints (started_at, summary) VALUES (?, ?)',
        [ride.startedAt, JSON.stringify(ride)]);
      const last = await tx.getFirstAsync<{ts: number | null}>(
        'SELECT MAX(ts) AS ts FROM checkpoint_points WHERE started_at = ?', [ride.startedAt]);
      // Walk backward to find the small uncommitted tail, not the entire trace.
      let first = points.length;
      while (first > 0 && points[first - 1]!.ts > (last?.ts ?? -Infinity)) first--;
      for (let i = first; i < points.length; i++) {
        const point = points[i]!;
        await tx.runAsync('INSERT OR IGNORE INTO checkpoint_points VALUES (?, ?, ?, ?, ?)',
          [ride.startedAt, point.ts, point.lat, point.lon, point.speed]);
      }
    });
  });
}

async function recoverCheckpoints(db: SQLiteDatabase): Promise<void> {
  const pending = await db.getAllAsync<{started_at: number; summary: string}>('SELECT * FROM ride_checkpoints');
  for (const row of pending) {
    const ride = JSON.parse(row.summary) as RideInsert;
    await db.withExclusiveTransactionAsync(async tx => {
      const result = await tx.runAsync(
        'INSERT INTO rides (started_at, ended_at, duration_s, distance_m, max_speed, avg_speed, nav_source, name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [ride.startedAt, ride.endedAt, ride.durationS, ride.distanceM, ride.maxSpeedKmh, ride.avgSpeedKmh, ride.navSource, 'Interrupted ride']);
      await tx.runAsync('INSERT INTO ride_points (ride_id, ts, lat, lon, speed) SELECT ?, ts, lat, lon, speed FROM checkpoint_points WHERE started_at = ?',
        [result.lastInsertRowId, row.started_at]);
      await tx.runAsync('DELETE FROM checkpoint_points WHERE started_at = ?', [row.started_at]);
      await tx.runAsync('DELETE FROM ride_checkpoints WHERE started_at = ?', [row.started_at]);
    });
    log.warn(TAG, 'Recovered interrupted ride from committed GPS samples');
  }
}

/** Returns [] gracefully if SQLite native module not yet available. */
export async function listRides(): Promise<RideSummary[]> {
  try {
    const db = await getDb();
    const rows = await db.getAllAsync<any>(
      'SELECT * FROM rides ORDER BY started_at DESC',
    );
    return rows.map(rowToSummary);
  } catch (e) {
    log.warn(TAG, 'listRides failed (native module missing?)', e);
    return [];
  }
}

/** Returns null gracefully if SQLite native module not yet available. */
export async function getRide(id: number): Promise<RideSummary | null> {
  try {
    const db = await getDb();
    const row = await db.getFirstAsync<any>('SELECT * FROM rides WHERE id = ?', [id]);
    return row ? rowToSummary(row) : null;
  } catch (e) {
    log.warn(TAG, 'getRide failed (native module missing?)', e);
    return null;
  }
}

/** Returns [] gracefully if SQLite native module not yet available. */
export async function getRidePoints(id: number): Promise<GpsPoint[]> {
  try {
    const db = await getDb();
    const rows = await db.getAllAsync<any>(
      'SELECT * FROM ride_points WHERE ride_id = ? ORDER BY ts ASC',
      [id],
    );
    return rows.map((r: any) => ({
      lat: r.lat,
      lon: r.lon,
      ts: r.ts,
      speed: r.speed,
    }));
  } catch (e) {
    log.warn(TAG, 'getRidePoints failed (native module missing?)', e);
    return [];
  }
}

export async function deleteRide(id: number): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM rides WHERE id = ?', [id]);
  log.info(TAG, `Deleted ride #${id}`);
}

export async function renameRide(id: number, name: string): Promise<void> {
  const db = await getDb();
  const trimmed = name.trim();
  if (!trimmed) return; // don't save empty names
  await db.runAsync('UPDATE rides SET name = ? WHERE id = ?', [trimmed, id]);
  log.info(TAG, `Renamed ride #${id} -> "${trimmed}"`);
}

// ─── Internal ─────────────────────────────────────────────────────────────────

function rowToSummary(row: any): RideSummary {
  return {
    id: row.id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationS: row.duration_s,
    distanceM: row.distance_m,
    maxSpeedKmh: row.max_speed,
    avgSpeedKmh: row.avg_speed,
    navSource: row.nav_source,
    name: row.name ?? null,
  };
}
