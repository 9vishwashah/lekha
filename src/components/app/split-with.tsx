"use client";
import { useEffect, useMemo, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { ClientPicker, type ClientOption } from "@/components/app/client-picker";
import { Avatar } from "@/components/ui/bits";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { computeShares } from "@/lib/domain/split";
import { formatINR, MoneyError, tryPaise } from "@/lib/domain/money";
import { cn } from "@/lib/cn";

const ME = "me";

/**
 * Who the bill was for. Always split equally between the people it was for:
 *   all   everyone, you included
 *   them  only the other people (you paid on their behalf)
 *   me    only you (one other person paid it for you)
 */
type ForWhom = "all" | "them" | "me";

/**
 * "With whom" on an expense. Empty, it stays out of the way and the expense is simply yours.
 * With people chosen, it asks two plain questions, "Who paid?" and "Who was it for?", and
 * shows in rupees what each answer means before you pick it. Each person's part lands on
 * their client page; the server works out the amounts again before saving.
 */
export function SplitWith({
  clients,
  amount,
  initial,
  onChange,
  onShares,
}: {
  clients: ClientOption[];
  amount: string;
  initial?: string;
  onChange: (state: { splitting: boolean; theyPaid: boolean }) => void;
  /** The worked-out shares, for a live preview. */
  onShares?: (shares: { you: bigint; people: { name: string; amount: bigint }[] } | null) => void;
}) {
  const [people, setPeople] = useState<string[]>(initial ? [initial] : []);
  const [picking, setPicking] = useState(false);
  const [added, setAdded] = useState<ClientOption[]>([]);
  const [paidBy, setPaidBy] = useState<string>(ME);
  const [forWhom, setForWhom] = useState<ForWhom>("all");

  const all = useMemo(() => [...clients, ...added], [clients, added]);
  const nameOf = (id: string) => all.find((c) => c.id === id)?.name ?? "Someone";
  const first = (id: string) => nameOf(id).split(" ")[0];
  const solo = people.length === 1;
  const payer = solo && paidBy === people[0] ? paidBy : ME;
  const youPaid = payer === ME;
  const them = solo ? first(people[0]) : "them";
  const themAll = solo ? first(people[0]) : people.length === 2 ? `${first(people[0])} and ${first(people[1])}` : `the ${people.length} of them`;

  const total = tryPaise(amount);

  /** Equal shares for one answer to "Who was it for?". */
  const sharesFor = (f: ForWhom): Map<string, bigint> | null => {
    if (!people.length || total === null || total <= 0n) return null;
    const ids = f === "all" ? [ME, ...people] : f === "them" ? people : [ME];
    try {
      return new Map(computeShares(total, "equal", ids.map((id) => ({ participantId: id }))).map((s) => [s.participantId, s.amount]));
    } catch (e) {
      if (e instanceof MoneyError) return null;
      throw e;
    }
  };
  // sharesFor reads total and people only
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shares = useMemo(() => sharesFor(forWhom), [total, people, forWhom]);

  useEffect(() => {
    onShares?.(shares ? { you: shares.get(ME) ?? 0n, people: people.map((id) => ({ name: nameOf(id), amount: shares.get(id) ?? 0n })) } : null);
    // nameOf only reads the client list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shares, people, onShares]);

  const update = (next: string[]) => {
    setPeople(next);
    const stillPaid = next.length === 1 && paidBy === next[0];
    if (!stillPaid) setPaidBy(ME);
    // "All for me" makes sense only when one other person paid.
    if (!stillPaid && forWhom === "me") setForWhom("all");
    onChange({ splitting: next.length > 0, theyPaid: stillPaid });
  };
  const choosePayer = (id: string) => {
    setPaidBy(id);
    // Paying only for yourself, or only for the person who paid, leaves no one owing anything.
    if (id === ME && forWhom === "me") setForWhom("all");
    if (id !== ME && forWhom === "them") setForWhom("all");
    onChange({ splitting: true, theyPaid: id !== ME });
  };

  /** What an answer means, in one line of rupees. */
  const outcome = (f: ForWhom) => {
    const s = sharesFor(f);
    if (!s) return null;
    if (youPaid) {
      const owed = people.reduce((t, id) => t + (s.get(id) ?? 0n), 0n);
      return solo ? `${them} owes you ${formatINR(owed)}` : `They owe you ${formatINR(owed)} in all`;
    }
    return `You owe ${them} ${formatINR(s.get(ME) ?? 0n)}`;
  };

  const choices: { value: ForWhom; label: string; hint: string }[] = youPaid
    ? [
        { value: "all", label: "Split equally, me included", hint: `You shared it with ${themAll}. Only your part is your expense.` },
        { value: "them", label: solo ? `All for ${them}` : "Only for them, not me", hint: `You paid on ${solo ? `${them}'s` : "their"} behalf. None of it is your expense.` },
      ]
    : [
        { value: "all", label: "Split equally between us", hint: "You both shared it. You pay back your half." },
        { value: "me", label: "All for me", hint: `${them} paid for something that was only yours. You pay back all of it.` },
      ];

  const summary: { key: string; text: string }[] = [];
  if (shares) {
    if (youPaid) {
      for (const id of people) {
        const a = shares.get(id) ?? 0n;
        if (a > 0n) summary.push({ key: id, text: `${first(id)} owes you ${formatINR(a)}` });
      }
    } else {
      const a = shares.get(ME) ?? 0n;
      if (a > 0n) summary.push({ key: "you", text: `You owe ${them} ${formatINR(a)}` });
    }
    const mine = shares.get(ME) ?? 0n;
    summary.push({ key: "mine", text: mine > 0n ? `Your expense ${formatINR(mine)}` : "None of it is your expense" });
  }

  const payload = people.length
    ? JSON.stringify({
        people: people.map((id) => ({ contractor_id: id })),
        include_me: forWhom !== "them",
        method: "equal",
        paid_by: youPaid ? null : payer,
        payer_shares: youPaid || forWhom !== "me",
      })
    : "";

  return (
    <section aria-label="With whom" className="flex flex-col gap-4 rounded-[24px] bg-sunken p-4 sm:p-5">
      <input type="hidden" name="split" value={payload} />
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[15px] font-semibold">With whom</div>
          <div className="text-[13px] text-ink-2">{people.length ? "Each person's part goes straight to their client page" : "Just you. Add someone if they shared this bill or paid it."}</div>
        </div>
        <Button variant={people.length ? "ghost" : "secondary"} size="sm" onClick={() => setPicking(!picking)}>
          {picking ? "Done" : <><Plus className="size-4" /> {people.length ? "Add" : "Split"}</>}
        </Button>
      </div>

      {people.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {people.map((id) => (
            <li key={id} className="inline-flex h-11 items-center gap-2 rounded-full bg-white pl-1.5 pr-1 ring-1 ring-inset ring-line">
              <Avatar name={nameOf(id)} className="size-8" tone="sunken" />
              <span className="max-w-40 truncate text-sm font-medium">{nameOf(id)}</span>
              <button
                type="button"
                aria-label={`Remove ${nameOf(id)}`}
                onClick={() => update(people.filter((p) => p !== id))}
                className="inline-flex size-9 items-center justify-center rounded-full hover:bg-sunken"
              >
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {picking && (
        <ClientPicker
          clients={clients}
          selected={people}
          onChange={(ids, newOne) => {
            if (newOne) setAdded((a) => [...a, newOne]);
            update(ids);
          }}
        />
      )}

      {people.length > 0 && (
        <>
          <div className="flex flex-col gap-2">
            <div className="text-sm font-semibold">1. Who paid the bill?</div>
            {solo ? (
              <Segmented
                label="Who paid the bill"
                value={payer}
                onChange={choosePayer}
                options={[
                  { value: ME, label: "I paid" },
                  { value: people[0], label: `${them} paid` },
                ]}
              />
            ) : (
              <p className="text-[13px] text-ink-2">You paid. If one of them paid for the group, add only that person here, or use a shared account.</p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <div className="text-sm font-semibold">2. Who was it for?</div>
            <div role="radiogroup" aria-label="Who was it for" className="flex flex-col gap-2">
              {choices.map((c) => {
                const active = forWhom === c.value;
                const result = outcome(c.value);
                return (
                  <button
                    key={c.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setForWhom(c.value)}
                    className={cn(
                      "flex min-h-14 items-start gap-3 rounded-2xl p-3 text-left ring-inset transition-colors",
                      active ? "bg-white ring-2 ring-ink" : "bg-white/60 ring-1 ring-line hover:bg-white",
                    )}
                  >
                    <span className={cn("mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full ring-1 ring-inset", active ? "bg-ink text-surface ring-ink" : "ring-line")}>
                      {active && <Check className="size-3.5" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{c.label}</span>
                      <span className="block text-[13px] text-ink-2">{c.hint}</span>
                      {result && <span className="num mt-1 block text-[13px] font-semibold">{result}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {shares && (
            <ul aria-label="Each person's part" className="flex flex-col divide-y divide-line rounded-2xl bg-white px-3 ring-1 ring-inset ring-line">
              {[ME, ...people].map((id) => {
                const a = shares.get(id);
                return (
                  <li key={id} className="flex min-h-12 items-center gap-3 py-2">
                    <span className={cn("min-w-0 flex-1 truncate font-medium", a === undefined && "text-ink-3")}>{id === ME ? "Your part" : `${nameOf(id)}'s part`}</span>
                    <span className={cn("num shrink-0 text-right font-semibold", a === undefined && "font-normal text-ink-3")}>{a === undefined ? "Nothing" : formatINR(a)}</span>
                  </li>
                );
              })}
            </ul>
          )}

          {summary.length > 0 && (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 rounded-2xl bg-ink px-4 py-3 text-sm font-medium text-surface">
              {summary.map((s) => (
                <li key={s.key} className="num">{s.text}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
