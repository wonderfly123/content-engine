"use client";

import { MAX_USER_TAGS } from "@/lib/publishing/user-tags";
import { AccountPicker, type AccountPickerProps } from "./account-picker";

/**
 * "Tag people" in Final review and the Plan panel: up to 20 Instagram accounts tagged in the post, as chips, right under
 * "Collab with". A personal account the lookup cannot find can still be added; its chip says "not checked". Not shown
 * for a Story (Instagram does not allow tags there).
 */
export function TagPeople(props: AccountPickerProps) {
  return (
    <AccountPicker
      {...props}
      label="Tag people"
      listLabel="People tagged"
      max={MAX_USER_TAGS}
      tooMany={`Instagram allows up to ${MAX_USER_TAGS} people tagged on a post.`}
      help="People tagged in the post. They get a notification; it doesn't post to their profile. Private accounts can't be tagged."
      markUnchecked
    />
  );
}
