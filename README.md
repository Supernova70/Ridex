<div align="center">
<img src="assets/images/icon.png" width="100" alt="Ridex logo" />

# Ridex

**Your ride. Connected.**

An independent Android companion for the Hero Xtreme 125R.
Navigation on your instrument cluster. Ride recording on your phone.

[Download APK](https://github.com/Supernova70/Ridex/releases/latest) · [Watch the film](https://github.com/Supernova70/Ridex/releases/download/v0.1.6/Ridex-film.mp4) · [Report an issue](https://github.com/Supernova70/Ridex/issues)

![Android](https://img.shields.io/badge/platform-Android-3DDC84) ![Expo](https://img.shields.io/badge/Expo-56-000020) ![License](https://img.shields.io/badge/license-MIT-orange)
</div>

## Built for the ride

- **Connected cockpit** — send navigation cues to a compatible motorcycle cluster over Bluetooth LE.
- **Google Maps bridge** — relay turn notifications from Google Maps to your cluster.
- **In-app navigation** — search destinations and preview routes with OLA Maps and MapLibre.
- **Ride recording** — save GPS tracks, review routes, and explore ride statistics.
- **Updates in the app** — download APK releases from this repository, with checksum, package, and signing-certificate verification before installation.

## Product film

[![Watch the Ridex product film](assets/images/playstore-banner.png)](https://github.com/Supernova70/Ridex/releases/download/v0.1.6/Ridex-film.mp4)

[Watch or download the narrated product film →](https://github.com/Supernova70/Ridex/releases/download/v0.1.6/Ridex-film.mp4)

## Install

Download the APK from [Releases](https://github.com/Supernova70/Ridex/releases/latest), open it on your Android phone, and allow installation when Android prompts you. Grant Bluetooth and location permissions during setup. Google Maps bridge also requires notification access; background ride recording may require battery settings adjustments.

The current APK continues the existing test signing identity for compatibility with earlier installations. It is an early release, not a production-key-signed store build. Existing users should install this release once from GitHub to move to the new update channel. Future update checks use this repository.

Compatibility is focused on the Hero Xtreme 125R cluster; other motorcycles are not guaranteed. Configure routes before riding and interact with the phone only when safely stopped. This project is not affiliated with Hero MotoCorp or Google.

## Development

Use Node.js 22.13 or newer, JDK 17, and an Android SDK configured for React Native development.

```sh
git clone https://github.com/Supernova70/Ridex.git
cd Ridex
npm ci
npx expo run:android
```

A native development build is required; Expo Go cannot load the BLE and updater modules. For subsequent sessions, run `npx expo start --dev-client`.

Enter your own OLA Maps and Protomaps keys in Settings for the map features that require them. Never commit credentials. Ride data is stored locally; map and routing requests use the configured providers.

```sh
npx tsc --noEmit
npm run lint
npm run test:updater
npm run test:updater-flow
npm run test:nav-bridge
npm run test:ride-recording
```

## Architecture

| Area | Responsibility |
| --- | --- |
| `src/app` | Expo Router screens |
| `src/ble` | Cluster connection and navigation packets |
| `src/services` | Navigation, location, and ride persistence |
| `src/state` | Zustand stores |
| `src/update` | GitHub release validation and update flow |
| `modules/ridex-updater` | Native Android download verification and installer |
| `plugins` | Expo native configuration |

Built with Expo 56, React Native 0.85, TypeScript, MapLibre, SQLite, and Zustand.

## Releases

The canonical source and APK releases live in **Supernova70/Ridex**. Stable release tags use `vX.Y.Z`, with an APK named `RideX-Companion-vX.Y.Z.apk`. Increment the app version and Android version code for every release. Preserve the signing identity when updating existing installations, and keep all signing credentials private.

## Contributing

Issues and pull requests are welcome. Describe the problem, include reproducible steps, and keep changes focused. For device issues, include the phone, Android version, motorcycle model, and app version. Remove personal locations and credentials from reports.

## License and credits

Source code is available under the [MIT License](LICENSE). Third-party navigation assets retain their bundled licenses and notices. Branding and promotional media are excluded from the source-code license. Film music: *Cat Walk* by Arulo, used under the [Mixkit Stock Music Free License](https://mixkit.co/license/#musicFree). Narration is synthetic.
