"use client";

import { MAX_USER_TAGS } from "@/lib/publishing/user-tags";
import { AccountPicker, type AccountPickerProps } from "./account-picker";

/**
 * "Tag people" in Final review and the Plan panel: up to 20 Instagram accounts tagged in the post, as chips, right under
 * "Collab with". A personal account the lookup cannot find can still be added; its chip says "not checked". On a Story
 * (`story`) it reads "Mention people" and stands alone (a Story has no "Collab with").
 */
export function TagPeople({ story = false, ...props }: AccountPickerProps & { story?: boolean }) {
  return (
    <AccountPicker
      {...props}
      label={story ? "Mention people" : "Tag people"}
      listLabel={story ? "People mentioned" : "People tagged"}
      max={MAX_USER_TAGS}
      tooMany={story ? `You can mention up to ${MAX_USER_TAGS} people.` : `Instagram allows up to ${MAX_USER_TAGS} people tagged on a post.`}
      help={story ? "Public accounts only." : undefined}
      markUnchecked
    />
  );
}
