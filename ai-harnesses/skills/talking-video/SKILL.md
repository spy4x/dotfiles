---
name: talking-video
description: "Turn the owner's own recording (his voice, his screen or his face) into the finished weekly video and its Short: transcript with word times, the cut of silences, filler and retakes, level audio, captions, title, description, chapters, thumbnail candidates, his one review, and the page he uploads from. Load when asked to cut, edit, finish, package or publish a video the owner recorded, or to make its Short. A product or tool clip made without him is the `demo-video` skill."
---

# The owner's recorded video

The `weekly-content` skill says what the video is, what may be automated and what never is; it
binds here. This skill is the steps from his recording to the files he approves. Everything runs
on his machine: nothing is uploaded and no usage-billed API is called.

The tool is Seed's `deno task video:cut <recording> <slug>`, run from a checkout of `spy4x/seed`
and documented in its [`docs/video.md`](https://github.com/spy4x/seed/blob/main/docs/video.md).
Read that doc before the first run; it is the source for flags and file formats.

## 1. Files

One folder per video, `~/recordings/<slug>/`, where the kit already is (`kit.md`):

- `raw.mkv`: the recording. The owner records with `record <slug>` (dotfiles `tools/record.sh`),
  which moves it here when OBS closes, as `raw-2.mkv`, `raw-3.mkv` and so on when the name is
  taken. **Never delete, overwrite or re-encode it in place**: it is the
  owner's only copy.
- `cut/`: everything this skill makes. The cut tool writes there by default.
- `publish.md`: the page of step 8.

## 2. Transcript

`deno task video:cut ~/recordings/<slug>/raw.mkv <slug> --no-claude` transcribes with whisper.cpp
into `cut/transcript.json`, with a time for every word, writes `cut/brief.md` and stops. A later
take, `raw-2.mkv`, gets its own folder: add `--out ~/recordings/<slug>/cut-2`. dotfiles'
`deno task install-apps` installs `whisper-cli` and the model
`~/.local/share/whisper.cpp/models/ggml-small.en.bin`.

Then correct the spelling of names, products and commands the transcript got wrong, because the
captions are burned in from it. Never change what he said. In `transcript.json`:

- Correct each `transcription[].tokens[].text`: the cut tool builds words, captions and silences
  from the tokens. A token that starts with a space begins a word, so keep that space. When the
  wrong word spans several tokens, write the whole word into its first token and set the rest of
  that word's tokens to `""`.
- Correct the segment's `text` to match: it feeds the numbered lines of the brief.
- Never touch `offsets`: they are the word times.

Run the same command again, so `brief.md` shows the corrected words.

## 3. The edit list

Answer `brief.md` yourself, in the session, and save the JSON as `edit-list.json` in the take's
own folder: `cut/`, or `cut-2/` for a later take. The brief cuts the weaker of two takes where
this skill keeps the last complete try, and it lacks the other rules below, so `claude -p` would
not follow them. On top of the brief:

- **Retakes.** When a sentence is said two or more times, keep the last complete try and cut the
  earlier ones (`retake`). The owner records in one take and repeats what he fumbles.
- **Filler** (`filler`): "um", false starts, "so, yeah", a sentence abandoned halfway.
- **Off-topic** (`off-topic`): only what the video's question does not need. When the cut is still
  over ten minutes, cut the weakest talking point's tangents; never speed the video up.
- Cut at the end of a sentence, never inside one so that its meaning changes, and never reorder.
- The opening sentence from the kit stays, and it is the first thing heard.
- Chapters: one per talking point, named as what the viewer learns.
- The Short: one passage of 30–55 seconds that makes sense alone.

## 4. Render

The same command again, still with `--no-claude`, uses `edit-list.json` and writes `long.mp4`,
`long.srt`, the Short with burned captions, a Kdenlive project and the packaging drafts. With the
flag, a missing list stops the run instead of asking `claude -p`. A list the tool rejects is fixed
in `edit-list.json`, never worked around.

## 5. Audio

A clear, level voice matters more than the picture. The cut tool levels both outputs to −14 LUFS
and at most −1 dBTP; step 7 checks it. Add `--denoise` only when the noise is audible, and
compare before and after: it can make a voice sound processed. No music, no sound effects.

## 6. Captions and packaging

- **Captions** (`long.srt`): read them once; a name still misspelt is fixed in `transcript.json`
  (step 2) and the command runs again.
- **Title:** the question the video answers, as a person types it (`weekly-content`, step 7).
  Offer three, the recommended one first; the tool's `titles.md` is a draft.
- **Description:** two lines that answer the question and link the post with the site's tagged
  link, then the chapters as timestamps on the cut timeline, the first at `0:00`.
- **Thumbnail:** three candidates at 1280x720, each a real frame of the video with at most four
  large words. No generated picture.
- **Channel texts** for the video and the Short: `blog-post`, step 12, and one for the Telegram
  channel in every set.
- The tool's `transcript.md` is raw material for the `blog-post` skill, never a finished post.

## 7. Check, then one review

Check before the owner sees anything:

- the long cut is 5–10 minutes, and its first words are the kit's opening sentence;
- `ffmpeg -i <file> -af ebur128=peak=true -f null -` reads −14 LUFS within one unit, peak at most
  −1 dBTP, for each output;
- the Short is 1080x1920 and 30–55 seconds; look at three of its frames: the captions are readable
  and neither the face nor the code is cropped away;
- look at a frame on each side of five cuts: no cut lands inside a word or leaves a jump to a
  different screen without reason.

Then show him the files once: the long cut, the Short, the three thumbnails, the title and the
description. What he asks to change (restore a passage, cut another, a different Short) goes into
the edit list, and the render and the checks run again. His approval is required before anything
leaves the machine (`weekly-content`, step 3).

## 8. The upload page

No product uploads video yet, so write `~/recordings/<slug>/publish.md` for him to upload from, one
block per channel (`weekly-content`, step 8), each with the file's full path, the title, the text
to paste and the link:

- YouTube, the long video: title, description with chapters, `long.srt` as captions, the chosen
  thumbnail, "not made for kids", and "altered content: no" (editing help needs no label).
- YouTube, the Short: its own title, and the long video's link in the description.
- LinkedIn, Telegram, Bluesky and Mastodon: the Short's file, uploaded as a video, with its text.

After he publishes, add the video's link to the post (the post page shows the video) and to the
`Content ideas` comment the topic came from, and log each upload in public activity
(`owner-voice`, "Public record").
