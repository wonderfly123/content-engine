import { PolicyPage } from "@/components/public/public-shell";
import { SITE } from "@/lib/site";

export const metadata = { title: `Data deletion · ${SITE.productName}` };

export default function DataDeletionPage() {
  return (
    <PolicyPage title="Data deletion">
      <p>How to remove your Instagram or Facebook connection from {SITE.productName}, and how to have your data deleted.</p>

      <h2>What we hold for a connected account</h2>
      <ul>
        <li>the access key that lets {SITE.productName} post and read results, stored encrypted;</li>
        <li>the name and ID of the account and its Facebook Page, and of any ad accounts you let us read;</li>
        <li>the posts and results we have pulled in, and any comments, mentions or direct messages you let us read;</li>
        <li>the videos and files you uploaded.</li>
      </ul>

      <h2>Remove the connection</h2>
      <p>
        In Facebook, open Settings, then Business integrations, and remove {SITE.productName}. This ends our access to
        your account. It does not erase what we have already stored; to have that deleted, email us.
      </p>

      <h2>Ask us to delete your data</h2>
      <p>
        Email <a href={`mailto:${SITE.supportEmail}`}>{SITE.supportEmail}</a> from the email address on your{" "}
        {SITE.productName} account and ask us to delete your data. We delete it, including the saved access key, within
        30 days and send you a confirmation.
      </p>
      <p>Posts already published stay on Instagram and Facebook. You can delete those there.</p>

      <h2>What we may keep</h2>
      <p>We may keep records that the law requires us to keep.</p>
    </PolicyPage>
  );
}
