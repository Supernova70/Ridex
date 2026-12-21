/**
 * Pure Google Maps notification decoder.
 *
 * This module is the parsing seam for the bridge. Callers provide untrusted
 * notification fields and receive either a validated maneuver or a reason why
 * the notification was ignored. No BLE, React, native-module, or store logic
 * belongs here.
 */

import type { DirectionChar } from '@/ble/types';
import { isSupportedRoundaboutExit, readRoundaboutExit } from '../../ble/nav-packet.ts';
import { lookupIconHash } from './icon-hashes.ts';
import { iconRecognizer } from './icon-recognizer.ts';
import { normalizeDigits, readDistanceM, readClockEta } from './localized-values.ts';

const MAX_FIELD_CHARS = 512;
const MAX_COMBINED_CHARS = 2048;

export type ManeuverSource = 'icon' | 'text';
export type ParseFailureReason = 'empty' | 'unrecognized' | 'unknown-icon' | 'ambiguous-icon' | 'unsupported-icon' | 'missing-distance' | 'native-contract-mismatch' | 'icon-extraction-failed' | 'rerouting';

export interface ParsedManeuver {
  /** Source observation time, supplied by the native adapter for freshness. */
  observedAtMs?: number;
  dir: DirectionChar;
  isUturn: boolean;
  roundaboutExit?: number;
  /** Sanitized instruction text. Never contains more than 2,048 characters. */
  instruction: string;
  distanceM: number;
  etaAtMs?: number;
  source: ManeuverSource;
  /** Confidence is intentionally coarse; it is for diagnostics, not UI maths. */
  confidence: 'high' | 'medium';
}

export type NotificationParseResult =
  | { ok: true; maneuver: ParsedManeuver }
  | { ok: false; reason: ParseFailureReason };

export interface RawGoogleMapsNotification {
  payloadVersion?: number;
  titleSource?: string;
  title?: string;
  text?: string;
  subText?: string;
  bigText?: string;
  summaryText?: string;
  /** Native-computed silhouette fingerprint of the notification turn icon. */
  iconHash?: string;
  /** Native 48x48 foreground silhouette: 576 hex characters. */
  iconMask?: string;
  iconMasks?: readonly string[];
  iconPresent?: boolean;
  locale?: string;
  /** App-private path retained only for controlled development captures. */
  largeIconPath?: string;
}

interface DirectionRule {
  pattern: RegExp;
  dir: DirectionChar;
  uturn: boolean;
}

/** Rules are ordered from most specific to least specific. */
const DIRECTION_RULES: readonly DirectionRule[] = [
  { pattern: /^(?:(?:you(?:'|’)ve|you have) arrived\b|destination reached\b|reached your destination\b|आप अपने गंतव्य पर पहुँच गए|તમે તમારા ગંતવ્ય પર પહોંચી ગયા)/i, dir: 'B', uturn: false },
  { pattern: /^(?:(?:make a )?u[\s.-]?turn\b|यू[\s-]?टर्न|યુ[\s-]?ટર્ન)/i, dir: 'U', uturn: true },
  { pattern: /^(?:(?:turn )?(?:sharp(?:ly)?|hard)[\s-]?left\b|तेज़ बाएँ|તીક્ષ્ણ ડાબે)/i, dir: 'p', uturn: false },
  { pattern: /^(?:(?:turn )?(?:sharp(?:ly)?|hard)[\s-]?right\b|तेज़ दाएँ|તીક્ષ્ણ જમણે)/i, dir: 'p', uturn: false },
  { pattern: /^(?:(?:keep|bear) left at the fork|take the left fork)\b/i, dir: 'fork-left', uturn: false },
  { pattern: /^(?:(?:turn )?(?:slight(?:ly)?|bear|keep)[\s-]?(?:to the )?left\b|बाईं ओर रहें|ડાબી બાજુ રહો)/i, dir: 'v', uturn: false },
  { pattern: /^(?:(?:turn )?(?:slight(?:ly)?|bear|keep)[\s-]?(?:to the )?right\b|दाईं ओर रहें|જમણી બાજુ રહો)/i, dir: 'V', uturn: false },
  { pattern: /^(?:turn left\b|बाएँ मुड़|बाएं मुड़|ડાબે વળ)/i, dir: 'J', uturn: false },
  { pattern: /^(?:turn right\b|दाएँ मुड़|दाएं मुड़|જમણે વળ)/i, dir: 'G', uturn: false },
  { pattern: /^(?:continue straight\b|head\s+(?:north|south|east|west|northwest|northeast|southwest|southeast)\b|सीधे|आगे बढ़|સીધા|આગળ વધ)/i, dir: 'I', uturn: false },
];

function cleanField(value: string | undefined): string {
  if (typeof value !== 'string') return '';
  return value
    .slice(0, MAX_FIELD_CHARS)
    .replace(/[\s\u0000-\u001f\u007f\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .trim();
}

// Text fallback requires a leading instruction, never a road-name substring.
function explicitDirection(field: string): DirectionRule | undefined {
  return DIRECTION_RULES.find(rule => rule.pattern.test(field));
}

export function extractDistanceM(text: string, locale?: string): number {
  return readDistanceM(text, locale) ?? 0;
}

export function extractEtaAtMs(text: string, nowMs = Date.now()): number | undefined {
  text = normalizeDigits(text);
  const twelveHour = text.match(/\b(1[0-2]|0?\d):([0-5]\d)\s*([ap])\.?m?\.?\b/i);
  if (twelveHour) {
    let hour = Number(twelveHour[1]) % 12;
    if (twelveHour[3].toLowerCase() === 'p') hour += 12;
    return timestampForNextClockTime(hour, Number(twelveHour[2]), nowMs);
  }

  // Hours 0–12 without AM/PM are intentionally ignored: they may be durations.
  const twentyFourHour = text.match(/\b(1[3-9]|2[0-3]):([0-5]\d)\b/);
  if (twentyFourHour) {
    return timestampForNextClockTime(Number(twentyFourHour[1]), Number(twentyFourHour[2]), nowMs);
  }

  // Some Maps layouts show remaining duration but omit a clock ETA.
  const hours = text.match(/\b(\d{1,2})\s*(?:h|hr|hrs|hour|hours|घंटे?|કલાક)(?![\p{L}\p{M}\p{N}_])/iu);
  const minutes = text.match(/\b(\d{1,3})\s*(?:min|mins|minute|minutes|मिनट|મિનિટ)(?![\p{L}\p{M}\p{N}_])/iu);
  if (hours || minutes) {
    const durationMinutes = (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0);
    if (durationMinutes > 0 && durationMinutes <= 24 * 60) {
      return nowMs + durationMinutes * 60_000;
    }
  }

  return undefined;
}

function timestampForNextClockTime(hour: number, minute: number, nowMs: number): number {
  const eta = new Date(nowMs);
  eta.setHours(hour, minute, 0, 0);
  if (eta.getTime() < nowMs - 60_000) eta.setDate(eta.getDate() + 1);
  return eta.getTime();
}

export function decodeGoogleMapsNotification(
  notification: RawGoogleMapsNotification,
  nowMs = Date.now(),
): NotificationParseResult {
  if (notification.payloadVersion !== undefined && notification.payloadVersion !== 2) {
    return {ok:false,reason:'native-contract-mismatch'};
  }
  const title = cleanField(notification.title);
  const text = cleanField(notification.text);
  const primaryFields = [title, text];
  // Status takes precedence even when Maps retains the previous icon/distance.
  // This is an explicit English status fallback, not a claim of all-locale coverage.
  if (primaryFields.some(field =>
    /^(?:rerouting|recalculating(?: route)?|finding (?:the )?best route)(?:[.\u2026\s]*$)/i.test(field))) {
    return {ok:false,reason:'rerouting'};
  }
  if (notification.payloadVersion === 2 && notification.iconPresent &&
      (!Array.isArray(notification.iconMasks) || !notification.iconMasks.slice(0,2).some(mask => typeof mask === 'string' && /^[0-9a-f]{576}$/i.test(mask)))) {
    return {ok:false,reason:'icon-extraction-failed'};
  }
  const subText = cleanField(notification.subText);
  const summaryText = cleanField(notification.summaryText);
  const instruction = [title, text, subText, cleanField(notification.bigText), summaryText]
    .filter(Boolean)
    .join(' · ')
    .slice(0, MAX_COMBINED_CHARS);
  // Do not borrow total-trip distance from expanded text or a road name.
  const distances = primaryFields.map(field =>
    /^(?:in\s+)?\p{Decimal_Number}/iu.test(field) && !/\b(?:remaining|total)\b/i.test(field)
      ? readDistanceM(field, notification.locale) : null);
  if (distances[0] !== null && distances[1] !== null && distances[0] !== distances[1]) {
    return { ok: false, reason: 'unrecognized' };
  }
  const distance = distances[0] ?? distances[1];
  const distanceM = distance ?? 0;
  const etaText = [subText, summaryText].filter(Boolean).join(' · ');
  const etaAtMs = etaText
    ? readClockEta(etaText, nowMs, notification.locale) ?? extractEtaAtMs(etaText, nowMs)
    : undefined;
  const actions = primaryFields.map((field, index) => distances[index] !== null
    ? field.replace(/^(?:in\s+)?[\p{Decimal_Number}.,\u066b\u066c'’\s]+[\p{L}\p{M}.]+\s*[,–—:-]?\s*/iu, '')
    : field);
  const roundaboutExits = new Set(actions.map(field => readRoundaboutExit(normalizeDigits(field)))
    .filter(exit => exit !== undefined));
  const roundaboutExit = roundaboutExits.size === 1 ? [...roundaboutExits][0] : undefined;
  const roundabout: NotificationParseResult | undefined = distance !== null &&
    isSupportedRoundaboutExit(roundaboutExit) && !actions.some(explicitDirection)
    ? { ok: true, maneuver: { dir: 'roundabout', roundaboutExit, isUturn: false, instruction, distanceM, etaAtMs, source: 'text', confidence: 'medium' } }
    : undefined;
  const iconHash = cleanField(notification.iconHash).toLowerCase();

  if (iconHash) {
    const dir = lookupIconHash(iconHash);
    if (dir) {
      if (roundaboutExits.size) return { ok: false, reason: 'unrecognized' };
      if (distance === null && dir !== 'B') return { ok: false, reason: 'missing-distance' };
      return {
        ok: true,
        maneuver: {
          dir,
          isUturn: dir === 'u' || dir === 'U',
          instruction,
          distanceM,
          etaAtMs,
          source: 'icon',
          confidence: 'high',
        },
      };
    }
  }

  if (notification.iconPresent || notification.iconMask || notification.iconMasks?.length) {
    // Two segmentation candidates cover transparent glyphs and colored badges.
    // Conflicting accepted directions are rejected instead of choosing one.
    const masks = Array.isArray(notification.iconMasks) ? notification.iconMasks.slice(0, 2) : [notification.iconMask ?? ''];
    const recognitions = masks.map(mask => iconRecognizer.classify(mask));
    const matches = recognitions.filter(r => r.kind === 'matched');
    if (matches.some(r => r.dir !== matches[0].dir)) return { ok: false, reason: 'ambiguous-icon' };
    const recognition = matches[0] ?? recognitions[0] ?? {kind: 'invalid' as const, score: 0};
    if (recognition.kind !== 'matched') {
      const reason = recognition.kind === 'ambiguous' ? 'ambiguous-icon' : recognition.kind === 'unsupported' ? 'unsupported-icon' : 'unknown-icon';
      if (roundabout && (recognition.kind === 'unsupported' || recognition.kind === 'unknown')) return roundabout;
      // Compatibility escape hatch for an unfamiliar Maps glyph: only an
      // explicit leading action, never street-name substrings or uncertainty.
      if (!roundaboutExits.size && distance !== null && recognition.kind === 'unknown') {
        const [first, second] = actions.map(explicitDirection);
        if (first && second && first !== second) return { ok: false, reason: 'unrecognized' };
        const rule = first ?? second;
        const command = /^(?:turn (?:slightly |sharply )?(?:left|right)|keep (?:left|right)|(?:make a )?u[ -]?turn|continue straight)(?:$|[.,]|\s+(?:onto|on|at|towards?|to|for|in)\b)/i;
        if (rule && actions.some(field => command.test(field))) {
          return {ok:true,maneuver:{dir:rule.dir,isUturn:rule.uturn,instruction,distanceM,etaAtMs,source:'text',confidence:'medium'}};
        }
      }
      return { ok: false, reason };
    }
    if (roundaboutExits.size) return { ok: false, reason: 'unrecognized' };
    if (distance === null && recognition.dir !== 'B') return { ok: false, reason: 'missing-distance' };
    return { ok: true, maneuver: {
      dir: recognition.dir, isUturn: recognition.dir === 'U' || recognition.dir === 'u',
      instruction, distanceM, etaAtMs, source: 'icon', confidence: 'high',
    } };
  }
  if (!instruction) return { ok: false, reason: 'empty' };
  if (roundaboutExits.size) return roundabout ?? { ok: false, reason: 'unrecognized' };

  const [first, second] = actions.map(explicitDirection);
  if (first && second && first !== second) return { ok: false, reason: 'unrecognized' };
  const rule = first ?? second;
  if (rule) {
    if (distance === null && rule.dir !== 'B') return { ok: false, reason: 'missing-distance' };
    return {
      ok: true,
      maneuver: {
        dir: rule.dir,
        isUturn: rule.uturn,
        instruction,
        distanceM,
        etaAtMs,
        source: 'text',
        confidence: 'medium',
      },
    };
  }

  return { ok: false, reason: 'unrecognized' };
}

/** Compatibility helper for code that only needs a maneuver or null. */
export function parseGoogleMapsNotification(
  notification: RawGoogleMapsNotification,
): ParsedManeuver | null {
  const result = decodeGoogleMapsNotification(notification);
  return result.ok ? result.maneuver : null;
}
