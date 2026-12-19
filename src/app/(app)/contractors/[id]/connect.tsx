"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Copy, Link2, MessageCircle, QrCode as QrIcon } from "lucide-react";
import { inviteMessage } from "@/lib/invite";
import { Avatar } from "@/components/ui/bits";
import { Button } from "@/components/ui/button";
import { AddByUsername } from "@/components/app/add-by-username";
import { Sheet } from "@/components/ui/sheet";
import { qrPath } from "@/lib/invoices/qr";
import { formatDateTime } from "@/lib/domain/dates";
import { cancelClientInvite, getClientInvite, linkClient, openClientHistory, unlinkClient } from "@/app/(app)/actions/people";
import { mergeContractors } from "@/app/(app)/actions/records";
import { whatsappUrl } from "@/components/app/share-sheet";

/**
 * Links this client record to the person's own Lekha account. The easy way is a personal invite,
 * sent on WhatsApp or scanned as a QR code: they open it and tap Connect. Their exact @username
 * still works for someone already on Lekha.
 */
export function ConnectCard({
  contractor,
  account,
  canWrite,
  whatsappTo,
  match,
  me,
}: {
  contractor: { id: string; name: string };
  account: { username: string | null; fullName: string; photo: string | null } | null;
  canWrite: boolean;
  whatsappTo: string | null;
  /** Someone on Lekha with this client's phone number. Linking is still your tap. */
  match?: { username: string; fullName: string; photo: string | null } | null;
  me: { name: string | null; username: string | null };
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState<{ url: string; expiresAt: string } | null>(null);
  const first = contractor.name.split(/\s+/)[0];

  // Linking is done once; after that the page shows a small "Linked" badge instead of this card.
  if (account) return null;

  if (!canWrite) return null;

  if (match) {
    return (
      <section className="flex flex-col gap-4 rounded-[var(--radius-card)] bg-in-soft p-5 ring-1 ring-inset ring-in/20 sm:flex-row sm:items-center sm:p-6">
        <Avatar name={match.fullName} src={match.photo} className="size-12" />
        <div className="min-w-0 flex-1">
          <p className="display text-xl font-bold">{first} is on Lekha</p>
          <p className="mt-1 text-[14px] text-ink-2">
            {match.fullName} (@{match.username}) has the same phone number. Link to see what you owe each other in one place, and what either of you adds
            shows for both.
          </p>
        </div>
        <Button
          disabled={busy}
          onClick={() =>
            start(async () => {
              const res = await linkClient(contractor.id, match.username);
              if (!res.ok) return void toast.error(res.error);
              toast.success(res.message ?? "Linked");
              router.refresh();
            })
          }
        >
          <Link2 className="size-4" /> Link @{match.username}
        </Button>
      </section>
    );
  }

  const showInvite = () => {
    setOpen(true);
    start(async () => {
      const res = await getClientInvite(contractor.id);
      if (!res.ok) {
        setOpen(false);
        return void toast.error(res.error);
      }
      setInvite(res.data!);
    });
  };

  return (
    <section className="flex flex-col gap-4 rounded-[var(--radius-card)] bg-surface p-5 ring-1 ring-inset ring-line/70 sm:p-6">
      <div className="flex items-start gap-4">
        <span className="inline-flex size-12 shrink-0 items-center justify-center rounded-full bg-sunken">
          <Link2 className="size-5" />
        </span>
        <div className="min-w-0">
          <p className="display text-xl font-bold">Connect with {first}</p>
          <p className="mt-1 text-[14px] text-ink-2">
            Send a personal link or let them scan a code. They tap Connect, and you both see the same entries, including the ones already here.
          </p>
        </div>
      </div>
      <Button className="self-start" disabled={busy} onClick={showInvite}>
        <QrIcon className="size-4" /> Connect {first}
      </Button>
      <details>
        <summary className="flex min-h-11 w-fit cursor-pointer items-center text-[14px] font-medium text-ink-2 hover:text-ink">Use their username instead</summary>
        <div className="pt-2">
          <AddByUsername
            label={`${first}’s username`}
            actionLabel="Link"
            onAdd={async (username) => {
              const res = await linkClient(contractor.id, username);
              if (!res.ok) {
                toast.error(res.error);
                return false;
              }
              toast.success(res.message ?? "Linked");
              router.refresh();
              return true;
            }}
            inviteLabel={`Send ${first} a personal link`}
            onInviteLink={showInvite}
          />
        </div>
      </details>
      <Sheet open={open} onClose={() => setOpen(false)} title={`Connect ${first}`} description="They scan this with their phone’s camera, or open the link you send.">
        {invite ? (
          <div className="flex flex-col gap-4 pb-2">
            <InviteQr url={invite.url} />
            <Button
              size="lg"
              onClick={() => window.open(whatsappUrl(inviteMessage(contractor.name, me, window.location.origin, invite.url), whatsappTo), "_blank", "noopener,noreferrer")}
            >
              <MessageCircle className="size-4" /> Send on WhatsApp
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                navigator.clipboard.writeText(invite.url).then(
                  () => toast.success("Link copied"),
                  () => toast.error("Could not copy. Send it on WhatsApp instead."),
                )
              }
            >
              <Copy className="size-4" /> Copy link
            </Button>
            <p className="text-[13px] text-ink-3">
              Only share this with {first}: whoever opens it and connects sees your shared entries with them. Works once, until {formatDateTime(invite.expiresAt)}.
            </p>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const res = await cancelClientInvite(contractor.id);
                  if (!res.ok) return void toast.error(res.error);
                  toast.success(res.message ?? "Link cancelled");
                  setInvite(null);
                  setOpen(false);
                })
              }
            >
              Cancel this link
            </Button>
          </div>
        ) : (
          <p className="py-10 text-center text-ink-2">Making the link…</p>
        )}
      </Sheet>
    </section>
  );
}

function InviteQr({ url }: { url: string }) {
  const { size, d } = qrPath(url);
  return (
    <div className="mx-auto rounded-3xl bg-white p-5 ring-1 ring-inset ring-line">
      <svg viewBox={`0 0 ${size} ${size}`} className="size-56" shapeRendering="crispEdges" role="img" aria-label="QR code to connect on Lekha">
        <path d={d} fill="#1d1d1b" />
      </svg>
    </div>
  );
}

/**
 * They linked to you first, so entries you made before that are still closed to them. A name on
 * Lekha is whatever its owner typed, so you confirm it is the same person before they open up.
 */
export function HistoryCard({
  prompt,
  person,
}: {
  /** merge: the link sits on a separate, empty card that folds into this person's own card. */
  prompt: { kind: "open" | "merge"; cardId: string; cardName: string; linkedId?: string };
  person: { username: string | null; fullName: string; photo: string | null };
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const who = person.username ? `${person.fullName} (@${person.username})` : person.fullName;
  return (
    <section className="flex flex-col gap-4 rounded-[var(--radius-card)] bg-in-soft p-5 ring-1 ring-inset ring-in/20 sm:flex-row sm:items-center sm:p-6">
      <Avatar name={person.fullName} src={person.photo} className="size-12" />
      <div className="min-w-0 flex-1">
        <p className="display text-xl font-bold">Is this your {prompt.cardName}?</p>
        <p className="mt-1 text-[14px] text-ink-2">
          {who} is linked with you on Lekha, but can’t see the entries you already have with {prompt.cardName}. Confirm it’s the same person to show
          them{prompt.kind === "merge" ? " and keep one card for both" : ""}.
        </p>
      </div>
      <Button
        disabled={busy}
        onClick={() =>
          start(async () => {
            const res = prompt.kind === "merge" ? await mergeContractors(prompt.linkedId!, prompt.cardId) : await openClientHistory(prompt.cardId);
            if (!res.ok) return void toast.error(res.error);
            toast.success("Done. They can see your entries now.");
            if (prompt.kind === "merge") router.push(`/contractors/${prompt.cardId}`);
            router.refresh();
          })
        }
      >
        <Link2 className="size-4" /> Yes, show entries
      </Button>
    </section>
  );
}

/** Undo a link, kept out of the way in the client's action row. */
export function UnlinkButton({ contractor }: { contractor: { id: string; name: string } }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  return (
    <Button
      variant="ghost"
      disabled={busy}
      onClick={() => {
        if (!window.confirm(`Unlink ${contractor.name}? They lose access to your shared accounts. Every entry stays.`)) return;
        start(async () => {
          const res = await unlinkClient(contractor.id);
          if (!res.ok) return void toast.error(res.error);
          toast.success(res.message ?? "Unlinked");
          router.refresh();
        });
      }}
    >
      Unlink
    </Button>
  );
}
