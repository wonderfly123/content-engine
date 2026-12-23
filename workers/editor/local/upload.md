# Upload a cut for review

Use this when a cut in `out/manifest.json` is finished, or a revision of one, and when the person asks to put a cut in Nekter.

For each finished cut in `out/manifest.json` (one at a time):

1. Get the file's exact size: `wc -c < out/previews/<id>.mp4`.
2. Call `start_cut_upload` with `brand`, `title`, `seconds`, `size_bytes`, `mode`, `caption` (all from the manifest
   cut; `seconds` is the cut's length), `job` (the job folder's name) and `cut_id` (the cut's `id` in the manifest).
   Add `cover_at` if the manifest suggests a cover frame. If the cut uses an Epidemic Sound track, add `music`:
   `{source: "epidemic_sound", recording_id, title, artist, file}` as `get_music_download` gave it, and `start`
   (the manifest's `music.start`).
3. Upload the file with the curl line it returns, adding any `uploadHeaders` it lists.
4. Call `finish_cut_upload` with the `cut_ref` it returned, and `clips` (with `hook` and `captions`) whenever every
   shot of the cut is in the brand's library (see below). Safe to call again if unsure.
5. Give the person the `review_url`. It opens Review and edit in Nekter, with the brand picked in the sidebar.

`clips` lets the reviewer change the cut's clips in Nekter themselves, with no computer involved. Build it from the
cut's `edl` in `out/manifest.json`, one entry per shot in the same order: `asset_id` (the shot's file looked up in
`work/assets.json`), `in`, `dur`, `speed`, `crop_x` (the shot's `cropX`, or null) and `sound` (true only when the
shot keeps its own sound). Send the exact list the video was rendered from: the shots must add up to its length.
When any shot keeps its own sound, also send the cut's sound bed, or `clips` is refused: the music and voice-over
mixed WITHOUT any shot's own sound, exactly as long as the video (mixed like the preview, shots' sound left out; an
`.m4a` is best). Pass `bed: {size_bytes, content_type}` to `start_cut_upload` (`audio/mp4`, `audio/mpeg` or
`audio/wav`, at most 50 MB) and upload it to the `bedUploadUrl` with its `bedUploadHeaders` before finishing.
Words with `clips`: the first render should be the one that has the words in it, so nothing renders twice. Nekter
must know exactly what is in the picture, then Accept renders again only if the reviewer changes something.
The words are `hook` (the cut's best hook option; `hook_seconds`, `hook_pos` {x, y} in percent, `hook_size` in percent
of the width, 7 by default, `hook_color` yellow, white or black, `hook_width`) and, for talking shots, `captions`: one
`{asset_id, from, to, text}` per short phrase, `from`/`to` in seconds of THAT asset's own source (from your transcript
of the shot, corrected against the audio; never the cut's timeline), plus optional `captions_style` {y, size, color}.
- Best: render once in the cloud with `render_preview`, passing the hook and captions there, check it, then
  `start_cut_upload` with `from_render` and `finish_cut_upload` with `clips` only. The app records the words itself.
- A file rendered on this computer: burn the words in only if the burn matches the settings you send, in the same
  words, position, seconds, size, colour and line width, in the app's look (bold Helvetica, wrapped to the width).
  Then send `hook` and `captions` on `finish_cut_upload` with `words_in_video: true`.
- If the local burn cannot be made to match, upload a clean video (NO opening text, NO captions burned in) and send
  the same settings without `words_in_video`: the reviewer fixes them in Nekter and Accept burns them in. Never
  burn words in and leave `words_in_video` out: the words would show twice.
Without `clips`, burn the opening text and captions into the video yourself, as before.
Footage only on this computer: before the first upload of a cut, put it in the library with `start_asset_upload`
(`library.md`), record the asset ids, then send `clips`; if a file cannot go there, send no `clips`.

Limits: mp4 only, at most 500 MB and 600 seconds. Nothing is posted until the person accepts it, then approves and
schedules it in Final review. If a step fails, say which, and retry once (see "When something goes wrong" in
`editing.md`).
What the reviewer can do in Nekter: watch, trim, Send back with a note, delete, or Accept; Final review confirms the
cover and caption and schedules. With `clips` they also get Edit clips, notes on single clips, a voice-over, the
opening text (its size and colour too) and the captions; Nekter renders each into a new version itself.
