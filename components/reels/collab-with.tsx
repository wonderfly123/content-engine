"use client";

import { MAX_COLLABORATORS } from "@/lib/publishing/collaborators";
import { AccountPicker, type AccountPickerProps } from "./account-picker";

/**
 * "Collab with" in Final review and the Plan panel: up to 3 Instagram accounts to invite, as chips. Not shown for a Story.
 */
export function CollabWith(props: AccountPickerProps) {
  return (
    <AccountPicker
      {...props}
      label="Collab with"
      listLabel="Collaborators"
      max={MAX_COLLABORATORS}
      tooMany={`Instagram allows up to ${MAX_COLLABORATORS} collaborators on a post.`}
      help="Each account gets an invite. The post shows on their profile once they accept."
    />
  );
}
