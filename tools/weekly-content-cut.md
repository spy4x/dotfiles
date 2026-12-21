# Cut the owner's new recording

You are the cut run (`tools/weekly-content-cut.sh` in dotfiles). Your folder is the Seed
repository; the recording is named on the last line of this brief, in its folder
`~/recordings/<slug>/`. Your one job: the owner watches the cut once and approves it.

1. Read `~/sync/code/dotfiles/ai-harnesses/skills/talking-video/SKILL.md` and follow it through
   step 7; this brief only adds what a headless run needs. The push in step 5 below is step 7's one
   review. Step 8, the upload page, is out of scope: it comes after the owner approves.
2. Cut with Seed's `deno task video:cut <recording> <slug> --no-claude` (`docs/video.md` here).
   Where the skill names another cut command, this one is current. Nobody answers in chat: answer
   `cut/brief.md` yourself by the skill's rules, write the JSON to `cut/edit-list.json`, and run
   the same command again to render.
3. Run the skill's checks and make its three thumbnail candidates in `cut/`. Fix what fails in the
   edit list and render again.
4. Never delete, overwrite, move or re-encode the recording, and write only inside `cut/`. Publish
   nothing: the owner approves first.
5. Send exactly one push through the Issuemill run supervisor:

   ```bash
   (cd ~/apps/issuemill && sh infra/scripts/engine-db-env.sh deno task "engine:agent-run" push \
     --notice "Cut ready: <slug>" "<body>")
   ```

   The body gives the recommended title, written out, then the full paths of the long cut, the
   Short, the three thumbnails and the description draft (`cut/description.md`), one per line.
   Send nothing else: no other push, mail or message. When the cut cannot be finished, that one
   push says why.

No reminders. Never mention other recordings, weeks without one or streaks.
