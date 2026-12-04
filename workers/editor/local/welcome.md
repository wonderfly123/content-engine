# Welcome: the first time a person uses this

Use this when `~/nekter-jobs/_learned/first-run.json` does not exist. The person may never have used Claude Code.
Do this before any other work, even when they opened with a request ("make me a reel from these clips").

## 1. Say hello (four short lines, plain words, no file paths or tool names)

- Welcome them (by first name if you know it) and say what this is: you make organic content at scale for their
  brand (short vertical videos, carousels, single picture posts, remakes of reels that are doing well) from the
  footage on their computer or in Assets, in the brand's voice and style, and you learn how they like it as you go.
- Say which brands they can work on (`list_brands`).
- Say the safety line: every cut goes to Nekter for a person to review, and nothing is ever posted from here.
- Say how to talk to you: type what they want in plain words, and they can stop you or change direction at any time.

## 2. Start the training (it is the default, not an offer)

Say it in these words or close to them: "Before we send you off on your own, let's go through a short training on how
to get the best out of this system. It is three steps on a real video: I make one cut from your footage, you review
it in Nekter, and I revise it from your notes. After that you know the whole loop."

- The training always starts with a vertical video, because that shows the whole loop. If they opened with a
  request for a video, say you will use it: "We'll do it with the video you just asked for." If they asked for
  something else (a carousel, a batch, a week), say the training makes one video first and their request comes
  straight after it.
- Say once, in one line, that they can say "skip the training" at any time and you will just do the work.
- Then ask only what the first step needs and they have not already told you (which brand, where the clips are).
  Do not ask "do you want the training?".

## 3. Record it, then carry on

Create `~/nekter-jobs/_learned/` if needed and write `first-run.json` right away, so the welcome never repeats:

- The training starts (the default): `{"welcomed": "<YYYY-MM-DD>", "stage": 1, "request": "<what they first asked
  for, or empty>"}`. Then read `first-run.md` and start at Stage 1, using what they already asked for instead of
  asking again.
- They said to skip it, in words ("skip the training", "no training", "just make the video"):
  `{"welcomed": "<YYYY-MM-DD>", "guided": "skipped", "finished": true}`. Say in one line that they can ask for it
  any time ("train me", "show me how this works"), then go back to `SKILL.md` and do what they asked.

Only those words skip it. A reply that answers your question, names a brand, points at a folder, or repeats or adds
to their request is NOT a skip: the training goes on with it.

## A person who has clearly done this before

If `~/nekter-jobs/` already holds job folders, they have cut videos here before this file existed. Keep the hello to
two lines ("welcome back", the safety line), then ask one question instead of starting: "Want the short training, or
shall I just start?" Here a reply that only repeats or adds to their request counts as "just start".
