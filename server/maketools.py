#!/usr/bin/env python3
"""yargDash chart maker: the audio analysis (run by server/make.mjs, in the chart tools' own Python environment).

  python maketools.py check                                   which tools are installed (JSON)
  python maketools.py stems  <audio.wav> <outdir>              Demucs (htdemucs_6s): drums bass vocals guitar piano other .wav
  python maketools.py beats  <audio.wav> <out.json>            Beat This!: beats and downbeats (s)
  python maketools.py drums  <drums.wav> <out.json>            drum hits: [t, kind, strength] kind: kick snare hat ride crash tom1 tom2 tom3
  python maketools.py pitch  <stem.wav> <out.json> [fmin fmax] CREPE: the pitch every 10 ms (MIDI note, 0 = none) and how sure
  python maketools.py words  <vocals.wav> <out.json> [lyrics.txt] [model]  Whisper: words with times, split into syllables
  python maketools.py onsets <stem.wav> <out.json>             note starts (s), for lining a Guitar Pro tab up with the audio
  python maketools.py bassnotes <bass.wav> <out.json>          where the bass starts each note (a trained network)
  python maketools.py sections <audio.wav> <beats.json> <out.json>  where the music changes (bar numbers) and which parts repeat

Progress goes to stdout as lines "@progress <0..1> <text>"; a failure is "@error <text>" and exit code 1.
Every input is a WAV the server decoded with ffmpeg (44.1 kHz), so no tool here needs ffmpeg itself.
"""
import json
import math
import os
import sys


def progress(f, text=''):
    print(f'@progress {max(0.0, min(1.0, f)):.3f} {text}', flush=True)


def fail(text):
    print(f'@error {text}', flush=True)
    sys.exit(1)


def save(path, obj):
    tmp = path + '.part'
    with open(tmp, 'w') as f:
        json.dump(obj, f, separators=(',', ':'))
    os.replace(tmp, path)


def device():
    import torch
    if torch.backends.mps.is_available():
        return 'mps'
    if torch.cuda.is_available():
        return 'cuda'
    return 'cpu'


def load_mono(path, sr=None):
    import numpy as np
    import soundfile as sf
    a, rate = sf.read(path, dtype='float32', always_2d=True)
    a = a.mean(axis=1)
    if sr and rate != sr:
        from scipy.signal import resample_poly
        g = math.gcd(int(rate), int(sr))
        a = resample_poly(a, sr // g, rate // g).astype(np.float32)
        rate = sr
    return a, rate


def stft_mag(a, sr, n_fft=2048, hop=441):
    import numpy as np
    n = 1 + max(0, (len(a) - n_fft) // hop)
    win = np.hanning(n_fft).astype(np.float32)
    frames = np.lib.stride_tricks.sliding_window_view(a, n_fft)[::hop][:n] * win
    out = np.empty((n, n_fft // 2 + 1), dtype=np.float32)
    step = 4096
    for i in range(0, n, step):
        out[i:i + step] = np.abs(np.fft.rfft(frames[i:i + step], axis=1))
    return out, np.fft.rfftfreq(n_fft, 1 / sr), sr / hop


def peaks(x, fps, thresh, min_gap=0.03, avg=0.1):
    """local maxima of x above a running mean + thresh, at least min_gap s apart"""
    import numpy as np
    w = max(1, int(avg * fps))
    mean = np.convolve(x, np.ones(2 * w + 1) / (2 * w + 1), 'same')
    out, last = [], -1e9
    for i in range(1, len(x) - 1):
        if x[i] >= x[i - 1] and x[i] > x[i + 1] and x[i] > mean[i] + thresh and (i - last) / fps >= min_gap:
            out.append(i)
            last = i
    return out


# ---------------------------------------------------------------- check
def cmd_check():
    have = {}
    for mod in ['numpy', 'scipy', 'soundfile', 'torch', 'demucs', 'beat_this', 'torchcrepe', 'whisper', 'pyphen']:
        try:
            __import__(mod)
            have[mod] = True
        except Exception:
            have[mod] = False
    dev = None
    if have['torch']:
        try:
            dev = device()
        except Exception:
            dev = 'cpu'
    print(json.dumps({'python': sys.version.split()[0], 'have': have, 'device': dev}))


# ---------------------------------------------------------------- stems
def cmd_stems(audio, outdir):
    import re
    import subprocess
    os.makedirs(outdir, exist_ok=True)
    progress(0, 'Loading the separation model')
    dev = device()
    # demucs writes <out>/<model>/<track>/<stem>.wav; the --filename template puts them straight in outdir/tmp
    tmp = os.path.join(outdir, '.demucs')
    cmd = [sys.executable, '-m', 'demucs', '-n', 'htdemucs_6s', '-d', dev, '-o', tmp, '--filename', '{stem}.{ext}', audio]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0)
    buf, last = b'', ''
    while True:
        ch = p.stdout.read(256)
        if not ch:
            break
        buf += ch
        parts = re.split(rb'[\r\n]', buf)
        buf = parts.pop()
        for line in parts:
            s = line.decode('utf-8', 'replace')
            m = re.search(r'(\d+)%\|', s)
            if m:
                progress(int(m.group(1)) / 100 * 0.97, 'Separating the instruments')
            elif s.strip():
                last = s.strip()
    if p.wait() != 0:
        fail(f'Demucs failed: {last}')
    src = os.path.join(tmp, 'htdemucs_6s')
    for stem in ['drums', 'bass', 'vocals', 'guitar', 'piano', 'other']:
        f = os.path.join(src, f'{stem}.wav')
        if not os.path.exists(f):
            fail(f'Demucs made no {stem} stem')
        os.replace(f, os.path.join(outdir, f'{stem}.wav'))
    import shutil
    shutil.rmtree(tmp, ignore_errors=True)
    progress(1, 'Separated')


# ---------------------------------------------------------------- beats
def cmd_beats(audio, out):
    progress(0, 'Loading the beat tracker')
    from beat_this.inference import File2Beats
    dev = device()
    try:
        f2b = File2Beats(checkpoint_path='final0', device=dev, dbn=False)
        progress(0.3, 'Finding the beats')
        beats, downbeats = f2b(audio)
    except Exception:
        if dev == 'cpu':
            raise
        f2b = File2Beats(checkpoint_path='final0', device='cpu', dbn=False)
        progress(0.3, 'Finding the beats')
        beats, downbeats = f2b(audio)
    save(out, {'beats': [round(float(b), 4) for b in beats], 'downbeats': [round(float(b), 4) for b in downbeats]})
    progress(1, f'{len(beats)} beats')


# ---------------------------------------------------------------- drums
# Hits are found where the sound jumps (16 bands, 10 ms frames), and each is sorted by a small network trained on
# Rock Band charts against their own drum recordings (makedrums.json: the sound 20 ms before to 100 ms after the hit
# -> any / kick / snare / cymbal / tom, which cymbal: hi-hat / ride / crash, which tom: high / mid / low).
D_HOP, D_NFFT, D_SR = 441, 2048, 44100
D_CTX = (-2, 10)


def drum_bands(a):
    import numpy as np
    edges = np.geomspace(30, 16000, 17)
    n = 1 + max(0, (len(a) - D_NFFT) // D_HOP)
    win = np.hanning(D_NFFT).astype(np.float32)
    fr = np.lib.stride_tricks.sliding_window_view(a, D_NFFT)[::D_HOP][:n]
    f = np.fft.rfftfreq(D_NFFT, 1 / D_SR)
    idx = [np.where((f >= edges[i]) & (f < edges[i + 1]))[0] for i in range(16)]
    B = np.empty((n, 16), np.float32)
    for s in range(0, n, 4096):
        M = np.abs(np.fft.rfft(fr[s:s + 4096] * win, axis=1)) ** 2
        for i, ix in enumerate(idx):
            B[s:s + 4096, i] = M[:, ix].mean(1)
    return 10 * np.log10(B + 1e-10)


def drum_candidates(B, thr=0.025):
    import numpy as np
    fl = np.maximum(0, np.diff(B, axis=0, prepend=B[:1]))
    fl = fl / (np.percentile(fl, 99, axis=0) + 1e-6)
    tot = fl.mean(1)
    w = 8
    mean = np.convolve(tot, np.ones(2 * w + 1) / (2 * w + 1), 'same')
    out, last = [], -99
    for i in range(1, len(tot) - 1):
        if tot[i] >= tot[i - 1] and tot[i] > tot[i + 1] and tot[i] > mean[i] + thr and i - last >= 2:
            out.append(i)
            last = i
    return np.array(out, dtype=int), tot


def drum_features(B, idx, tot):
    import numpy as np
    med = np.median(B, 0)
    sd = B.std(0) + 1e-6
    Z = (B - med) / sd
    pad = np.pad(Z, ((-D_CTX[0], D_CTX[1]), (0, 0)), mode='edge')
    width = D_CTX[1] - D_CTX[0]
    X = np.stack([pad[i:i + width].ravel() for i in idx]) if len(idx) else np.zeros((0, 16 * width), np.float32)
    return np.concatenate([X, tot[idx, None] / (np.percentile(tot, 99) + 1e-6)], 1).astype(np.float32)


def run_net(name, X):
    """one of our small trained networks (makedrums.json / makebass.json, next to this file) on features X"""
    import numpy as np
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), name)) as fh:
        m = json.load(fh)
    h = (X - np.array(m['mu'], np.float32)) / np.array(m['sd'], np.float32)
    layers = m['layers']
    for k, (w, b) in enumerate(layers):
        h = h @ np.array(w, np.float32).T + np.array(b, np.float32)
        if k < len(layers) - 1:
            h = np.maximum(h, 0)
    return h


def cmd_bassnotes(path, out):
    """Where the bass starts each note: jumps in the bass stem's sound, kept by a network trained on Rock Band bass
    charts against Demucs's bass stems (makebass.json)."""
    import numpy as np
    progress(0, 'Finding the bass notes')
    a, _ = load_mono(path, D_SR)
    B = drum_bands(a)
    idx, tot = drum_candidates(B, 0.02)
    X = drum_features(B, idx, tot)
    p = 1 / (1 + np.exp(-run_net('makebass.json', X)[:, 0])) if len(idx) else np.zeros(0)
    keep = [(round(i * D_HOP / D_SR, 4), round(float(q), 3)) for i, q in zip(idx, p) if q > 0.4]
    save(out, {'starts': [k[0] for k in keep], 'conf': [k[1] for k in keep]})
    progress(1, f'{len(keep)} bass notes')

# ---------------------------------------------------------------- guitar (and keys) notes
G_MIDI = list(range(36, 90))  # C2..F6


def g_salience(a, nfft=8192):
    """every 10 ms: how strongly each pitch C2..F6 sounds (its first 5 harmonics summed in a log spectrum)"""
    import numpy as np
    m = np.array(G_MIDI)
    n = 1 + max(0, (len(a) - nfft) // D_HOP)
    win = np.hanning(nfft).astype(np.float32)
    fr = np.lib.stride_tricks.sliding_window_view(np.pad(a, (nfft // 2 - 1024, 0)), nfft)[::D_HOP][:n]
    nb = nfft // 2 + 1
    W = np.zeros((nb, len(m)), np.float32)
    for j, f0 in enumerate(440 * 2 ** ((m - 69) / 12)):
        for h in range(1, 6):
            b = int(round(h * f0 / (D_SR / nfft)))
            if b < nb - 1:
                for d, w in ((-1, 0.5), (0, 1.0), (1, 0.5)):
                    W[b + d, j] += w * 0.8 ** (h - 1)
    S = np.empty((n, len(m)), np.float32)
    for s in range(0, n, 2048):
        S[s:s + 2048] = np.log1p(np.abs(np.fft.rfft(fr[s:s + 2048] * win, axis=1)) * 20) @ W
    return S


def g_extra(S, idx):
    """per candidate: how much the chord changed, how much new pitch arrived, and the pitches after it (z-scored)"""
    import numpy as np
    m = np.array(G_MIDI)
    C = np.zeros((len(S), 12), np.float32)
    for j, x in enumerate(m):
        C[:, x % 12] += S[:, j]
    n = len(S)
    out = []
    for i in idx:
        a = C[max(0, i - 8):max(1, i - 1)].mean(0)
        b = C[min(n - 1, i + 2):min(n, i + 10)].mean(0)
        cos = float(a @ b / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-6))
        sa = S[min(n - 1, i + 2):min(n, i + 12)].mean(0)
        sb = S[max(0, i - 8):max(1, i - 1)].mean(0) if i > 1 else sa
        z = (sa - sa.mean()) / (sa.std() + 1e-6)
        out.append(np.concatenate([[1 - cos, float(np.maximum(0, sa - sb).mean())], z]))
    return np.nan_to_num(np.array(out, np.float32).reshape(len(idx), 2 + len(m)))


def cmd_guitarnotes(path, out, thresh='0.3', mix=None):
    """The notes a guitar (or keys) stem plays: where each starts (a network trained on Rock Band guitar charts against
    Demucs's guitar stems: makeguitar.json), how long it rings, its lowest strong pitch (what lanes move by), whether
    it's the same sound as the note before, and whether a fifth sounds above it (a power chord)."""
    import numpy as np
    progress(0, 'Listening to the guitar')
    a, _ = load_mono(path, D_SR)
    B = drum_bands(a)
    progress(0.3, 'Hearing its pitches')
    S = g_salience(a)
    idx, tot = drum_candidates(B, 0.015)
    if not len(idx):
        save(out, {'notes': []})
        return
    X = np.concatenate([drum_features(B, idx, tot), g_extra(S, idx)], 1)
    p = 1 / (1 + np.exp(-run_net('makeguitar.json', X)[:, 0]))
    keep = [k for k in range(len(idx)) if p[k] > float(thresh)]
    loud = B.mean(1)
    quiet = np.percentile(loud, 20)
    # how loud the part is against the whole song (a stem that's nearly silent has nothing to chart), and a floor
    # for its notes: quieter than 30 dB under its loud parts is bleed from the other instruments
    rms = lambda x: float(20 * np.log10(np.sqrt(np.mean(x.astype(np.float64) ** 2)) + 1e-9))
    level = rms(a) - (rms(load_mono(mix, D_SR)[0]) if mix else 0)
    floor = np.percentile(loud, 95) - 30
    keep = [k for k in keep if loud[idx[k]:idx[k] + 4].max() > floor]
    notes = []
    prev = None
    for n, k in enumerate(keep):
        i = idx[k]
        nxt = idx[keep[n + 1]] if n + 1 < len(keep) else len(B)
        s = X[k, -len(G_MIDI):]
        top = s.max()
        j = next((j for j in range(1, len(s) - 1) if s[j] >= top - 0.5 and s[j] >= s[j - 1] and s[j] >= s[j + 1]), int(np.argmax(s)))
        # rings until it's 12 dB under its start (or the room's quiet), or the next note
        pk = loud[i:min(len(loud), i + 4)].max()
        e = i + 2
        while e < nxt and loud[e] > max(pk - 12, quiet):
            e += 1
        same = prev is not None and float(s @ prev / (np.linalg.norm(s) * np.linalg.norm(prev) + 1e-6)) > 0.85
        fifth = j + 7 < len(s) and s[j + 7] > top - 1.0
        notes.append([round(i * D_HOP / D_SR, 4), round((e - i) * D_HOP / D_SR, 3), G_MIDI[j], int(same), int(fifth), round(float(p[k]), 3)])
        prev = s
    save(out, {'notes': notes, 'fields': ['t', 'dur', 'pitch', 'same', 'fifth', 'conf'], 'level': round(level, 1)})
    progress(1, f'{len(notes)} notes')


def cmd_drums(path, out):
    import numpy as np
    progress(0, 'Listening to the drums')
    a, _ = load_mono(path, D_SR)
    B = drum_bands(a)
    progress(0.5, 'Finding the hits')
    idx, tot = drum_candidates(B)
    X = drum_features(B, idx, tot)
    h = run_net('makedrums.json', X)
    sig = 1 / (1 + np.exp(-h[:, :5]))
    cym = h[:, 5:8].argmax(1)
    tom = h[:, 8:11].argmax(1)
    hits = []
    for k, i in enumerate(idx):
        if sig[k, 0] < 0.4:
            continue
        # (+25 ms: a frame's time is where its window starts, so a hit shows up that much early; measured against
        # Harmonix drum charts)
        t = round(i * D_HOP / D_SR + 0.025, 4)
        st = round(float(sig[k, 0] * min(1.5, tot[i] / (np.percentile(tot, 99) + 1e-6))), 3)
        if sig[k, 1] > 0.5:
            hits.append([t, 'kick', st])
        if sig[k, 2] > 0.5:
            hits.append([t, 'snare', st])
        if sig[k, 3] > 0.5:
            hits.append([t, ['hat', 'ride', 'crash'][cym[k]], st])
        if sig[k, 4] > 0.5:
            hits.append([t, ['tom1', 'tom2', 'tom3'][tom[k]], st])
    save(out, {'hits': hits})
    progress(1, f'{len(hits)} hits')


# ---------------------------------------------------------------- pitch
def cmd_pitch(path, out, fmin=65.0, fmax=1000.0):
    import numpy as np
    import torch
    import torchcrepe
    progress(0, 'Loading the pitch tracker')
    fmin = max(32.71, float(fmin))  # (CREPE's lowest note is C1: below it, it answers nothing)
    a, sr = load_mono(path, 16000)
    rms_hop = 160
    n = len(a) // rms_hop
    rms = np.sqrt((a[:n * rms_hop].reshape(n, rms_hop) ** 2).mean(axis=1) + 1e-12)
    # CREPE's small model on the CPU: the full one takes over an hour a song on the CPU and can crash the Apple GPU
    # outright; on a separated stem the small one hears the notes well enough (and the editor shows its curve)
    x = torch.from_numpy(a)[None]
    chunk = 16000 * 30
    f0s, pers = [], []
    for k in range(0, x.shape[1], chunk):
        progress(0.05 + 0.9 * k / x.shape[1], 'Following the pitch')
        part = x[:, k:k + chunk]
        f0, per = torchcrepe.predict(part, 16000, 160, float(fmin), float(fmax), 'tiny', batch_size=512,
                                     device='cpu', return_periodicity=True, pad=True)
        f0s.append(f0[0].cpu().numpy())
        pers.append(per[0].cpu().numpy())
    f0 = np.nan_to_num(np.concatenate(f0s), nan=0.0)
    per = np.nan_to_num(np.concatenate(pers), nan=0.0)
    from scipy.signal import medfilt
    per = medfilt(per, 3)
    m = min(len(f0), len(rms))
    f0, per, rms = f0[:m], per[:m], rms[:m]
    db = 20 * np.log10(rms + 1e-9)
    quiet = db < max(-50.0, np.percentile(db, 95) - 35)
    midi = 69 + 12 * np.log2(np.maximum(f0, 1) / 440)
    midi[(per < 0.45) | quiet] = 0
    save(out, {'hop': 0.01, 'midi': [round(float(v), 2) for v in midi], 'conf': [round(float(v), 2) for v in per],
               'db': [round(float(v), 1) for v in db]})
    progress(1, 'Pitch done')


# ---------------------------------------------------------------- words
def syllables_for(words, lang='en_US'):
    try:
        import pyphen
        hy = pyphen.Pyphen(lang=lang if lang in pyphen.LANGUAGES else 'en_US')
    except Exception:
        hy = None
    for w in words:
        core = ''.join(ch for ch in w['w'] if ch.isalpha() or ch in "'")
        w['syl'] = [x for x in hy.inserted(core).split('-') if x] if hy and len(core) > 3 else [core or w['w']]


def cmd_words(path, out, lyrics_file=None, model='small'):
    """Where each word is sung. With the lyrics: forced alignment (the MMS aligner places the known words in the
    vocals); without: Whisper listens for them."""
    text = ''
    if lyrics_file and os.path.exists(lyrics_file):
        with open(lyrics_file) as fh:
            text = fh.read().strip()
    if text:
        try:
            return align_words(path, out, text)
        except Exception as e:
            print(f'forced alignment failed ({type(e).__name__}: {e}); listening instead', flush=True)
    import numpy as np
    progress(0, 'Loading the speech model')
    import whisper
    a, _ = load_mono(path, 16000)
    ascii_share = sum(ch.isascii() for ch in text) / max(1, len(text))
    m = whisper.load_model(model, device='cpu')  # (Whisper on Apple's GPU is unreliable; the CPU is fine for one song)
    progress(0.15, 'Listening for the words')
    r = m.transcribe(a.astype(np.float32), word_timestamps=True, initial_prompt=' '.join(text.split())[:800] or None,
                     language='en' if text and ascii_share > 0.97 else None, condition_on_previous_text=False,
                     fp16=False, verbose=None, no_speech_threshold=0.5)
    words = []
    for seg in r.get('segments', []):
        for w in seg.get('words', []) or []:
            t = w['word'].strip()
            if t:
                words.append({'w': t, 's': round(float(w['start']), 3), 'e': round(float(w['end']), 3), 'p': round(float(w.get('probability', 0)), 2)})
    syllables_for(words, r.get('language') or 'en')
    save(out, {'language': r.get('language'), 'how': 'heard', 'words': words})
    progress(1, f'{len(words)} words')


def align_words(path, out, text):
    import unicodedata
    import torch
    import torchaudio
    progress(0, 'Loading the aligner')
    bundle = torchaudio.pipelines.MMS_FA
    dev = device()
    # (with the "star" token: singing that isn't in the lyrics (ad-libs, shouts, a chorus sung more times than written)
    # is matched to it, rather than stretching the lyrics' words over it)
    model = bundle.get_model(with_star=True)
    try:
        model = model.to(dev)
    except Exception:
        dev = 'cpu'
    tokenizer, aligner = bundle.get_tokenizer(), bundle.get_aligner()
    a, _ = load_mono(path, bundle.sample_rate)
    wav = torch.from_numpy(a)[None]
    # the sound -> letter likelihoods, 20 s at a time
    ems = []
    step = bundle.sample_rate * 20
    with torch.inference_mode():
        for k in range(0, wav.shape[1], step):
            progress(0.05 + 0.75 * k / wav.shape[1], 'Placing the lyrics')
            part = wav[:, k:k + step]
            if part.shape[1] < 400:
                break
            try:
                e, _ = model(part.to(dev))
            except Exception:
                model, dev = model.to('cpu'), 'cpu'
                e, _ = model(part)
            ems.append(e.cpu())
    emission = torch.cat(ems, dim=1)
    sec_per_frame = wav.shape[1] / emission.shape[1] / bundle.sample_rate
    # where the vocals are silent, only silence: so no word gets put in an instrumental bit
    import numpy as np
    n = emission.shape[1]
    hop = wav.shape[1] / n
    rms = np.array([float(np.sqrt(np.mean(a[int(i * hop):int((i + 1) * hop)] ** 2) + 1e-12)) for i in range(n)])
    db = 20 * np.log10(rms + 1e-9)
    loud = np.convolve(db, np.ones(15) / 15, 'same')  # (300 ms around)
    quiet = torch.from_numpy(loud < np.percentile(db, 97) - 30)
    if quiet.float().mean() < 0.9:
        emission[0, quiet, :] = -1e4
        emission[0, quiet, 0] = 0.0  # (token 0 is the aligner's "nothing")
    # the lyrics as the aligner spells: lower case a-z and '
    words, keys = [], ['*']
    for li, line in enumerate(text.splitlines()):
        n0 = len(words)
        for w in line.split():
            k = ''.join(ch for ch in unicodedata.normalize('NFKD', w.lower()) if 'a' <= ch <= 'z' or ch == "'")
            if k:
                words.append({'w': w, 'line': li})
                keys.append(k)
        if len(words) > n0:
            keys.append('*')
    progress(0.85, 'Lining the words up')
    spans = [sp for k, sp in zip(keys, aligner(emission[0], tokenizer(keys))) if k != '*']
    for w, sp in zip(words, spans):
        w['s'] = round(sp[0].start * sec_per_frame, 3)
        w['e'] = round(sp[-1].end * sec_per_frame, 3)
        w['p'] = round(float(sum(x.score * len(x) for x in sp) / max(1, sum(len(x) for x in sp))), 2)
    syllables_for(words)
    save(out, {'language': 'en', 'how': 'aligned', 'words': words})
    progress(1, f'{len(words)} words placed')


# ---------------------------------------------------------------- onsets
def cmd_onsets(path, out):
    import numpy as np
    progress(0, 'Finding note starts')
    a, sr = load_mono(path)
    S, f, fps = stft_mag(a, sr, 2048, 441)
    L = np.log1p(S[:, f < 8000] * 10)
    d = np.maximum(0, np.diff(L, axis=0, prepend=L[:1])).sum(axis=1)
    d = d / (np.percentile(d[d > 0], 98) + 1e-6) if (d > 0).any() else d
    rms = np.sqrt((S ** 2).mean(axis=1))
    loud = 20 * np.log10(rms + 1e-9)
    idx = [i for i in peaks(d, fps, 0.1, 0.05, 0.1) if loud[i] > np.percentile(loud, 30)]
    save(out, {'onsets': [round(i / fps, 4) for i in idx], 'strength': [round(float(d[i]), 3) for i in idx]})
    progress(1, f'{len(idx)} note starts')


# ---------------------------------------------------------------- sections
def cmd_sections(audio, beats_file, out):
    """Bars whose sound changes from the bars before (a checkerboard over the bar-by-bar similarity), and a label per
    stretch (stretches that sound alike share one), for naming them later (verse, chorus…)."""
    import numpy as np
    progress(0, 'Listening for the song\'s sections')
    with open(beats_file) as fh:
        bt = json.load(fh)
    downs = bt.get('downbeats') or []
    if len(downs) < 8:
        save(out, {'bounds': [], 'labels': []})
        return
    a, sr = load_mono(audio, 22050)
    S, f, fps = stft_mag(a, sr, 4096, 1102)
    # 12 pitch classes + 24 log bands (tone and timbre)
    pc = np.zeros((S.shape[0], 12), dtype=np.float32)
    ok = (f > 60) & (f < 4000)
    notes = np.round(12 * np.log2(f[ok] / 440) + 69).astype(int) % 12
    for k in range(12):
        pc[:, k] = S[:, ok][:, notes == k].sum(axis=1)
    pc /= pc.sum(axis=1, keepdims=True) + 1e-9
    edges = np.geomspace(60, 10000, 25)
    tb = np.stack([np.log1p(S[:, (f >= edges[i]) & (f < edges[i + 1])].mean(axis=1)) for i in range(24)], axis=1)
    tb = (tb - tb.mean(0)) / (tb.std(0) + 1e-6)
    feat = np.concatenate([pc * 3, tb * 0.5], axis=1)
    bars = []
    for i in range(len(downs) - 1):
        a0, a1 = int(downs[i] * fps), int(downs[i + 1] * fps)
        bars.append(feat[a0:max(a0 + 1, a1)].mean(axis=0))
    B = np.array(bars)
    B = B / (np.linalg.norm(B, axis=1, keepdims=True) + 1e-9)
    ssm = B @ B.T
    n = len(B)
    K = 4
    nov = np.zeros(n)
    for i in range(K, n - K):
        a_ = ssm[i - K:i, i - K:i].mean() + ssm[i:i + K, i:i + K].mean()
        b_ = ssm[i - K:i, i:i + K].mean()
        nov[i] = a_ - 2 * b_
    progress(0.7, 'Grouping the sections')
    bounds = [0]
    order = np.argsort(-nov)
    thr = np.percentile(nov[K:n - K], 75) if n > 2 * K else 0
    for i in order:
        if nov[i] <= thr:
            break
        if all(abs(i - b) >= 4 for b in bounds):
            bounds.append(int(i))
    bounds = sorted(bounds)
    segs = [(bounds[i], bounds[i + 1] if i + 1 < len(bounds) else n) for i in range(len(bounds))]
    means = [B[s:e].mean(axis=0) for s, e in segs]
    labels, protos = [], []
    for m in means:
        m = m / (np.linalg.norm(m) + 1e-9)
        best = max(range(len(protos)), key=lambda j: float(protos[j] @ m), default=None)
        if best is not None and float(protos[best] @ m) > 0.93:
            labels.append(best)
        else:
            protos.append(m)
            labels.append(len(protos) - 1)
    save(out, {'bounds': bounds, 'labels': labels, 'novelty': [round(float(x), 3) for x in nov]})
    progress(1, f'{len(bounds)} sections')


def main():
    if len(sys.argv) < 2:
        fail('no command')
    c, args = sys.argv[1], sys.argv[2:]
    try:
        if c == 'check':
            cmd_check()
        elif c == 'stems':
            cmd_stems(*args[:2])
        elif c == 'beats':
            cmd_beats(*args[:2])
        elif c == 'drums':
            cmd_drums(*args[:2])
        elif c == 'pitch':
            cmd_pitch(args[0], args[1], *(float(x) for x in args[2:4]))
        elif c == 'words':
            cmd_words(*args[:4])
        elif c == 'onsets':
            cmd_onsets(*args[:2])
        elif c == 'bassnotes':
            cmd_bassnotes(*args[:2])
        elif c == 'guitarnotes':
            cmd_guitarnotes(*args[:4])
        elif c == 'sections':
            cmd_sections(*args[:3])
        else:
            fail(f'unknown command {c}')
    except SystemExit:
        raise
    except Exception as e:
        import traceback
        traceback.print_exc(file=sys.stdout)
        fail(f'{type(e).__name__}: {e}')


if __name__ == '__main__':
    main()
