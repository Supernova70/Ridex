/**
 * keys.ts — API key accessors.
 *
 * Keys are user-entered via the Settings screen and stored in AsyncStorage.
 * Import the getter functions from '@/state/settings' directly in service files.
 *
 * This file re-exports them for backward compatibility.
 *
 * Architecture rule: this file has no imports except the settings store.
 */

export { getOlaApiKey, getProtomapsApiKey } from '@/state/settings';
