## 🎸 yargDash 1.5.3

The Encore instrument filter shows what it found 🔎

### 🛠️ Fixed

- 🔎 **Encore search shows every part a chart has.** With an instrument picked, some results looked like they didn't have it (a drums search showing guitar-only charts) because their charter never gave that part a difficulty. Parts are now shown from the notes the chart actually has; a part without a difficulty shows without a tier.

### 🪄 New in 1.5

**Make a chart**: turn any song's audio into a YARG chart (drums, guitar, bass, keys and vocals with pitch and lyrics), fix it up in the editor and send it to YARG. See the [1.5.0 release](https://github.com/lilBadWolf/yargDash/releases/tag/v1.5.0).

### ⬇️ Download

| | |
|---|---|
| 🍎 macOS, Apple Silicon | `yargDash-1.5.3-mac-arm64.dmg` |
| 🍏 macOS, Intel | `yargDash-1.5.3-mac-x64.dmg` |
| 🪟 Windows | `yargDash-Setup-1.5.3.exe` |
| 🐧 Linux | `.AppImage` (updates itself) or `.deb` |

Windows and Linux (AppImage) update themselves. On macOS, install the new version over the old one; your tabs and settings stay.

### 🔐 First launch

The app isn't signed by Apple or Microsoft, so the first launch needs one extra step:

- 🍎 **macOS**: open the app; when macOS refuses, go to *System Settings → Privacy & Security* and click **Open Anyway**. If macOS says the app is damaged, run `xattr -cr /Applications/yargDash.app` in Terminal and open it again. Allow incoming connections and local network access when asked 📶.
- 🪟 **Windows**: if SmartScreen warns about an unknown publisher, click *More info → Run anyway*. Allow it through the firewall on private networks.

Rock on 🤘
