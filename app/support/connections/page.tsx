import { redirect } from "next/navigation";

/** Old address: the all-brands connections view lives at /support now. */
export default function OldConnectionsPage() {
  redirect("/support");
}
