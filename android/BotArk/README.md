# BotArk for Android (Native Jetpack Compose · Zero-Server Companion)

<div align="center">
  <table>
    <tr>
      <td align="center" width="25%">
        <img src="../../docs/assets/android-onboarding.png" width="100%" alt="BotArk Android Onboarding" /><br />
        <sub><b>QR Pairing</b></sub>
      </td>
      <td align="center" width="25%">
        <img src="../../docs/assets/android-synced.png" width="100%" alt="BotArk Android Live Sync" /><br />
        <sub><b>5-Platform List</b></sub>
      </td>
      <td align="center" width="25%">
        <img src="../../docs/assets/android-chat.png" width="100%" alt="BotArk Android Chat & Approvals" /><br />
        <sub><b>Chat &amp; Approvals</b></sub>
      </td>
      <td align="center" width="25%">
        <img src="../../docs/assets/android-sync-settings.png" width="100%" alt="BotArk Android Zero-Server Sync" /><br />
        <sub><b>Zero-Server Sync</b></sub>
      </td>
    </tr>
  </table>
</div>

Native **Jetpack Compose + Material 3 (Kotlin · Android 8.0+ / API 26+)** companion app for **BotArk Desktop**, matching BotArk for iOS pixel-for-pixel with **100% Zero-Server** sync and **zero Google Play Services dependency** (CameraX + offline ZXing QR scanner works on every Android device, including HarmonyOS / HyperOS / ColorOS / OriginOS).

## ✨ Two Zero-Server Sync Channels

1. **Channel 1 — Instant QR Pairing over LAN / Hotspot / Tailscale (All 5 Platforms)**
   - On BotArk Desktop, click the **QR icon** in the left sidebar (or **Settings → 手机扫码同步**) and turn on the local sync bridge (`0.0.0.0:19472`).
   - Scan the QR code with **BotArk for Android**.
   - Automatically probes all LAN and Tailscale IPs in parallel, completes a single-use pairing handshake, stores the per-device Bearer token in **Android Keystore (`EncryptedSharedPreferences`)**, and streams synced platforms (`Grok Bot`, `Meta Muse`, `ChatGPT Dot`, `Hark`, `Hermes`, `Today`, `Orca`, and more) + 1-tap security approvals live over WebSocket.
   - **Collaboration Rooms (协作群)**: continue desktop rooms with live turn/task progress, `@mention` briefs and stop controls, or tap **+** in the Rooms tab to create a new room on the paired desktop (2–6 connected desktop bots, optional initial goal, auto/manual reply mode, 1–24 turn limit). Orca and Today bots are 1-1 only and phone-local standalone bots are excluded. Room creation is gated by the desktop's `room-create-v1` capability, so the entry is hidden when paired with an older desktop.

2. **Channel 2 — Encrypted Offline Sync Bundle (`.botark-sync`) & Hermes Direct Mode**
   - Import **AES-256-GCM** encrypted `.botark-sync` files transferred over USB, Quick Share, or messaging apps without needing the same Wi-Fi.
   - Opt-in encrypted Hermes credentials are decrypted into **Android Keystore**, enabling direct native SSE chat with remote Hermes API servers even when your Mac/PC is asleep — plus manual standalone Hermes server onboarding without a computer.

## 🛠️ Install or Build from Source

### Option 1: Direct APK Install (Fastest)
Download `BotArk-<version>-android.apk` directly from [**GitHub Releases**](https://github.com/qybaihe/botark/releases/latest) and install on any Android 8.0+ phone. Release APKs are non-debuggable `release` builds signed with the persistent BotArk upload key, so later releases upgrade in place without wiping paired-device tokens. (Very old debug-signed test builds from before the release-signing switch need a one-time uninstall.)

### Option 2: Build from Source with Gradle / Android Studio

Debug build (development only — **never publish a debug APK**):

```bash
cd android/BotArk
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

The compiled debug APK is output at `app/build/outputs/apk/debug/app-debug.apk`. To install onto a USB-connected phone:

```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

### Release Builds & Persistent Upload Key

Both `versionName` and `versionCode` are derived from the repository's root `package.json`
(never hardcoded in `app/build.gradle.kts`):

- `versionName` = package.json `version` (for example `0.22.1`)
- `versionCode` = `major * 1_000_000 + minor * 1_000 + patch` (for example `22001`)

`scripts/android-version.mjs` computes the same pair in CI, and Gradle rejects mismatched
`-PbotarkVersionName` / `-PbotarkVersionCode` overrides. `assembleRelease` refuses to run
unless a persistent upload keystore is provided — there is no debug-key fallback.

Generate the upload keystore **once** and keep it plus its passwords in a password
manager. Never commit the keystore; losing it means future releases cannot upgrade
existing installs (users would have to uninstall and re-pair):

```bash
PASS='<strong-upload-password>'
keytool -genkeypair -v \
  -keystore botark-upload.jks -alias botark \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass "$PASS" -keypass "$PASS" \
  -dname 'CN=BotArk, OU=Mobile, O=BotArk, C=JP'
# For GitHub Actions: base64-encode it as one line
base64 -w0 botark-upload.jks
```

Modern `keytool` creates a PKCS12 keystore, which uses the store password for the key
too — set `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_PASSWORD` to the same value (or
pass `-storetype JKS` if you need distinct passwords).

Configure these **GitHub Actions repository secrets** in the repository that runs the
release workflow (`qybaihe/botark`):

| Secret | Value |
| :--- | :--- |
| `ANDROID_KEYSTORE_BASE64` | single-line base64 of `botark-upload.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | keystore password |
| `ANDROID_KEY_ALIAS` | key alias (e.g. `botark`) |
| `ANDROID_KEY_PASSWORD` | key password |

The release workflow decodes the keystore into `$RUNNER_TEMP`, builds
`:app:testDebugUnitTest :app:assembleRelease`, verifies the APK with `apksigner` and
`aapt dump badging` (it must be signed, **not** `android:debuggable`, and carry the
package.json version), uploads the exact `BotArk-<version>-android.apk` asset, and
deletes the decoded keystore afterwards. PR CI (`.github/workflows/ci.yml`) compiles and
unit-tests the Android app with `assembleDebug`; signing secrets are not needed there.
If the Android job fails, the desktop release still publishes so installers are not
stranded in a draft (the missing APK is reported as a workflow warning/error).

Local release build:

```bash
export ANDROID_KEYSTORE_PATH=/secure/path/botark-upload.jks
export ANDROID_KEYSTORE_PASSWORD='<store-password>'
export ANDROID_KEY_ALIAS=botark
export ANDROID_KEY_PASSWORD='<key-password>'
cd android/BotArk
./gradlew :app:testDebugUnitTest :app:assembleRelease
# signed APK: app/build/outputs/apk/release/app-release.apk
```

## 🔐 Security Model
- **Zero Cloud Servers & Zero GMS**: 100% local LAN / Hotspot / Tailscale / offline file transfer; CameraX + ZXing runs completely offline.
- **3-Way Binary-Compatible AES-256-GCM**: Verified by unit tests (`SyncProtocolTest.kt`) against exact Node.js (`mobileSyncCrypto.ts`) and Swift CryptoKit (`SyncCrypto.swift`) vectors.
- **Android Keystore Vault**: Device tokens and Hermes API keys are stored encrypted via Jetpack Security `EncryptedSharedPreferences` (`AES256_GCM`).
