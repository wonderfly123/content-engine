# Copying a reference video

The person has a reel they like and wants the same thing made with their own footage. You rebuild its
structure. You never use its footage. `SK` is `~/.claude/skills/nekter-editor/scripts`, as in `editing.md`.

## 1. Study the reference

The saved file is in `work/reference/` (see `links.md`), or the person gave you a file; copy it there and leave
the original alone.

- Look at it with the sampling script: `printf '%s\n' name.mp4 | bash $SK/sample.sh work/reference work/ref-samples`
  gives a frame about every few seconds with the times printed. For exact cuts use `name.mp4|from|to` on a
  stretch, and confirm each cut from the frames either side of it. Read the sheets.
- Hear it: `python3 $SK/listen.py work/reference work/reference-listen` if there is speech.
- Write `work/reference/notes.md`:
  - shot count and total length;
  - each shot's start and length, to a tenth of a second;
  - what kind of shot each is (wide or close, still or moving, person or object, what is shown);
  - every piece of on-screen text: the words, line breaks, case, position, and when it appears and changes;
  - the audio: speech, music, or both, and where it changes.

## 2. Rebuild it with the person's footage

- Same number of shots, same shot lengths, same total length, same text wording shape and timing. Do not run
  `beatfit.py`: the reference sets the pacing. Write the EDL by hand to the notes; use `fit.py` only to land the
  exact length.
- For each slot choose the same kind of shot from the person's clips, looking closely first (`sample.sh` with
  `clip|from|to`). If the footage cannot fill every slot, use other sections or framings of the clips you have;
  do not drop shots.
- A copy can be shorter than 30 seconds if the reference is. Say that in your reply.
- Text styling follows the brand's `style.md` when there is one, otherwise the guide's `captions.md`. Copy the
  words' shape and timing, not the reference's typeface or colours.
- Audio: if they want the reference's audio, follow `links.md` and cut to it from its start. Otherwise pick music
  as usual.
- Invent no facts: words on screen come from the brief and what the footage shows, never from the reference's
  claims about its own subject.
- Then review as in `editing.md` and upload as in `upload.md`.

## 3. After

Say in two lines what matched the reference and where you had to use a different kind of shot. Add a dated
line to the learned file: that a reference copy was made, and what the person changed afterwards.
