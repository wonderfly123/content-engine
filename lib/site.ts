/**
 * Public facts about the business behind the app, used on the landing page and the policy pages.
 */
export const SITE = {
  productName: "Nekter",
  /** The name the business operates under (there is no separate legal entity name). */
  businessName: "nekter.io",
  /** The public website (landing and policies). */
  siteHost: "nekter.io",
  /** Where people sign in and use the app. */
  appHost: "app.nekter.io",
  /** Where people can reach a person about their account. */
  supportEmail: "support@nekter.io",
  /** Date the policy pages were last changed. */
  policiesUpdated: "December 26, 2026",
} as const;
