## 🎸 yargDash 1.5.1

Make a chart: tabs stay put, drums on the beat 🥁

### 🛠️ Fixed

- 🎸 **A tab added to a chart project stays with the song.** Rename the song after adding its tab (easy to do on the new setup screen, when the name guessed from the file is off) and the tab follows it, and **Send to YARG** files it under the song's final name, so the Tab and Keys views have it straight away.
- 🥁 **Drum hits are charted on time.** Every drum hit was heard about 25 ms early; they now land where they're played.

### 🪄 New in 1.5

**Make a chart**: turn any song's audio into a YARG chart (drums, guitar, bass, keys and vocals with pitch and lyrics), fix it up in the editor and send it to YARG. See the [1.5.0 release](https://github.com/lilBadWolf/yargDash/releases/tag/v1.5.0).

### ⬇️ Download

| | |
|---|---|
| 🍎 macOS, Apple Silicon | `yargDash-1.5.1-mac-arm64.dmg` |
| 🍏 macOS, Intel | `yargDash-1.5.1-mac-x64.dmg` |
| 🪟 Windows | `yargDash-Setup-1.5.1.exe` |
| 🐧 Linux | `.AppImage` (updates itself) or `.deb` |

Windows and Linux (AppImage) update themselves. On macOS, install the new version over the old one; your tabs and settings stay.

### 🔐 First launch

The app isn't signed by Apple or Microsoft, so the first launch needs one extra step:

- 🍎 **macOS**: open the app; when macOS refuses, go to *System Settings → Privacy & Security* and click **Open Anyway**. If macOS says the app is damaged, run `xattr -cr /Applications/yargDash.app` in Terminal and open it again. Allow incoming connections and local network access when asked 📶.
- 🪟 **Windows**: if SmartScreen warns about an unknown publisher, click *More info → Run anyway*. Allow it through the firewall on private networks.

Rock on 🤘
