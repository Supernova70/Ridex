import { create } from 'zustand';

import { validPoint, type Point } from '@/services/place-ranking';

export interface Stop extends Point {
  name: string;
  displayName: string;
}

export const MAX_STOPS = 5;

interface Planner {
  stops: Stop[];
  add: (stop: Stop) => string | undefined;
  replace: (stops: Stop[]) => void;
}

// Keep a session draft while switching between search, planner and route preview.
// Never put coordinates in router params or persist provider results.
export const usePlanner = create<Planner>((set, get) => ({
  stops: [],
  add(stop) {
    const { stops } = get();
    if (stops.length >= MAX_STOPS) return 'Remove a stop before adding another.';
    if (!validPoint(stop) || stop.name === '__PIN_DROP__') return 'Choose a place with a verified pin.';
    if (stops.some(p => p.lat === stop.lat && p.lon === stop.lon)) return 'This pin is already on your list.';
    set({ stops: [...stops, stop] });
  },
  replace: stops => set({ stops }),
}));
