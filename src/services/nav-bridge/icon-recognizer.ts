/** Offline icon recognition. No network, OCR, ML runtime, or translated instructions.
 * Native sends a bounded 48x48 foreground mask. Templates are Apache-2.0 Material
 * icons, not a claim that every Maps version uses those exact glyphs.
 */
import type { DirectionChar } from '@/ble/types';
import { ICON_TEMPLATES } from './icon-templates.ts';

export interface IconTemplate { name: string; dir: DirectionChar | null; mask: string }
export type IconRecognition =
  | { kind: 'matched'; dir: DirectionChar; score: number }
  | { kind: 'invalid' | 'unknown' | 'ambiguous' | 'unsupported'; score: number };

const RAW_SIZE = 48;
const SIZE = 32;
const MIN_SCORE = 0.88;
const MIN_MARGIN = 0.08;
const CACHE_SIZE = 128;

/** Crop padding and preserve aspect ratio; do not rotate/mirror direction arrows. */
export function normalizeIconMask(mask: string): Uint32Array | null {
  if (typeof mask !== 'string' || !/^[0-9a-f]{576}$/i.test(mask)) return null;
  const pixels = new Uint8Array(RAW_SIZE * RAW_SIZE);
  let minX = RAW_SIZE, minY = RAW_SIZE, maxX = -1, maxY = -1, count = 0;
  for (let i = 0; i < mask.length; i++) {
    const nibble = parseInt(mask[i], 16);
    for (let bit = 0; bit < 4; bit++) {
      if (!(nibble & (8 >> bit))) continue;
      const pos = i * 4 + bit, x = pos % RAW_SIZE, y = Math.floor(pos / RAW_SIZE);
      pixels[pos] = 1;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y); count++;
    }
  }
  if (count < 24 || count > RAW_SIZE * RAW_SIZE * 0.8 || maxX - minX < 3 || maxY - minY < 3) return null;
  const width = maxX - minX + 1, height = maxY - minY + 1;
  const scale = 28 / Math.max(width, height);
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));
  const left = Math.floor((SIZE - outWidth) / 2), top = Math.floor((SIZE - outHeight) / 2);
  const rows = new Uint32Array(SIZE);
  for (let y = 0; y < outHeight; y++) {
    const sourceY = minY + Math.min(height - 1, Math.floor((y + 0.5) * height / outHeight));
    for (let x = 0; x < outWidth; x++) {
      const sourceX = minX + Math.min(width - 1, Math.floor((x + 0.5) * width / outWidth));
      if (pixels[sourceY * RAW_SIZE + sourceX]) rows[top + y] |= 1 << (left + x);
    }
  }
  return rows;
}

function popcount(n: number): number {
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
function similarity(a: Uint32Array, b: Uint32Array): number {
  let best = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      let intersection = 0, total = 0;
      for (let y = 0; y < SIZE; y++) {
        const by = y + dy;
        const row = by < 0 || by >= SIZE ? 0 : b[by];
        const shifted = dx < 0 ? row >>> 1 : dx > 0 ? row << 1 : row;
        intersection += popcount(a[y] & shifted);
        total += popcount(a[y]) + popcount(shifted);
      }
      if (total) best = Math.max(best, 2 * intersection / total);
    }
  }
  return best;
}

const REFERENCE_DIRECTIONS: Readonly<Record<string,DirectionChar|null>> = Object.freeze({
  maneuver_straight:'I',maneuver_turn_normal_left:'J',maneuver_turn_normal_right:'G',
  maneuver_turn_sharp_left:'p',maneuver_turn_sharp_right:'p',maneuver_turn_slight_left:'v',maneuver_turn_slight_right:'V',
  maneuver_u_turn_left:'U',maneuver_u_turn_right:'U',maneuver_keep_left:'v',maneuver_keep_right:'V',maneuver_fork_left:'fork-left',maneuver_fork_right:'V',
  maneuver_off_ramp_normal_left:'J',maneuver_off_ramp_normal_right:'G',maneuver_on_ramp_normal_left:'J',maneuver_on_ramp_normal_right:'G',
  maneuver_merge:null,maneuver_merge_left:null,maneuver_merge_right:null,maneuver_destination:'B',maneuver_depart:'I',
  maneuver_roundabout_enter_ccw:null,maneuver_roundabout_enter_cw:null,
  maneuver_roundabout_enter_and_exit_ccw:null,maneuver_roundabout_enter_and_exit_cw:null,
});

export class IconRecognizer {
  private templates;
  private referenceCountValue = 0;
  private readonly baseTemplates;
  private readonly cache = new Map<string, IconRecognition>();
  constructor(templates: readonly IconTemplate[] = ICON_TEMPLATES) {
    this.baseTemplates = templates;
    this.templates = templates.map(t => ({ ...t, rows: normalizeIconMask(t.mask) })).filter(t => t.rows !== null);
  }
  /** Native provides installed Maps glyphs, not arbitrary direction assignments. */
  installReferences(input: unknown): number {
    const references: IconTemplate[] = [];
    if (Array.isArray(input)) for (const item of input.slice(0,64)) {
      if (!item || typeof item.name !== 'string' || !Object.hasOwn(REFERENCE_DIRECTIONS,item.name) || typeof item.mask !== 'string') continue;
      if (!normalizeIconMask(item.mask)) continue;
      references.push({name:item.name,mask:item.mask,dir:REFERENCE_DIRECTIONS[item.name]});
    }
    this.templates = [...this.baseTemplates,...references].map(t => ({...t,rows:normalizeIconMask(t.mask)})).filter(t=>t.rows!==null);
    this.referenceCountValue = references.length;
    this.cache.clear();
    return references.length;
  }
  get referenceCount(): number { return this.referenceCountValue; }
  reset(): void { this.cache.clear(); }
  get cacheSize(): number { return this.cache.size; }
  classify(mask: string): IconRecognition {
    if (typeof mask !== 'string' || mask.length !== 576) return { kind: 'invalid', score: 0 };
    const key = mask.toLowerCase();
    const cached = this.cache.get(key);
    if (cached) { this.cache.delete(key); this.cache.set(key, cached); return cached; }
    const rows = normalizeIconMask(key);
    let result: IconRecognition = { kind: 'invalid', score: 0 };
    if (rows) {
      // Group scores by actual cluster output. Several styles/U-turn orientations
      // legitimately map to the same Hero direction and must not compete.
      const scores = new Map<DirectionChar | null, number>();
      for (const template of this.templates) {
        const score = similarity(rows, template.rows!);
        scores.set(template.dir, Math.max(scores.get(template.dir) ?? 0, score));
      }
      const ranked = [...scores].sort((a, b) => b[1] - a[1]);
      const best = ranked[0];
      if (!best || best[1] < MIN_SCORE) result = { kind: 'unknown', score: best?.[1] ?? 0 };
      else if (best[0] === null) result = { kind: 'unsupported', score: best[1] };
      else if (best[1] - (ranked[1]?.[1] ?? 0) < MIN_MARGIN) result = { kind: 'ambiguous', score: best[1] };
      else result = { kind: 'matched', dir: best[0], score: best[1] };
    }
    if (this.cache.size >= CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, result);
    return result;
  }
}
export const iconRecognizer = new IconRecognizer();
