// RideX Technical Interface — color tokens.
// Single source of truth. Never hardcode hex in components.
// Palette ported verbatim from the Sleek redesign (batch 1-3 :root tokens).

export const colors = {
  // Surfaces (warm espresso, never pure black)
  background: '#0e0c0a',
  surface: '#0e0c0a',
  surfaceContainer: '#171412', // cards
  surfaceContainerHigh: '#221e1a', // raised rows / pressed states
  surfaceMuted: '#1f1b18', // sunken wells, chart tracks
  surfaceInput: '#1a1714', // inputs, chips
  popover: '#1c1916',

  card: '#171412',
  cardBorder: '#2e2823',

  // Accent surfaces (tinted orange backgrounds)
  accentSurface: '#2a211b',
  accentFg: '#ff8a4c',

  // The one accent — signal orange
  primary: '#ff6a1a',
  primaryMuted: '#5a2e14', // hairline border for active/selected cards
  onPrimary: '#0e0c0a',

  secondary: '#00e676', // success / connected only
  error: '#e5484d',
  destructive: '#e5484d',
  warning: '#ffb300',

  // Text
  onSurface: '#f2eee9',
  onSurfaceVariant: '#9a9089',
  onSurfaceMuted: '#6b625a',
  onSecondaryFg: '#e6e0d9',

  // Hairlines
  outline: '#4a4440',
  outlineVariant: '#2e2823',

  // Charts
  chart1: '#ff6a1a',
  chart2: '#6b625a',
  chart3: '#b8ada2',
  chart4: '#4a4440',
  chart5: '#8c5a3c',

  // Status pill backgrounds
  statusConnected: '#0e3a1f',
  statusConnecting: '#3a2f0e',
  statusError: '#3a0e13',
  statusIdle: '#2a1a12',
} as const;

export type ColorToken = keyof typeof colors;
