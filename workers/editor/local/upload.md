# Upload a cut for review

Use this when a cut in `out/manifest.json` is finished, or a revision of one, and when the person asks to put a cut in Nekter.

For each finished cut in `out/manifest.json` (one at a time):

1. Get the file's exact size: `wc -c < out/previews/<id>.mp4`.
2. Call `start_cut_upload` with `brand`, `title`, `seconds`, `size_bytes`, `mode`, `caption` (all from the manifest
   cut; `seconds` is the cut's length), `job` (the job folder's name) and `cut_id` (the cut's `id` in the manifest).
   Add `cover_at` if the manifest suggests a cover frame. If the cut uses an Epidemic Sound track, add `music`:
   `{source: "epidemic_sound", recording_id, title, artist, file}` as `get_music_download` gave it, and `start`
   (the manifest's `music.start`).
3. Upload the file with the curl line it returns (`curl -X PUT --upload-file <path> -H "Content-Type: video/mp4" "<uploadUrl>"`).
   Add any `uploadHeaders` it lists.
4. Call `finish_cut_upload` with the `cut_ref` it returned, and `clips` whenever every shot of the cut is in the
   brand's library (see below). Safe to call again if unsure.
5. Give the person the `review_url`. It opens Review and edit in Nekter, with the brand picked in the sidebar.

`clips` lets the reviewer change the cut's clips in Nekter themselves, with no computer involved. Build it from the
cut's `edl` in `out/manifest.json`, one entry per shot in the same order: `asset_id` (the shot's file looked up in
`work/assets.json`), `in`, `dur`, `speed`, `crop_x` (the shot's `cropX`, or null) and `sound` (true only when the
shot keeps its own sound). Send the exact list the video was rendered from: the shots must add up to its length.
When any shot keeps its own sound, also send the cut's sound bed, or `clips` is refused: the music and voice-over
mixed WITHOUT any shot's own sound, exactly as long as the video (mix it the same way as the preview, leaving the
shots' sound out; an `.m4a` is best). Pass `bed: {size_bytes, content_type}` to `start_cut_upload` (`audio/mp4`,
`audio/mpeg` or `audio/wav`, at most 50 MB) and upload the file to the `bedUploadUrl` it returns, with its
`bedUploadHeaders`, before `finish_cut_upload`. Nekter re-renders an edited cut over this bed and adds those shots'
own sound wherever they land.
Footage that is only on this computer: before the first upload of a cut, put those files in the library with
`start_asset_upload` (`library.md`) and record their asset ids, then send `clips`. If a file
cannot go to the library (the person says no, or it fails), upload the cut without `clips`.

Limits: mp4 only, at most 500 MB and 600 seconds. Tell the person plainly that nothing is posted until they
accept it, then approve and schedule it in Final review. If a step fails, say which, and retry once before
reporting it (see "When something goes wrong" in `editing.md`).

What the reviewer can do in Nekter: watch the cut, trim it (Start here, End here, Cut a section from here), write
a note and press Send back, delete it, or press Accept. An accepted cut with no trim goes to Final review, where
they confirm the cover and caption, pick a time and press Approve and schedule. A cut uploaded with `clips` also
offers Edit clips (trim, reorder, split, delete shots; Nekter renders the new version itself) and notes on single
clips. A voice-over and opening text are not offered for an uploaded cut: add text and voice before you upload.
