// Industrial / technical look — small radii everywhere.
export const radius = {
  sm: 10,
  md: 16,
  lg: 22,
  xl: 28,
  pill: 999,
} as const;

export type RadiusToken = keyof typeof radius;
