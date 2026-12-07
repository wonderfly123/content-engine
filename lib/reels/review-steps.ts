/**
 * Which steps the Review and edit panel shows, and where the burned-in text is edited. Pure, for
 * components/reels/review-and-edit.tsx and components/reels/clip-editor.tsx.
 *
 * The opening text is picked, moved and resized here and in Edit clips. The captions (the words people say, through
 * the whole video) are edited only in Edit clips when the cut has its clip list (`clips`); a cut without one (the
 * simple trim) keeps its Captions step in the review panel.
 */

export interface ReviewShape {
  /** Voice-over and opening text are offered (local files, or a cloud render). */
  extras: boolean;
  /** The cut has its clip list: Edit clips is there. */
  clips: boolean;
  /** The cut was sent with caption lines. */
  captions: boolean;
}

export interface ReviewSteps {
  /** Step numbers, consecutive from 1 ("Watch and edit"); 0 for a step the cut does not have. */
  voice: number;
  hook: number;
  captions: number;
  caption: number;
  /** The captions are edited in Edit clips (the panel says so in one line). */
  textInEditClips: boolean;
}

export function reviewSteps({ extras, clips, captions }: ReviewShape): ReviewSteps {
  let n = 1;
  const voice = extras ? ++n : 0;
  const hook = extras ? ++n : 0;
  const caps = captions && !clips ? ++n : 0;
  const caption = ++n;
  return { voice, hook, captions: caps, caption, textInEditClips: clips && captions };
}

/**
 * Whether the opening text's size, width and colour can change for this cut. Only a cloud render takes them: a cut
 * finished from its local files is drawn by the editing computer in the house size, width and colour, and its accept
 * does not store a size (lib/reels/stores/review.ts, acceptCut), so offering it there would change nothing.
 */
export const hookStyleEditable = (cut: { local: boolean; cloudExtras: boolean }): boolean => !cut.local && cut.cloudExtras;

/** Said where the size cannot change, instead of offering nothing. */
export const HOOK_STYLE_LOCKED_NOTE = "This cut is finished on the editing computer in the house size and colour, so here the text only moves and changes words.";
