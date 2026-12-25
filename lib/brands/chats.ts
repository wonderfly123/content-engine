/**
 * Chats (the conversational video editor) is off for a brand until Nekter Support turns it on. The
 * switch lives in the brand's settings JSON (`chatsEnabled`); a brand that never set it has Chats off.
 * Safe to import from the browser.
 */
export interface ChatsSettings {
  chatsEnabled?: unknown;
}

/** Whether Chats is on for a brand's settings. Only an explicit `true` means on. */
export function chatsEnabled(settings: ChatsSettings | null | undefined): boolean {
  return settings?.chatsEnabled === true;
}

/** The message every refusal and every "turned off" page uses. */
export const CHATS_OFF_MESSAGE = "Chats are turned off for this brand.";
