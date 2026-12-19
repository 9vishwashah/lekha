import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { getMyProfile, getWorkspace } from "@/lib/server/context";
import { ProfileForm } from "./profile-form";
import { avatarUrl } from "@/lib/avatar";
import { loadPeople } from "@/lib/server/profiles";
import { PageHeader, SectionTitle, Card } from "@/components/ui/bits";
import { WorkspaceSettingsForm, MembersPanel } from "./client";
import { NewWorkspace } from "./new-workspace";
import { EmailPrefs } from "./email-prefs";
import { emailConfigured } from "@/lib/email/send";
import type { Member } from "@/lib/types";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const ctx = await getWorkspace();
  const [{ data: members }, { data: invites }, profile] = await Promise.all([
    ctx.db.from("workspace_members").select("*").eq("workspace_id", ctx.workspace.id).order("created_at"),
    ctx.isAdmin
      ? ctx.db.from("invitations").select("id, email, role, expires_at, status").eq("workspace_id", ctx.workspace.id).eq("scope", "workspace").eq("status", "pending")
      : Promise.resolve({ data: [] }),
    getMyProfile(),
  ]);
  const claims = (await auth()).sessionClaims as { phone_verified?: unknown } | null;
  const phoneVerified = String(claims?.phone_verified) === "true";
  const { data: emailPrefs } = await ctx.db.from("user_profiles").select("email_new_activity, email_monthly").eq("user_id", ctx.userId).maybeSingle();

  const people = await loadPeople(ctx.db, ((members ?? []) as Member[]).map((m) => m.user_id));

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-10">
      <PageHeader title="Settings" kicker={ctx.workspace.name} />
      <section>
        <SectionTitle className="mb-4">Workspace</SectionTitle>
        <Card>
          <WorkspaceSettingsForm workspace={ctx.workspace} canEdit={ctx.isAdmin} />
        </Card>
      </section>
      <section>
        <SectionTitle className="mb-2">Members</SectionTitle>
        <p className="mb-4 text-[15px] text-ink-2">
          Members see every ledger in this workspace. Owners and admins manage members; members add and edit entries; viewers can only look. To give someone
          access to just one ledger, invite them from that ledger instead.
        </p>
        <MembersPanel
          people={Object.fromEntries([...people].map(([id, p]) => [id, { username: p.username, photo: p.photo }]))}
          members={(members ?? []) as Member[]}
          invites={(invites ?? []).filter((i) => new Date(i.expires_at) > new Date())}
          me={ctx.userId}
          isAdmin={ctx.isAdmin}
        />
      </section>
      <section id="profile" className="scroll-mt-24">
        <SectionTitle className="mb-4">Your profile</SectionTitle>
        <Card>
          <ProfileForm
            name={profile?.full_name ?? ctx.displayName ?? ""}
            phone={profile?.phone ?? ""}
            username={profile?.username ?? null}
            photo={avatarUrl(profile?.avatar_path)}
          />
          {process.env.PHONE_VERIFICATION === "on" && (
            <p className="mt-5 border-t border-line pt-4 text-[14px] text-ink-2">
              {phoneVerified ? (
                "Your mobile number is verified. People who saved you with it are connected automatically."
              ) : (
                <>
                  <Link href="/settings/account" className="font-semibold text-ink underline underline-offset-4">
                    Verify your mobile by SMS
                  </Link>{" "}
                  to connect automatically with people who already keep an account with you under that number.
                </>
              )}
            </p>
          )}
        </Card>
      </section>
      <section id="email" className="scroll-mt-24">
        <SectionTitle className="mb-4">Email</SectionTitle>
        <Card>
          <EmailPrefs
            newActivity={(emailPrefs as { email_new_activity?: boolean } | null)?.email_new_activity ?? true}
            monthly={(emailPrefs as { email_monthly?: boolean } | null)?.email_monthly ?? true}
            ready={emailConfigured()}
          />
        </Card>
      </section>
      <section>
        <SectionTitle className="mb-4">Your account</SectionTitle>
        <Card className="flex flex-col gap-3">
          <p className="text-[15px] text-ink-2">Email, password, connected Google account and active sessions are managed by your sign-in provider.</p>
          <Link href="/settings/account" className="font-semibold underline underline-offset-4">Manage account</Link>
        </Card>
      </section>
      <section id="new-workspace" className="scroll-mt-24">
        <SectionTitle className="mb-4">Another business?</SectionTitle>
        <NewWorkspace />
      </section>
    </div>
  );
}
