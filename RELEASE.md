## 🎸 yargDash 1.5.0

Make your own charts 🪄

### 🪄 New: Make a chart

A new **Make** tab (on the YARG computer) turns any song's audio into a YARG chart:

- 🎵 **Drop in an mp3** (or m4a, flac, wav, ogg…). Optionally add the song's **Guitar Pro tab** and its **lyrics** (paste them, or look them up on LRCLIB), then click **Start**
- 👂 **It listens**: splits the song into stems, finds the beat and bar lines, the drum hits (kick, snare, cymbals, toms), the bass and guitar notes, the singer's pitch, where each lyric word is sung, and the song's sections. A few minutes a song, all on your computer
- 🥁🎸🎤 **Charts every part**: drums, guitar, bass, keys (when there are keys to hear) and vocals with pitch and lyrics, Expert down to Easy. With a tab, guitar and bass come from its notes, and its drum track helps place the drum hits
- ✏️ **Edit it**: a timeline with the waveform, beat grid and notes (vocals as a piano roll over the singer's pitch), a highway preview of how it plays, and a stem player with metronome, mute/solo and slow-down. Fix the beat grid, notes, syllables, spoken lines, star power and solos. Undo/redo, and it saves as you go
- 📤 **Send to YARG** writes the finished song into YARG's song folder

The first time, **Install the chart tools** from the Make tab. It needs Python 3.9–3.13 (from python.org or Homebrew) and downloads a few GB (mostly PyTorch).

What to expect: the timing comes out close, while lanes, chords and vocal pitch are a first draft to fix up. A tab makes guitar and bass much better.

### ✨ Also new

- 🎹 **Piano tabs with a track per hand** (Right/Left, [R]/[L], RH/LH) show as one Keys part with both hands
- 🛣️ **Lanes shows while practising**

### 🛠️ Fixed

- 📏 Songs whose vocals or sections end early no longer lose the beat grid before the last notes
- 🎯 Tabs line up better on songs with keys

### ⬇️ Download

| | |
|---|---|
| 🍎 macOS, Apple Silicon | `yargDash-1.5.0-mac-arm64.dmg` |
| 🍏 macOS, Intel | `yargDash-1.5.0-mac-x64.dmg` |
| 🪟 Windows | `yargDash-Setup-1.5.0.exe` |
| 🐧 Linux | `.AppImage` (updates itself) or `.deb` |

Windows and Linux (AppImage) update themselves. On macOS, install the new version over the old one; your tabs and settings stay.

### 🔐 First launch

The app isn't signed by Apple or Microsoft, so the first launch needs one extra step:

- 🍎 **macOS**: open the app; when macOS refuses, go to *System Settings → Privacy & Security* and click **Open Anyway**. If macOS says the app is damaged, run `xattr -cr /Applications/yargDash.app` in Terminal and open it again. Allow incoming connections and local network access when asked 📶.
- 🪟 **Windows**: if SmartScreen warns about an unknown publisher, click *More info → Run anyway*. Allow it through the firewall on private networks.

Rock on 🤘
