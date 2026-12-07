# A video over the person's own voice

The person records their own voice. Never generate, clone or imitate a voice. You write prompts, they speak.
`SK` is `~/.claude/skills/nekter-editor/scripts`, as in `editing.md`.

## 1. Draft prompts, not a script

Read the brief's `voice` and, if they exist, the brand's `style.md` and learned file. Write, for the person to
say in their own words:

- A short run of beats, one line each: what each moment is about, as a prompt ("the cost of the mistake",
  "what surprised you"). Not full sentences to read out. Never describe what the picture already shows.
- 2 to 4 questions whose answers the beats need ("What did it cost?", "Who was it for?"). Put `[brackets]` where
  a fact is missing. Use only facts the person has told you or the brief gives. Invent nothing.
- A target: about 20 to 40 seconds of speaking, and pauses are fine.

Show it as a short block and say how to record: "Record on your phone or computer, in a quiet room, and give me
the file."

## 2. Cut to the recording

When they give you the file, copy it into `work/vo/` as `voice-original.<ext>` and leave theirs alone.

1. Make a copy the listener can read, and listen:
   `ffmpeg -y -i work/vo/voice-original.<ext> -vn -c:a aac work/vo/voice.mp4`
   `NEKTER_WHISPER_DIR=~/.cache/nekter/whisper python3 $SK/listen.py work/vo work/vo-listen`
   `work/vo-listen/speech.tsv` shows where each topic starts. If listening is not available, say so and ask the
   person for the order of what they said.
2. Get the length: `ffprobe -v error -show_entries format=duration -of csv=p=0 work/vo/voice.mp4`. The video
   runs about that long, plus a second at most at the end.
3. Build the shots so the picture changes when the topic changes, choosing from `moments.py` windows as in
   `editing.md`. The cuts follow the voice here, not the beat: skip `beatfit.py`. Fit to the recording's length:
   `python3 $SK/fit.py footage work/edl/<id>.draft.tsv <seconds> work/edl/<id>.tsv held`. Pictures that fit
   what is being said beat pretty ones.
4. Render, then add the voice. `render.sh` clears the voice file, so do this after it:
   `bash $SK/render.sh footage work/edl/<id>.tsv out/previews/<id>.mp4`
   `ffmpeg -y -i work/vo/voice-original.<ext> -vn -ar 48000 -ac 2 -c:a pcm_s16le out/previews/<id>.voice.wav`
5. Mix: `bash $SK/mix.sh out/previews/<id>.mp4 music/<file> <audio_start>` with a track (`mix.sh` lowers the
   music under the voice by itself and evens out the voice), or `bash $SK/mix.sh out/previews/<id>.mp4 none 0`
   for the voice alone. Then `python3 $SK/soundcheck.py out/previews/<id>.mp4`: it must end in PASS, with the
   voice clear over the music. If it says the music is too loud, run `mix.sh` again with the number it gives.
6. Review as in `editing.md`, then upload (`upload.md`) with `mode` `voice` (and `"mode": "voice"` in the manifest cut). When the
   track is not from the brand's library or Epidemic Sound, send no `music` object.

## Worked example

Brand: a small bakery. Footage: a morning of baking.

Your draft to the person:
"Here are prompts. Say them your way:
- the moment you decided to open at 5 a.m.
- the hardest part of the first month
- what a regular said that stuck with you
Questions: What time do you start? How many loaves on a good day? What did the regular say? I've left
[number] where I don't know it yet. Aim for about 30 seconds."

They record 34 seconds. `speech.tsv` shows the 5 a.m. story starting at 0.4 s, the first month at 11 s, the
regular at 24 s. You fit the cut to 35 seconds with picture changes near those times, render it, add the voice
file, mix under a quiet track, pass soundcheck, upload with mode `voice`, and tell them in two lines what you
made.
