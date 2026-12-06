export const fonts = {
  display: 'SpaceGrotesk_500Medium',
  displayBold: 'SpaceGrotesk_700Bold',
  body: 'Inter_400Regular',
  bodyBold: 'Inter_600SemiBold',
  mono: 'GeistMono_400Regular',
  monoBold: 'GeistMono_500Medium',
} as const;

export const typography = {
  hero: { fontFamily: fonts.displayBold, fontSize: 56, letterSpacing: -1 },
  display: { fontFamily: fonts.display, fontSize: 32, letterSpacing: -0.5 },
  title: { fontFamily: fonts.bodyBold, fontSize: 18, letterSpacing: 0 },
  body: { fontFamily: fonts.body, fontSize: 14, letterSpacing: 0 },
  bodySmall: { fontFamily: fonts.body, fontSize: 12, letterSpacing: 0.2 },
  label: { fontFamily: fonts.bodyBold, fontSize: 11, letterSpacing: 1.5 },
  // Uppercase mono micro-label — the "01 / DASHBOARD" eyebrow used across the redesign.
  eyebrow: { fontFamily: fonts.mono, fontSize: 11, letterSpacing: 1.6 },
  eyebrowSmall: { fontFamily: fonts.mono, fontSize: 9, letterSpacing: 1.4 },
  mono: { fontFamily: fonts.mono, fontSize: 14, letterSpacing: 0 },
  monoLarge: { fontFamily: fonts.monoBold, fontSize: 18, letterSpacing: 0 },
} as const;

export type TypographyToken = keyof typeof typography;
