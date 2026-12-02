/**
 * Chats (the conversational video editor) can be turned off for one brand, so a person can be given a
 * brand without being able to make videos in it. The switch lives in the brand's settings JSON
 * (`chatsEnabled`); a brand that never set it has Chats on. Safe to import from the browser.
 */
export interface ChatsSettings {
  chatsEnabled?: unknown;
}

/** Whether Chats is on for a brand's settings. Missing, null or anything but `false` means on. */
export function chatsEnabled(settings: ChatsSettings | null | undefined): boolean {
  return settings?.chatsEnabled !== false;
}

/** The message every refusal and every "turned off" page uses. */
export const CHATS_OFF_MESSAGE = "Chats are turned off for this brand.";
