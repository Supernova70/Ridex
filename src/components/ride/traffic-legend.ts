import type { TrafficInterval } from '@/services/routing';

export const trafficLegend: Record<TrafficInterval['level'], { label: string; color: string }> = {
  0: { label: 'Normal', color: '#41D8AC' },
  5: { label: 'Moderate', color: '#FFDB52' },
  10: { label: 'Heavy', color: '#FF7552' },
  15: { label: 'Jam', color: '#FA59AD' },
};
