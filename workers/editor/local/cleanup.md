# Cleaning up

Editing leaves a lot on the person's computer. Tidy it when they ask ("clean up", "free up space", "remove
Nekter"), and offer once after a cut is approved. Never clean up on your own, and never as part of another job.

## What you may touch

Only these three places, and nothing else on the computer:

- `~/nekter-jobs/` (the job folders)
- `~/.cache/nekter/` (the Python packages and the speech model)
- `~/.claude/skills/nekter-editor/` (this skill)

## What you never remove

- The person's original footage, wherever it lives. A symlink in `footage/` may go; what it points to may not.
- `~/nekter-jobs/_learned/` (what the person taught you about each brand, `workflow.md`, the first-session
  progress, `my-changes.md` and any `skill-backup-*` folder), unless they ask for it by name.
- Anything on the media drive (a folder under `/Users/Shared/Nekter Media/`, when one is set up). A clip linked
  from it into `footage/` is only a link: remove the link, never the file it points to.
- A job whose cut is still in play. Call `list_cuts` for the brand first: a job is finished only when its cut's
  status is `approved`, `scheduled` or `posted`. Leave alone every job whose cut is `waiting for review` or
  `changes requested`, and every job you cannot match to a cut. Say which ones you left and why.

## Trash first, delete later

Nothing is deleted straight away. Move it to `~/nekter-jobs/_trash/<YYYY-MM-DD>/`, keeping the job folder's name
(`mkdir -p` the dated folder, then `mv`). Tell the person where it went and that it can be put back.

Emptying the trash is the only real deletion. Do it only when the person asks, or offer it when a dated trash
folder is more than 14 days old. Before you empty it, say what is in it, how big it is, and that it cannot be
undone, and wait for a clear yes.

## After a cut is approved

Offer once, in one line: "That one's approved. Want me to clear its working files and keep the final video?"
On a yes, in that job folder:

- Keep: `out/` (the final videos and `manifest.json`), `job.json`, `style.md`, and `work/edl/`.
- Move to the trash: everything else in `work/`, and `music/`.
- `footage/`: remove symlinks. If it holds real copies of clips, do not move them without asking: say how big
  they are and ask whether the originals still exist somewhere else.

On a no, drop it and do not offer again for that job.

## When the person asks to clean up

1. List the job folders with size and age: `du -sh ~/nekter-jobs/*/ | sort -h` and the folder dates. Add the
   trash folder and `~/.cache/nekter/` to the list.
2. Match each job to its cut with `list_cuts` and mark it finished, still in play, or unknown.
3. Show the person a short list, biggest first: name, size, age, and which of the three it is. Suggest what to
   clear (finished jobs older than a month, then working files of other finished jobs). Ask which to remove.
4. Move what they chose to the trash. Say how much space that will free once the trash is emptied.

## Removing Nekter editing from this computer

Only when the person asks for everything to go. Confirm once, listing what will happen, then:

1. If a media drive is set up, disconnect it first, while the script is still here:
   `bash ~/.claude/skills/nekter-editor/scripts/media-drive.sh remove <name>` (`media-drive.md` says where the name
   comes from). It disconnects the drive, stops it reconnecting at login and removes its key from the Keychain;
   nothing in the library is touched.
2. Move `~/.claude/skills/nekter-editor/` and `~/.cache/nekter/` into the trash folder.
3. Remove the connector: `claude mcp remove nekter -s user`.
4. Leave `~/nekter-jobs/` in place and say so: their finished videos and learned files are in it. Remove it only
   if they ask for that too, with the same warning as emptying the trash.
5. Leave ffmpeg, Python, yt-dlp, rclone and curl installed: other things on the computer may use them. Say they
   can be removed by hand if nothing else needs them.

Their account, brands and uploaded cuts in Nekter are not touched by any of this.
