---
name: influence-video
description: "Load when editing raw phone clips into a vertical 9:16 social or affiliate montage (Shopee Video, Reels, TikTok, Shorts); use demo-video for screen demos and talking-video for talking-head takes."
---

# Short-form vertical montage (`influence-video`)

Turn a folder of raw phone clips and photos into a **12–22 second** vertical (`1080×1920`, 9:16)
montage for Shopee Video, Facebook Reels, TikTok, or YouTube Shorts. Everything runs locally
without watermarks or usage-billed APIs. **Never delete, overwrite, or re-encode raw footage in
place.**

Supporting scripts live in `scripts/` beside this file: `music.py`, `shot.py`, `grade.py`,
`ref.py`, `qa.py`, and `hook.html`. Run `music.py`, `ref.py`, and `qa.py` with
`uv run --with numpy --with scipy` (add `--with opencv-python-headless` for `ref.py`).

## Workflow order

Follow this sequence strictly so pacing, drops, and color stay locked:

1. **Probe** raw clips and build contact sheets.
2. **Pick a drop track** (`scripts/music.py`).
3. **Build the beat plan** on the absolute 30 fps frame grid.
4. **Choose shots** (and optionally clone a reference with `scripts/ref.py`).
5. **Match colour** to the hero shot (`scripts/grade.py`).
6. **Render shots** (`scripts/shot.py`).
7. **Render typography** (HyperFrames `scripts/hook.html` or soft-shadow Pillow).
8. **Mix music and SFX**, master to `-12 LUFS`, and write exports.
9. **Run automatic (`scripts/qa.py`) and visual 10/12 QA.**

## 1. Probe and curate via contact sheets

1. **Probe every file** with `ffprobe`: record codec, dimensions, frame rate (flag `60`/`120 fps`
   clips for native slow-mo), duration, and rotation metadata (phone HEVC often stores `1920×1080`
   with `rotation=-90`; let `ffmpeg` auto-rotate to `1080×1920`). Tone-map HDR phone clips first.
2. **Generate timestamped contact sheets** in parallel into a scratch directory: one 4×3 grid per
   video (~12 evenly spaced frames with `%{pts\:hms}` burned in) plus photo previews.
3. **Curate** (spawn clip-analyst subagents when there are more than ~4 clips). Record outfit,
   setting, action, lighting quality, clean windows (`start – end`), a 1–5 rating, the strongest
   mid-action **hook**, and the **closing hero** shot that can loop back to frame 1.

## 2. Pick a drop track (`scripts/music.py`)

**Sources:**

| Source                | Use                                      | Watch out for                                                     |
| --------------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| In-app trending sound | Add inside the app to `*-nomusic.mp4`    | Prefer Commercial Music Library for commercial or affiliate posts |
| Pixabay Music         | Phonk, house, afrobeats in finished file | Skip tracks with the Content ID shield icon; save the licence     |
| Mixkit                | Fallback royalty-free tracks             | Reject any track without a detected drop                          |

Search by style: `phonk drop`, `afro house`, `jersey club`, `fashion house`, `bass house`. Avoid
`corporate`, `inspiring`, `background`, and `uplifting`. Fetch 6–10 candidates, keep the best
three, record track/URL/licence, and do not repeat a track within five videos. Default tempo is
`120–132 BPM`; let phonk or afrobeats set their own grid.

```bash
uv run --with numpy --with scipy python scripts/music.py track.mp3 --len 15.24 --pre 4
```

`start` lands four beats before the best drop (drop at ~1.9 s). **Reject a track** when `drops` is
empty, `drop_in_edit` is `null` or `> 4 s`, or `beat_jitter_ms > 20`.

## 3. Beat plan and montage anatomy

**Default:** 32 beats (~15.2 s at 126 BPM) with 15 shots and varied durations:

| Beats | Time (126 BPM) | Picture                                                | Sound                      |
| ----- | -------------- | ------------------------------------------------------ | -------------------------- |
| 0–2   | 0.00–0.95 s    | Hook: mid-action, 3–5 word promise readable on frame 1 | Build-up, soft click       |
| 2–8   | 0.95–3.81 s    | Speed ramp, slow from the **drop at beat 4 (1.90 s)**  | Riser, short dip, hit      |
| 8–16  | 3.81–7.62 s    | Six shots: 1, 1, 2, 1, 1, 2 beats                      | Full groove                |
| 16–20 | 7.62–9.52 s    | Fabric or fit detail, slow push-in                     | Same groove, one whoosh in |
| 20–28 | 9.52–13.33 s   | Five shots: 1, 1, 2, 2, 2 beats                        | Second lift                |
| 28–32 | 13.33–15.24 s  | Hero shot matching frame 1 for a clean loop            | Hard end or 0.3 s fade     |

- **Hook on frame 1:** Start inside the movement (bottom of a squat, bar pull, jacket coming off).
  Never open with walking in or setting up. Overlay a 3–5 word promise the footage proves (e.g.,
  `SQUAT SÂU, KHÔNG LỘ?`, `CẠP CÓ CUỘN KHÔNG?`, `1 SET, 3 KIỂU MẶC`), readable on frame 1.
- **Absolute frame grid:** Calculate every cut as `round(beat_time × 30)` from edit start. Do not
  round shot by shot, or cuts drift off the beat.
- **Hard cuts by default:** Use hard cuts for most edits. Cut during movement, 2–4 frames before
  the peak. Match direction or silhouette across cuts. Never place two shots of the same size and
  angle back to back—punch in at least 20% or change angle.
- **J-cut:** Start the next shot's sound or whoosh 3–6 frames before its picture.

## 4. Reference style cloning (optional, `scripts/ref.py`)

When the caller supplies a reference reel:

1. Run
   `uv run --with numpy --with scipy --with opencv-python-headless python scripts/ref.py ref.mp4`
   and `scripts/music.py` on its extracted audio. Build a contact sheet at 2 fps.
2. Record BPM, drop times, shot lengths **converted to beats**, luma/chroma/saturation, black-frame
   share, transitions, and text placement in `style.json`.
3. Correct cut counts by eye (`ref.py` counts flashes and glitches as cuts).
4. Map the rhythm onto your track's beat grid and drop position. Shift colour only 40–60% partway,
   and only when your lighting supports it. With multiple references, take rhythm from the first and
   colour/text from the others. Never copy footage, music, logos, or watermarks.

## 5. Colour matching (`scripts/grade.py`) and one look

Match clips to the hero shot first (moves luma 70% and chroma 50% of the way, clamped). Check skin
by eye because bright walls or green turf can skew the centre crop:

```bash
python3 scripts/grade.py HERO.MOV@7 CLIP.MOV@15 ...
```

After joining all shots, apply **one** look across the whole edit (never one static `eq` per clip):

```text
curves=master='0/0.012 0.25/0.225 0.5/0.505 0.75/0.785 1/0.985',
colorbalance=rs=-0.02:bs=0.03:rh=0.03:bh=-0.03,
vibrance=intensity=0.12,unsharp=5:5:0.35:5:5:0,noise=alls=3:allf=t
```

If skin turns orange, set `rh` and `bh` to `0` first. Never lighten or reshape the body, and keep
garment colour true to the product. Tag output as `bt709`.

## 6. Shot rendering (`scripts/shot.py`)

```bash
# Speed ramp (AT = output second of the drop inside this shot; LEN = source seconds to ramp)
python3 scripts/shot.py IMG_2309.MOV 6 2.857 ramp.mp4 --ramp 2.5 0.5 0.952 0.8 --push 1 1.04

# Sub-pixel push-in with one 4% beat punch
python3 scripts/shot.py IMG_2312.MOV 9 1.905 push.mp4 --push 1 1.06 --punch 0.952 --cy 0.42
```

- **Speed ramps (1–2 per reel):** Slowest clean speed is `30 ÷ source_fps` (`0.5×` for 60 fps,
  `0.25×` for 120 fps). **Do not slow 30 fps clips.** Avoid `minterpolate` by default—it is slow
  and can warp limbs or bars. Ensure `ln(v1/v0) × LEN / (v1 − v0)` fits before the drop.
- **Camera motion:** Use `scripts/shot.py`'s sub-pixel `perspective` push-in (never jittery
  `zoompan`) on static shots only. Skip `--push` when the phone is already moving. Allow at most
  **three** `4%` beat punches (`--punch`), placed on strong beats.
- **Framing (`--cy`):** Keep eyes at 25–40% of frame height and never crop out the garment.

## 7. Typography and safe zones

- **Safe zones (`1080×1920`):**
  - Upper headline / end-card: `y ∈ [230, 410]` (adjust per shot to avoid covering the face).
  - Lower-middle caption baseline: `y ∈ [1320, 1430]` (clears bottom captions and shopping bag).
  - Horizontal margin: `x ∈ [100, 960]` (clears right-side action buttons).
- **No dark pill boxes by default.** Use a soft shadow (`0 4px 28px rgba(0,0,0,.45)`) or subtly
  darken the background behind text.
- **Tooling:**
  - **HyperFrames** (hook, key phrase, end card) with `scripts/hook.html` as the starter template:
    `HYPERFRAMES_NO_TELEMETRY=1 npx -y hyperframes@latest render . --format mov -w 2 -o hook.mov`,
    then composite with `overlay=eof_action=pass:format=auto,format=yuv420p`.
  - **Pillow PNG** for a single static detail label with soft shadow and no box.
  - Full subtitles only when someone speaks.
- **Fonts:** Use local static `.ttf`/`.otf` fonts verified with `fc-list :lang=<lang>` so accents
  never clip (Montserrat Black 100–120 px for hooks, SemiBold 44–54 px for labels, line-height
  `≥ 1.2`, `white-space: nowrap` with manual line breaks).
- **Restraint:** Start frame 1 with full readable text (scale `108%` settling in `0.3 s`, never a
  masked slide-in that breaks frame 1). Highlight one key phrase in warm cream (`#ffd9b0`) on a
  beat. At most **four** text moments, 2–5 words each, on screen `0.9–1.9 s`. No bouncing,
  multicolour, or karaoke text.

## 8. Sound design, loudness, and exports

Generate at most **five** local SFX per reel with `ffmpeg` (no licence needed):

```bash
ffmpeg -f lavfi -i "anoisesrc=d=1.4:c=pink:r=48000:a=0.8,highpass=f=300,lowpass=f=9000,volume='pow(t/1.4,2.5)':eval=frame,afade=t=out:st=1.36:d=0.04" riser.wav
ffmpeg -f lavfi -i "anoisesrc=d=0.45:c=pink:r=48000:a=0.8,bandpass=f=1400:t=h:w=1800,volume='exp(-pow((t-0.22)/0.09,2))':eval=frame" whoosh.wav
ffmpeg -f lavfi -i "aevalsrc='0.9*sin(2*PI*(45*t+3*(1-exp(-t*18))))*exp(-t*5)':d=0.8:s=48000" hit.wav
ffmpeg -f lavfi -i "aevalsrc='0.7*(random(0)*2-1)*(exp(-t*260)+0.7*gte(t,0.055)*exp(-(t-0.055)*320))':d=0.12:s=48000,highpass=f=1800" click.wav
```

Keep `t=h` on `bandpass` or the whoosh is nearly silent. Place the riser ending on the drop, hit
starting on the drop, whoosh peaking on the cut, and click landing with text. Start clicks/whooshes
at `-18` to `-22 dB` below music, and risers/hits at `-10` to `-14 dB`.

- **Pre-drop dip:** Lower music ~9 dB for the last `0.12 s` before the drop
  (`volume='if(between(t,1.78,1.90),0.35,1)':eval=frame`).
- **Mastering:** Target **`-12 LUFS`**, true peak **`≤ -1 dBTP`**. Apply measured gain then
  `alimiter`; avoid single-pass `loudnorm`, which flattens the drop. Measure the final AAC file.
- **Exports:** Write `1080×1920`, `30 fps` CFR, `libx264 -preset slow -crf 19`, `yuv420p`,
  `+faststart`, `bt709`, AAC `44.1 kHz` stereo, and strip metadata with **`-map_metadata -1`**:
  1. `*-music.mp4`: full mix with music and SFX.
  2. `*-nomusic.mp4`: stream-copied video (`-c:v copy`) + silent stereo AAC for in-app trending
     audio. (Callers may request `*-music.mp4` only.)

## 9. Automatic and visual QA gate

Run the hard checker first (`edl.json` holds `{"beats":[...],"drop":s,"cuts":[...]}` in edit
seconds):

```bash
uv run --with numpy --with scipy python scripts/qa.py reel.mp4 edl.json
```

Any failure blocks delivery: `1080×1920` `30 fps`, `12–22 s`, first `0.5 s` audio within `9 dB` of
median, drop by `4 s` (also reject tracks with empty `drops`), cuts within `34 ms` of a beat or
half-beat, loudness `-14.5` to `-9.5 LUFS` and peak `≤ -1 dBTP`, non-black moving frame 1, luma
jump per cut `≤ 12`, and varied shot lengths. Relax the `2%` black-frame check only when cloning
a reference with intentional black dips.

**Visual 10/12 gate** — inspect a sheet of frames at `0, 0.1, 0.3, 0.5, 1.0, 1.5 s`, both sides
of every cut, and a `showwavespic` waveform. Score each 0–2; deliver at **10/12 or more** with no
zero:

1. **Hook:** action and promise clear on frame 1 at phone size?
2. **Proof:** does the footage show what the text claims?
3. **Drop:** is the best visual moment on the drop?
4. **Variety:** do neighbouring shots differ in size, angle, or action?
5. **Text:** clear of faces, garments, and app buttons, with intact accents?
6. **Colour:** does skin look like the same person in every shot?

Allow up to three fix rounds, then deliver with any remaining weakness stated. A person should
listen before posting.
