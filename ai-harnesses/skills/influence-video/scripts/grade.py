"""grade.py HERO@T CLIP@T...: gamma / du / dv that bring each clip to the hero (centre crop)."""
import json, math, re, subprocess, sys
def m(arg):
    f, t = arg.rsplit('@', 1)
    o = subprocess.run(['ffmpeg','-v','error','-ss',t,'-t','1.5','-i',f,'-an','-vf',
        'fps=4,scale=270:480:force_original_aspect_ratio=increase,crop=162:336,format=yuv420p,signalstats,metadata=print:file=-','-f','null','-'],
        capture_output=True, text=True, check=True).stdout
    g = lambda k: (lambda v: sum(v)/len(v))([float(x) for x in re.findall(rf'signalstats\.{k}=([\d.]+)', o)])
    return [(g('YAVG')-16)/219, g('UAVG'), g('VAVG')]
clamp = lambda x, lo, hi: max(lo, min(hi, x))
hero = m(sys.argv[1])
for a in sys.argv[2:]:
    y, u, v = m(a)
    want = y + .7 * (hero[0] - y)                       # 70 % of the way
    print(json.dumps({'clip': a.split('/')[-1], 'Y': round(y,3), 'U': round(u,1), 'V': round(v,1), 'hero': [round(x,3) for x in hero],
      'gamma': round(clamp(math.log(y)/math.log(want), .75, 1.35), 3),
      'du': round(clamp(.5*(hero[1]-u), -5, 5), 1), 'dv': round(clamp(.5*(hero[2]-v), -5, 5), 1)}))
