# The Nekter media drive

The media drive is a brand's library of originals, mounted on a Mac as a read-only folder, so footage opens
straight from the library and nothing has to be downloaded. Mac only.

**It is not available to every workspace.** Whether it is comes from the server, never from you. Without it
everything still works: library footage is downloaded clip by clip (`tour.md`, "Using library footage in an edit").

## Is it available? (check before you mention it)

Call `get_editor_setup` and read `media_drive`.

- `null`: the drive is not available for this workspace. Do not offer it, do not look for it, and do not try to
  set one up another way. If the person asked about it, say in one line that it is not switched on for their
  workspace yet and that footage is downloaded instead. Then carry on with downloads.
- An object: it has `name` (the drive's name on this Mac), `mount_path` (the folder), `check` (the status command)
  and `setup_command` (what the person runs once). Use those values exactly; never build them yourself.

Everything below applies only when `media_drive` is an object.

## Check it (once per session, before the first footage)

Run the `check` command. It prints one line.

- `mounted`: use the drive (below).
- `not mounted`: it is set up but not connected. Say so in one line, start it again with
  `launchctl kickstart -k "gui/$(id -u)/io.nekter.media-drive.<name>"`, wait ten seconds and check once more. If
  it stays down, carry on with downloads and tell the person to mention it to a workspace owner (the key may have
  run out or changed).
- `not set up` or `rclone missing`: offer the setup below, once. If the person would rather not now, carry on with
  downloads and offer it again next session, not sooner.

## Set it up (once per computer)

Say what it is in two lines before you start: it connects the brand's library to this Mac as a folder, so footage
opens without downloading, and it takes about two minutes.

1. The drive needs a small free program, rclone. Check `rclone version`. If it is missing, ask before installing
   it (`brew install rclone`).
2. The person needs the media drive key, which a workspace owner gives them: an Access Key ID and a Secret Access
   Key, and sometimes a session token. If they do not have it yet, tell them to ask an owner, carry on with
   downloads, and come back to this later.
3. The person runs the setup themselves, in their own Terminal, never through you: give them `setup_command` in a
   code block of its own and tell them it will ask for the values, which will not show as they paste them. The key
   is stored in this Mac's Keychain, and the drive connects again by itself at every login.
4. When they say it is done, run `check` again. `mounted`: say the drive is ready. Anything else: read them the
   line it printed and ask them to run the setup once more; after a second failure carry on with downloads and
   tell them to mention it to an owner.

**The key is never yours.** Never ask the person to paste or type the key into this conversation, never read it
from the Keychain, a file or the screen, never put it in a command you run, and never write it down anywhere. If
the person pastes it here by mistake, do not repeat it: tell them to ask an owner for a new one.

## Using footage from the drive

The drive can show files you may not use: other brands' clips, and clips that were deleted from the library. So
you never choose footage by browsing it. The library search decides what you may use; the drive is only where the
chosen file is read from.

1. Find and choose clips with `search_assets`, for this job's brand only, and confirm the list with the person.
2. A chosen asset's original is at `<mount_path>/<asset id>-<file name>`. Find it by its id, nothing wider:
   `ls "<mount_path>/<asset id>-"*`.
3. If it is there, link it into the job from inside the job folder (no download):
   `ln -s "<mount_path>/<asset id>-<file name>" "footage/<simple-name>.<ext>"`. A link, never a copy.
4. If it is not there (some assets are stored elsewhere), get that clip the usual way: `get_asset`, then the
   `curl` line in `tour.md`.

## Rules for the drive

- Read only. Never create, change, rename, move or delete anything on the drive, and never try to get around a
  refusal to write there. New footage reaches the library through "Put these clips (or photos) in Assets"
  (`library.md`), never by copying files onto the drive.
- Only the asset ids you chose through `search_assets` for this job's brand. Never list the drive's folder, and
  never open a file to see what it is.
- Link, never copy. Originals stay on the drive; nothing from it is copied to another folder, another drive or
  another service, and nothing from it is uploaded except inside a finished cut sent for review.
- A file that is on the drive but not in `search_assets` results for this brand is not yours to use.
- Never unmount or remove the drive unless the person asks; `cleanup.md` says how.
