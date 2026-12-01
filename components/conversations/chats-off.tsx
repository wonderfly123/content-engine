import { CHATS_OFF_MESSAGE } from "@/lib/brands/chats";

/** What /chats and a chat link show for a brand with Chats turned off: plain words, not an error. */
export function ChatsOffNotice() {
  return (
    <div className="flex h-full min-h-[40vh] w-full items-center justify-center p-6 text-center">
      <p className="text-sm text-muted-foreground">{CHATS_OFF_MESSAGE}</p>
    </div>
  );
}
