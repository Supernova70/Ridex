// Ola's localized styles are available only in the light theme.
export const mapStyles = {
  dark: 'Dark', light: 'Light', hi: 'Hindi', mr: 'Marathi', kn: 'Kannada',
  te: 'Telugu', ta: 'Tamil', ml: 'Malayalam', sa: 'Sanskrit', ur: 'Urdu',
  gu: 'Gujarati', or: 'Odia', bn: 'Bengali',
};
export type MapStyle = keyof typeof mapStyles;

export function savedMapStyle(value: unknown): MapStyle {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(mapStyles, value) ? value as MapStyle : 'dark';
}

export function mapSources(style: MapStyle, olaKey: string, backupEnabled: boolean, protoKey: string) {
  const variant = style === 'dark' ? 'dark-standard'
    : style === 'light' ? 'light-standard' : 'light-standard-' + style;
  const sources = [];
  if (olaKey.trim()) {
    sources.push({
      credit: '© Ola Maps',
      url: 'https://api.olamaps.io/tiles/vector/v1/styles/default-' + variant + '/style.json',
      auth: {
        id: 'ridex-ola', name: 'api_key', value: olaKey.trim(),
        match: /^https:\/\/api\.olamaps\.io\/tiles\//,
      },
    });
  }
  if (backupEnabled && protoKey.trim()) {
    sources.push({
      credit: 'Backup · © Protomaps · © OpenStreetMap',
      url: 'https://api.protomaps.com/styles/v4/' + (style === 'dark' ? 'dark' : 'light') + '/en.json',
      auth: {
        id: 'ridex-protomaps', name: 'key', value: protoKey.trim(),
        match: /^https:\/\/api\.protomaps\.com\//,
      },
    });
  }
  return sources;
}
