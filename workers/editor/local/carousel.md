# Making a carousel or a single picture post

A carousel is one post of several pictures the viewer swipes through. A single picture post is the same thing with
one slide: everything here applies, with one picture. One post, one brand.

## How Nekter holds one (read this first)

A carousel or picture post is not uploaded like a cut. In Nekter it is a **draft** on the Organic social page
(format `carousel` or `image`), made from a brief a person approved. Its pictures are ordinary library assets that
a person attaches to the draft in the app. So your part is:

1. choose the pictures and put them in order,
2. make them ready to post,
3. get any that are not in Assets yet into Assets,
4. write the caption into the draft, and
5. tell the person exactly which picture goes in which slot.

The person attaches them, checks the draft and schedules it. You never attach, approve or schedule. There is no
upload tool for a carousel and no review link: say so plainly if they expect one.

## Find the draft

`list_drafts` for the brand and look for format `carousel` or `image`. `get_draft` on the one the person means: it
gives the caption, each slide's copy, the image prompts (what each picture should show) and what is already
attached.

- Status `awaiting_assets`: it is waiting for pictures. This is the usual case.
- Status `pending_review`: the person approves the draft in Nekter first; you can prepare the pictures meanwhile.
- No such draft: say that in Nekter a carousel starts from a brief. `list_briefs` shows whether a carousel or
  image brief is waiting; the person approves it in the app and the draft appears. Offer to get the pictures ready
  in Assets now, so they are there when the draft is. Do not try to make a draft another way.

## The job folder

`~/nekter-jobs/<brand-slug>-<YYYY-MM-DD>-<short-name>/` with `footage/`, `work/` and `out/slides/`, the same
folder a video job uses. A carousel can share a job folder with cuts made from the same footage.

## Where the pictures come from

Tell the person which source you are using before you start.

- **Photos already in Assets (the default).** `search_assets` with the brand, `kind` image and what the person
  wants. Show the best few in plain words and let them choose, unless they told you to choose. A photo that is
  already in Assets and already a good shape for a post needs nothing from you: it is attached as it is.
- **Stills from a video clip.** When the best moment is in a clip, get the clip (`tour.md`, "Using library footage
  in an edit", or a clip on this computer) and take a frame:
  `ffmpeg -hide_banner -loglevel error -y -ss <seconds> -i "footage/<clip>" -frames:v 1 -q:v 2 "work/stills/<name>.jpg"`.
  Take three or four frames around the moment and keep the sharpest. A still from a dark or fast clip is often
  blurred: look at it before you keep it.
- **Pictures on this computer.** Link them into `footage/`, flat, with simple names.

Never modify, move or delete an original.

## Build it

1. **Pick the idea.** One carousel says one thing. Take it from the draft's hook and slide copy when there is a
   draft; otherwise write it in a line before you pick pictures.
2. **Pick and order the slides.** Match the draft's number of slides when it has them. Otherwise three to eight;
   a carousel needs at least two.
   - Slide 1 is the hook. It has to stop the scroll on its own: the strongest picture, with people in the middle
     of doing something. Never a logo, an empty room or a posed line-up.
   - Each slide after it adds something new: a different activity, distance or moment. Two near-identical
     pictures are one slide.
   - The last slide is the ask: the picture that makes someone want to act, with the draft's call to action.
   - A single picture post does the hook's job and the ask's job at once, so it has to be the best picture there is.
3. **Look at every slide.** Open each picture and check it: sharp, bright enough, the people look good, nothing
   from another brand, no other company's logo, no screen showing private information. Throw out any picture that
   fails and say which.
4. **Make each slide ready.** Every slide the same shape, 4:5 (1080 by 1350), as a JPEG with all metadata removed,
   location included. From the job folder, one command per slide (`01` is the slide number):
   `ffmpeg -hide_banner -loglevel error -y -i "<source>" -map_metadata -1 -frames:v 1 -vf "scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350" -q:v 2 -update 1 "out/slides/01.jpg"`
   That crops from the centre. Look at the result: if the subject was cut off, crop from where it is
   (`crop=1080:1350:<x>:<y>`) and look again. Keep each file under 8 MB.
5. **Text on a slide, only when it is wanted.** Nekter posts the picture as it is, so a line on a slide has to be
   in the picture. Use the draft's copy for that slide, at most one short line (about six words), in the look the
   brand's `style.md` gives for on-screen text, else plain bold white with a soft shadow, inside the middle 80
   percent of the frame. Add it with ffmpeg `drawtext` to a copy, and look at it. Text adds what the picture
   cannot say; it never describes the picture. A slide can have none.
6. **Write `out/carousel.json`:** the draft id, the title, the idea, and for each slide its source file, its line
   and (once known) its asset id. A change later starts from that file.

## Put the pictures in Assets

Only the slides you made or changed. A library photo used as it is stays as it is.

For each slide, in order, follow "Put these clips (or photos) in Assets" in `SKILL.md`: `start_asset_upload` with
the brand, the file name (`<short-name>-slide-01.jpg`), the exact size, the MD5 and `kind` image, run the lines it
returns, then `finish_asset_upload`. If it answers `already_in_library`, use the asset it names and upload
nothing. Then `update_asset` to give each one a title the person can find: `<post title> - slide 01`. Record the
asset ids in `out/carousel.json`.

If a tool answers that Assets is read only, say which switch and stop there: the person can upload the files in
`out/slides/` themselves on the Assets page.

## The caption

Read `guide/captions.md` and the brand profile (`get_brand_profile`). Improve the draft's caption with only the
facts the draft and the brief give, show before and after, and on a yes save it with `update_draft`. It refuses a
draft that is already scheduled: the person changes that one in the app.

## Hand it over

Tell the person, in a short numbered list, exactly what to do in Nekter:

1. Open the draft on the Organic social page.
2. Press "Attach an asset", pick the picture you name for slide 1, press "Attach selected". Repeat in slide order:
   each one takes the next slot, so the order they attach is the order people swipe.
3. Check the pictures and the caption, then schedule it when they are happy.

Give the picture titles in order. Say plainly that nothing is posted until they schedule it.

## A change afterwards

The person tells you here what to change; there is no note sent back from the app for a draft. Start from
`out/carousel.json`, change only what they asked for, put the new picture in Assets under a new title
(`... slide 03 v2`), and tell them which slot to swap on the draft's page. A draft that is already scheduled is
changed in the app. Add what you learned to the learned files.

## Copying a carousel the person likes

Only from a link or screenshots the person gave you in this conversation. Copy its shape: how many slides, what
each slide does (hook, proof, detail, ask), how much text sits on each. Never its pictures, its wording, its
claims or its names. Say in one line what you took from it.

## With video

A carousel and a cut from the same shoot make two posts from one pull of footage. In a batch (`scale.md`) a
carousel counts as one of the posts: give it a different idea from the cuts beside it, not the same hook as a
slide show.
