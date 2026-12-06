/**
 * icon-hashes.ts — Perceptual hash lookup table for Google Maps turn icons.
 *
 * Google Maps shows a turn-direction icon in its navigation notification.
 * We compute a silhouette fingerprint of that bitmap and look it up here to get
 * the DirectionChar without parsing language-dependent text.
 *
 * HOW TO REBUILD THIS TABLE:
 * 1. Start a Google Maps bridge ride in a debug/dev-client build.
 * 2. For each distinct maneuver, record the selectable `ICON <hash>` value
 *    shown in the Ride screen's Bridge status card.
 * 3. Confirm what the real bike displayed for that maneuver.
 * 4. Paste the hash → bike-verified DirectionChar mapping below. Full context
 *
 * The bundled silhouette matcher handles supported shapes without this table.
 * This table is reserved for additional phone-verified fingerprints.
 */

import type { DirectionChar } from '@/ble/types';

/**
 * Map<fingerprint_hex, DirectionChar>
 * Example entry: ['a3f2b1c0d4e5', 'J']
 */
export const ICON_HASHES = new Map<string, DirectionChar>([
  // Populated after the first controlled phone + bike capture session.
  // Example entries (update with real hashes from your device):
  // ['<hash_straight>', 'I'],
  // ['<hash_turn_left>', 'J'],
  // ['<hash_turn_right>', 'G'],
  // ['<hash_uturn>', 'U'],
  // ['<hash_slight_left>', 'v'],
  // ['<hash_slight_right>', 'V'],
  // ['<hash_sharp_left>', 'p'],
  // ['<hash_sharp_right>', 'p'],  // both sharp turns -> 'p' (protocol has no 'P')
]);

/**
 * Look up a silhouette fingerprint. Returns null if not in table (triggers text fallback).
 */
export function lookupIconHash(hash: string): DirectionChar | null {
  return ICON_HASHES.get(hash) ?? null;
}
