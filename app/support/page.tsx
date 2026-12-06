import { redirect } from "next/navigation";

/** Nekter Support opens on Organizations. */
export default function SupportHomePage() {
  redirect("/support/organizations");
}
