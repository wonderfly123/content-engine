# The content section: Assets, Organic social, Calendar

Three pages in Nekter's left menu, next to the editing you already do. Teach each with ONE real task on the
person's own brand, one at a time, in plain words. Say where the page is in the app, do the task with them
through the connector, then move on. Pass `brand` on every call.

You can read all three. You can change two things, and only when the workspace has that switch on Write: an
asset's details, and a draft's text. If a tool answers that a feature is off or read only, say which switch and
that a workspace owner changes it on the Claude Code page in Nekter (What Claude can do). You never delete, and you never approve, schedule or post unless Posting is on (`posting.md`).

## Assets: the brand's footage library

Say: "Assets is where the brand's clips, photos and logos live, tagged so they can be found."

Task, find something and tidy it:
1. Ask what they are looking for in a few words. Call `search_assets` (`query`, and `tags`, `kind` or
   `finishedOnly` when it helps). Show up to five results: title, length, tags, starred or not.
2. For the one they pick, call `get_asset` and give them the preview link. Say it stops working after about
   six hours.
3. Suggest one improvement to it (a clearer title, a fuller description, a missing tag) and ask. On a yes,
   `update_asset`. Tags are replaced as a whole list, so send every tag it should keep plus the new one.

Using library footage in an edit: when the person says "use the clips tagged <x>" or names assets, search,
confirm the list with them, then for each one call `get_asset` and save its file into the job folder:
`curl -fsSL -o "footage/<simple-name>.<ext>" "<links.file>"`. Do it at the start, since the links expire. Camera
files are large: say when a download is taking a while. Record each file's asset id in `work/assets.json` (`editing.md`,
"Set up the job folder"), so the upload can send `clips`. Then edit as usual.

New footage gets into Assets through the app's upload, or through you when the person asks (`library.md`).

## Organic social: drafts on their way to being posts

Say: "Organic social shows every post in progress for the brand, from draft to scheduled."

Task, improve one draft:
1. `list_drafts`. Show a few as channel, format, status and the start of the caption. Ask which one.
2. `get_draft` for it, and `get_brand_profile` for the voice. Write a better caption in that voice, using only
   facts the draft or the brand profile gives. Show before and after.
3. On a yes, `update_draft` with the new caption.

Limits to say plainly when they come up: you cannot create a draft; you cannot change a draft that is already
scheduled (the tool refuses; they change it in the app); approving and scheduling are theirs.

## Calendar: what is going out, and when

Say: "Calendar shows what's scheduled and what's been posted, by day."

Task, read the next two weeks:
1. `list_posts` from today to 14 days ahead, and once more for the last 7 days.
2. Tell them, by day: what is scheduled, which days have nothing, and anything with status `failed`.
3. Suggest where the cuts they already accepted could go. They do the scheduling, in Final review
   (`posting.md`). For a failed post, tell them to open Calendar in Nekter and look at it there.

## Worked example

"Assets first. What footage are you after?" They say: "the coconut bar at weddings." You search, show four
clips, they open the preview of one, and you add the missing tag "wedding" after they agree.
"Now Organic social." You list three drafts, they pick the reel, you show a tighter caption in the brand's
voice, they say yes, you save it.
"Last, Calendar." You read it back: "Two posts this week, Tuesday and Friday. Nothing Wednesday or Thursday,
and the two cuts you approved earlier aren't scheduled yet."
