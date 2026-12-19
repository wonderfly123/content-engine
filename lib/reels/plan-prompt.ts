/** The prompt a person pastes into Claude (with the Nekter connector on). Claude looks at what's waiting, asks about cadence and theme, then lays out the plan. */
export function claudePlanPrompt(brandName: string): string {
  return [
    `Help me plan my posts in Nekter for ${brandName}.`,
    "",
    "First look at the cuts in Final review that have no plan yet and tell me how many there are and what they are. Then ask me these, one at a time, before you lay anything out:",
    "",
    "1. When should it start, and how long should it run?",
    "2. How often: how many feed posts and how many trial Reels, per day or per week?",
    "3. Is there a theme or an order? (a series to keep together, what leads, what to hold back)",
    "4. Any days or times to skip, or posts that must land on a set day?",
    "",
    "Then show me the layout as a short list (day, time, where it goes, title) and tell me which ones Schedule all would skip and why. Save it only when I say yes.",
    "",
    "Don't schedule or post anything. I'll check the Plan tab and press Schedule all myself.",
  ].join("\n");
}
