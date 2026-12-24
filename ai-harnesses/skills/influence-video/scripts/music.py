"""music.py TRACK [--len 16] [--pre 4]: BPM, beats, drops and the start offset, as JSON."""
import argparse, json, subprocess, numpy as np
from scipy.ndimage import gaussian_filter1d, uniform_filter1d
from scipy.signal import find_peaks, stft
p = argparse.ArgumentParser()
p.add_argument('track'); p.add_argument('--len', type=float, default=16)
p.add_argument('--pre', type=int, default=4, help='beats of build-up before the drop')
a = p.parse_args()
SR, HOP = 22050, 256
raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', a.track, '-vn', '-ac', '1', '-ar', str(SR),
                      '-f', 'f32le', '-'], capture_output=True, check=True).stdout
y = np.frombuffer(raw, np.float32); dur = len(y) / SR; fps = SR / HOP
f, _, Z = stft(y, SR, nperseg=1024, noverlap=1024 - HOP); S = np.abs(Z)
flux = np.maximum(0, np.diff(np.log1p(1000 * S), axis=1, prepend=0)).mean(0); flux[:3] = 0
env = flux - uniform_filter1d(flux, int(fps)); env = np.maximum(env, 0) / (env.std() + 1e-9)
# tempo: autocorrelation of the onset envelope, weighted towards 120 BPM
ac = np.correlate(env, env, 'full')[len(env) - 1:]
bpms = np.arange(80, 180, .1); lag = 60 * fps / bpms
comb = sum(np.interp(lag * k, np.arange(len(ac)), ac) for k in (1, 2, 4))
bpm = float(bpms[np.argmax(comb * np.exp(-.5 * (np.log2(bpms / 122) / .5) ** 2))]); T = 60 * fps / bpm
# beats: dynamic programming (Ellis 2007)
loc = gaussian_filter1d(env, T / 32); D = loc.copy(); P = np.full(len(D), -1)
for i in range(int(2 * T), len(D)):
    j = np.arange(i - int(2 * T), i - int(T / 2)); s = D[j] - 100 * np.log((i - j) / T) ** 2
    k = int(np.argmax(s)); D[i] += s[k]; P[i] = j[k]
i = len(D) - int(T) + int(np.argmax(D[-int(T):])); B = []
while i >= 0: B.append(i); i = P[i]
bt = np.array(B[::-1]) / fps
# drop: bass and total level, 2 s after against 2 s before
db = lambda x: 20 * np.log10(x + 1e-6); w = int(2 * fps); n = S.shape[1]; idx = np.arange(n)
def jump(x):
    m = uniform_filter1d(x, w)
    return db(m[np.minimum(idx + w // 2, n - 1)]) - db(m[np.maximum(idx - w // 2, 0)])
rms = np.sqrt((S ** 2).sum(0)); low = np.sqrt((S[(f >= 30) & (f <= 150)] ** 2).sum(0))
score = np.clip(jump(low), 0, 18) + .5 * np.clip(jump(rms), 0, 18)
after = db(uniform_filter1d(rms, w))[np.minimum(idx + w // 2, n - 1)]
score[after < np.percentile(after, 50)] = 0; score[:int(1.5 * fps)] = 0
pk, _ = find_peaks(score, distance=int(4 * fps), height=3)
drops = [{'t': round(float(bt[np.argmin(abs(bt - k / fps))]), 3), 'score': round(float(score[k]), 1)}
         for k in sorted(pk, key=lambda k: -score[k])[:5]]
ok = [d for d in drops if d['t'] - a.pre * 60 / bpm + a.len <= dur]
drop = ok[0]['t'] if ok else None
if ok: start = float(bt[max(0, int(np.argmin(abs(bt - drop))) - a.pre)])
else:                       # no drop: loudest window that starts on a beat
    c = np.cumsum(rms ** 2); L = int(a.len * fps); q = [b for b in bt if b + a.len <= dur] or [0.]
    start = float(max(q, key=lambda b: c[min(n - 1, int(b * fps) + L)] - c[int(b * fps)]))
print(json.dumps({'bpm': round(bpm, 1), 'beat_jitter_ms': round(float(np.diff(bt).std() * 1000), 1),
    'drops': drops, 'start': round(start, 3), 'drop_in_edit': round(drop - start, 3) if ok else None,
    'beats': [round(float(b - start), 3) for b in bt if start - 1e-3 <= b <= start + a.len]}))
