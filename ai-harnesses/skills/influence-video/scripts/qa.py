"""qa.py REEL edl.json : hard gate. edl = {"beats":[...],"drop":s,"cuts":[...]} in edit seconds."""
import json, re, subprocess, sys, numpy as np
reel, edl = sys.argv[1], json.load(open(sys.argv[2])); bad = []
def ff(*a): return subprocess.run(['ffmpeg', '-hide_banner', '-nostats', *a], capture_output=True, check=True)
pr = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', reel], capture_output=True, check=True).stdout)
v = next(s for s in pr['streams'] if s['codec_type'] == 'video'); dur = float(pr['format']['duration'])
def check(ok, name, val): print(('PASS' if ok else 'FAIL'), name, val); ok or bad.append(name)
check((v['width'], v['height'], v['r_frame_rate']) == (1080, 1920, '30/1'), 'format', (v['width'], v['height'], v['r_frame_rate']))
check(12 <= dur <= 22, 'duration', round(dur, 2))
SR = 22050; y = np.frombuffer(ff('-i', reel, '-vn', '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-').stdout, np.float32)
db = lambda x: 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9); med = np.median([db(y[i:i + SR]) for i in range(0, len(y) - SR, SR // 2)])
check(db(y[:SR // 2]) > med - 9, 'first 0.5 s is not dead air (dB vs median)', round(db(y[:SR // 2]) - med, 1))
check(edl['drop'] is not None and edl['drop'] <= 4, 'drop by 4 s', edl['drop'])
o = ff('-i', reel, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-').stderr.decode(); I = float(re.findall(r'I: +([-\d.]+) LUFS', o)[-1]); pk = float(re.findall(r'Peak: +([-\d.]+)', o)[-1])
check(-14.5 <= I <= -9.5 and pk <= -1, 'loudness', (I, pk))
b = np.array(edl['beats']); half = np.sort(np.r_[b, (b[1:] + b[:-1]) / 2]); err = [round(float(min(abs(half - c)) * 1000)) for c in edl['cuts']]
check(max(err, default=0) <= 34, 'cuts on the grid (ms)', err)
raw = np.frombuffer(ff('-i', reel, '-an', '-vf', 'scale=90:160,format=gray', '-f', 'rawvideo', '-').stdout, np.uint8).reshape(-1, 160, 90).astype(float)
L = raw.mean((1, 2)) / 2.55; check(L[0] > 8, 'frame 1 is a picture', round(L[0], 1)); check((L < 4).mean() < .02, 'black frames', f'{(L < 4).mean():.1%}')
F = [round(c * 30) for c in edl['cuts']]; j = [round(float(abs(L[f:f + 6].mean() - L[f - 6:f].mean())), 1) for f in F]; check(max(j, default=0) <= 12, 'luma jump per cut', j)
d = abs(np.diff(raw, axis=0)).mean((1, 2)); check(d[:15].mean() > 1, 'motion in the first 0.5 s', round(d[:15].mean(), 2))
s = np.diff([0, *edl['cuts'], dur]); check(len(s) < 3 or s.std() / s.mean() > .25, 'shot lengths vary', [round(float(x), 2) for x in s])
sys.exit(bool(bad))
