---
name: influence-video
description: "Load when editing raw phone clips into a vertical 9:16 social or affiliate montage (Shopee Video, Reels, TikTok, Shorts); use demo-video for screen demos and talking-video for talking-head takes."
---

# Short-form vertical montage (`influence-video`)

Turn a folder of raw phone clips and photos into a 15–30 second vertical (`1080×1920`, 9:16)
montage for Shopee Video, Facebook Reels, TikTok, or YouTube Shorts. Everything runs locally
without watermarks or usage-billed APIs. **Never delete, overwrite, or re-encode the raw footage
in place.**

## 1. Inspect and curate via contact sheets

1. **Probe every file** with `ffprobe`: record codec, dimensions, frame rate (flag `60`/`120 fps`
   clips for native slow-mo), duration, and rotation metadata (phone HEVC clips often store
   `1920×1080` with `rotation=-90`; let `ffmpeg` auto-rotate to `1080×1920`).
2. **Generate timestamped contact sheets** in parallel into a scratch directory: one 4×3 grid per
   video (~12 evenly spaced frames with `%{pts\:hms}` burned into each tile) plus resized previews
   of any photos.
3. **Curate in parallel** (spawn clip-analyst subagents when there are more than ~4 clips). For
   each clip, record:
   - outfit, setting, and action (keep outfit and lighting cohesive across the reel unless a
     deliberate before/after contrast is the story);
   - visual quality (lighting, stability, bystanders, mirror reflections, framing);
   - exact clean timestamp windows (`start – end`) and a 1–5 keep/exclude rating;
   - the single strongest **opening hook** (0–2s) and **closing hero / outro** shot.

## 2. Film-taste pacing and edit craft

Apply cinema restraint (from `film-taste` / `taste-skill` principles) so the montage looks
human-edited rather than templated:

- **Truthful hook on frame 1:** Open immediately on the strongest real-world moment (eye contact,
  movement, or clear outfit/product reveal). No slow fade-in from black and no blank title card.
- **Beat-locked, varied pacing:** Lock cuts to the music track's bar/half-bar grid
  (`1 bar = 240 / BPM` seconds). Vary shot durations intentionally—quick `0.5–1 bar` cuts
  (`0.9–1.9s`) for energy and movement, longer `1.5–2 bar` holds (`2.5–3.8s`) on hero fit/fabric
  shots so viewers actually register details.
- **Hard cuts by default:** Use hard cuts for 90%+ of edits. Ban cheesy template wipes, spins,
  and bounce zooms. Reserve a single short `xfade` (`0.20–0.35s` `fade` or `dissolve`, padded so
  the beat grid stays locked) only for a real location/time shift or transitioning into a hero
  slow-mo or outro.
- **Native slow-mo centerpiece:** When a clip is `60` or `120 fps`, slow its best 2–3 second
  action window via `setpts` (`0.4×–0.6×` speed) to land on a beat drop at 30 fps.
- **Cohesive, restrained color:** Apply one subtle, natural grade across all clips (e.g.,
  `eq=contrast=1.05:brightness=0.02:saturation=1.08,unsharp=5:5:0.4:5:5:0.0`). Avoid neon gradients
  or hyper-HDR saturation.

## 3. Editorial typography and platform safe zones

- **Safe zones (`1080×1920`):**
  - Upper headline / end-card zone: `y ∈ [230, 410]`
  - Lower-middle caption baseline: `y ∈ [1320, 1430]` (clears Shopee Video / Reels bottom captions
    and orange shopping bag at `y > 1520`)
  - Horizontal margin: `x ∈ [100, 960]` (clears right-side like/comment/share icons)
- **Restraint:** One consistent lower-middle baseline and font hierarchy across the whole video.
  Ban jumping/karaoke multi-color auto-captions and heavy tacky outlines. Use subtle frosted dark
  pills (`rgba(18,16,16,155)`) or soft shadows with crisp white and warm-cream accents.
- **Language & fonts:** Always use static `.ttf`/`.otf` fonts verified with `fc-list :lang=<lang>`
  so diacritics render cleanly (for Vietnamese, `NotoSans-ExtraBold.ttf`, `NotoSans-SemiBold.ttf`,
  and `NotoSans-Medium.ttf` under `/usr/share/fonts/google-noto/`).
- **Rendering overlays:**
  - **Default (fast, deterministic):** Render `1080×1920` RGBA PNG overlays with Python Pillow and
    composite in `ffmpeg` with `0.2s` alpha fade-in/out.
  - **Animated motion-graphics upgrade ([HyperFrames](https://github.com/heygen-com/hyperframes)):**
    When a video needs studio-grade animated CSS/GSAP typography, editorial lower-thirds, or
    animated end-cards, run HyperFrames locally (Node ≥ 22 + headless Chromium + FFmpeg, no API
    key; run `lint` and `check` before render) for transparent overlay passes or full short
    compositions. _(For heavy After Effects–style VFX/3D compositing,
    [EffectCraft](https://github.com/storytold/effectcraft) is a headless Rust option, though
    overkill for routine lifestyle montages.)_

## 4. Music, loudness, and dual exports

- **Music:** Use royalty-free / copyright-safe tracks (e.g., Mixkit Free License or CC0) with an
  upbeat groove (`115–132 BPM`) matched to the video's mood. Verify downloads with `ffprobe`,
  locate the main groove/drop start offset, and compute exact bar timestamps before cutting.
- **Loudness:** Normalize the music track to `-14 LUFS`, true peak `≤ -1.5 dBTP`
  (`loudnorm=I=-14:TP=-1.5:LRA=11`), with a short fade-in (`0.15–0.25s`) and clean fade-out
  (`1.2–1.4s`).
- **Always write two outputs** (`1080×1920`, `30 fps` CFR, `libx264 -preset slow -crf 19`,
  `yuv420p`, `+faststart`, AAC `44.1 kHz` stereo, zero watermarks):
  1. `*-music.mp4`: full mix with beat-synced royalty-free music (ready for Facebook Reels, TikTok,
     and YouTube Shorts).
  2. `*-nomusic.mp4`: exact video stream copy (`-c:v copy`) + silent stereo AAC track, so the
     creator can pick trending native in-app audio on Shopee Video or Reels (which platforms often
     boost for new accounts).

## 5. Visual QA and delivery

Check every render before handing it off:

1. **`ffprobe` check** on both outputs: confirm `1080×1920`, `30 fps`, target duration
   (`15–30s`), and valid audio stream.
2. **12-frame QA contact sheet:** Extract a 4×3 contact sheet across the rendered `*-music.mp4` and
   visually inspect every tile for orientation, diacritic rendering, safe-zone clearance (no text
   overlapping faces or platform UI), clean transitions, and consistent exposure.
3. **Delivery:** Share clickable paths to both MP4s and the QA preview, list what was included vs.
   excluded, and include a ready-to-paste caption, relevant hashtags, and a first-comment
   engagement prompt tailored to the target platform.
