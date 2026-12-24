"""shot.py SRC IN OUT_DUR OUT.mp4 [--ramp V0 V1 AT LEN] [--speed V] [--push 1.0 1.06] [--punch T,T] [--cy .42] [--y T --du D --dv D]"""
import argparse, math, subprocess
p = argparse.ArgumentParser(); p.add_argument('src'); p.add_argument('ss', type=float); p.add_argument('dur', type=float); p.add_argument('out')
p.add_argument('--speed', type=float, default=1); p.add_argument('--ramp', type=float, nargs=4, metavar=('V0', 'V1', 'AT', 'LEN'))
p.add_argument('--push', type=float, nargs=2, default=(1, 1)); p.add_argument('--punch', default='')
p.add_argument('--cy', type=float, default=.42); p.add_argument('--gamma', type=float, default=1)
p.add_argument('--du', type=float, default=0); p.add_argument('--dv', type=float, default=0); p.add_argument('--interp', action='store_true')
a = p.parse_args(); FPS = 30
if a.ramp:                                   # AT = output second where the ramp has finished (the drop)
    v0, v1, at, ln = a.ramp                  # LEN = source seconds the ramp takes
    k = (v1 - v0) / ln; tr = math.log(v1 / v0) / k          # output seconds of the ramp itself
    s0 = (at - tr) * v0; s1 = s0 + ln
    assert s0 >= 0, f'ramp needs {tr:.2f}s of output before AT'
    pts = f"if(lt(T,{s0:.4f}),T/{v0},if(lt(T,{s1:.4f}),{s0/v0:.4f}+log(1+{k/v0:.5f}*(T-{s0:.4f}))/{k:.5f},{at}+(T-{s1:.4f})/{v1}))"
    src = s1 + max(0, a.dur - at) * v1
else: pts, src = f'T/{a.speed}', a.dur * a.speed
z0, z1 = a.push; Z = f'({z0}+{z1-z0:.4f}*on/{max(1, a.dur*FPS):.1f}'
for t in filter(None, a.punch.split(',')):   # +4 % on the beat, decays in ~0.2 s
    f = round(float(t) * FPS); Z += f'+0.04*gte(on,{f})*exp(-(on-{f})/3)'
Z += ')'; L, Rr = f'W/2*(1-1/{Z})', f'W/2*(1+1/{Z})'; Tp, Bt = f'H*{a.cy}*(1-1/{Z})', f'H*({a.cy}+{1-a.cy}/{Z})'
persp = f"perspective=x0='{L}':y0='{Tp}':x1='{Rr}':y1='{Tp}':x2='{L}':y2='{Bt}':x3='{Rr}':y3='{Bt}':interpolation=cubic:eval=frame"
vf = ['scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos', 'crop=1080:1920', 'format=yuv420p',
      f"setpts='({pts})/TB'"]
if a.interp: vf.append(f'minterpolate=fps={FPS}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1')
vf += [f'fps={FPS}', persp, f'eq=gamma={a.gamma}', f"lutyuv=u='val+{a.du}':v='val+{a.dv}'",
       f'tpad=stop_mode=clone:stop=3', f'trim=end_frame={round(a.dur*FPS)}', 'setpts=PTS-STARTPTS']
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', str(a.ss), '-t', f'{src+.1:.3f}', '-i', a.src, '-an', '-vf', ','.join(vf),
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-r', str(FPS), a.out], check=True)
