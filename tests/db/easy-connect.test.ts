import { beforeEach, describe, expect, it } from "vitest";
import { as, createDb, rpc, type Db } from "./harness";

const ME = "user_me";
const DIVYA = "user_divya";
const OTHER = "user_other";
const j = (v: unknown) => JSON.stringify(v);
const token = (c: string) => c.repeat(43);

let db: Db;
let ws: string;

const profile = async (id: string, name: string, username: string, phone = "9000000009") => {
  await rpc(db, id, "public.save_my_profile($1, $2)", [name, phone]);
  await rpc(db, id, "public.set_my_username($1)", [username]);
};
const workspace = (id: string, name: string) => rpc<string>(db, id, "public.create_workspace($1, $2, $3)", [name, name, null]);
const card = async (who: string, w: string, name: string, phone: string | null = null) =>
  (await as(db, who, (q) => q<{ id: string }>("insert into public.contractors (workspace_id, name, phone, kind, created_by) values ($1, $2, $3, 'personal', $4) returning id", [w, name, phone, who])))[0].id;
const pay = (id: string) =>
  rpc(db, ME, "public.record_client_payment($1::jsonb)", [j({ workspace_id: ws, contractor_id: id, direction: "paid", amount: "500", txn_date: "2026-11-02" })]);
const seen = async (who: string) => (await as(db, who, (q) => q("select id from public.settlements"))).length;
const invite = (id: string, t: string, who = ME) => rpc(db, who, "public.create_client_invite($1, $2, $3)", [id, t, `sealed-${t[0]}`]);
const accept = (who: string, t: string) =>
  rpc<{ scope: string; card_id: string | null; workspace_id: string | null }>(db, who, "public.accept_invitation($1, $2, $3)", [t, "x", null]);
const row = async (id: string) =>
  (await db.query<{ linked_user_id: string | null; is_active: boolean; merged_into: string | null }>("select linked_user_id, is_active, merged_into from public.contractors where id = $1", [id])).rows[0];
/** Signed in with the phone claims Clerk puts in the session token. */
const withPhone = (who: string, phone: string, verified: boolean) =>
  db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claims', $1, true)", [j({ sub: who, role: "authenticated", phone, phone_verified: verified })]);
    await tx.exec("set local role authenticated");
    return (await tx.query<{ n: number }>("select public.connect_by_verified_phone() as n")).rows[0].n;
  });

beforeEach(async () => {
  db = await createDb();
  await profile(ME, "Vishwa Shah", "vishwa");
  ws = await workspace(ME, "Vishwa Shah");
});

describe("a personal invite for a client card", () => {
  it("connects whoever accepts, whatever names were typed, and opens earlier entries", async () => {
    const c = await card(ME, ws, "Bestie");
    await pay(c);
    await invite(c, token("a"));
    const preview = await rpc<Record<string, unknown>>(db, null, "public.get_invitation_preview($1)", [token("a")]);
    expect(preview).toMatchObject({ scope: "client", status: "pending", invited_by: "Vishwa Shah" });
    expect(JSON.stringify(preview)).not.toContain("Bestie");
    await profile(DIVYA, "Divya Shah", "divya");
    const theirs = await workspace(DIVYA, "Divya Shah");
    const r = await accept(DIVYA, token("a"));
    expect(r).toMatchObject({ scope: "client", workspace_id: theirs });
    expect(r.card_id).toBeTruthy();
    expect((await row(c)).linked_user_id).toBe(DIVYA);
    expect(await seen(DIVYA)).toBe(1);
    const notes = await as(db, ME, (q) => q("select kind, actor_name, href from public.notifications"));
    expect(notes).toEqual([{ kind: "connected", actor_name: "Divya Shah", href: `/contractors/${c}` }]);
  });

  it("works for someone without a workspace", async () => {
    const c = await card(ME, ws, "Divya");
    await pay(c);
    await invite(c, token("a"));
    await profile(DIVYA, "Divya Shah", "divya");
    expect(await accept(DIVYA, token("a"))).toMatchObject({ card_id: null, workspace_id: null });
    expect(await seen(DIVYA)).toBe(1);
  });

  it("folds in the empty card made when they added you first", async () => {
    const c = await card(ME, ws, "Bestie");
    await pay(c);
    await invite(c, token("a"));
    await profile(DIVYA, "Divya Shah", "divya");
    const theirs = await workspace(DIVYA, "Divya Shah");
    await rpc(db, DIVYA, "public.link_client_by_username($1, $2)", [await card(DIVYA, theirs, "Vishwa"), "vishwa"]);
    const auto = (await db.query<{ id: string }>("select id from public.contractors where workspace_id = $1 and linked_user_id = $2", [ws, DIVYA])).rows[0].id;
    await accept(DIVYA, token("a"));
    expect(await row(auto)).toEqual({ linked_user_id: null, is_active: false, merged_into: c });
    expect((await row(c)).linked_user_id).toBe(DIVYA);
    expect(await seen(DIVYA)).toBe(1);
  });

  it("works once, can be cancelled or expire, and is not for yourself", async () => {
    const c = await card(ME, ws, "Divya");
    await pay(c);
    await profile(DIVYA, "Divya Shah", "divya");
    await profile(OTHER, "Someone Else", "someone");
    await invite(c, token("a"));
    await expect(accept(ME, token("a"))).rejects.toThrow(/outside this workspace/);
    expect(await rpc(db, ME, "public.client_invite($1)", [c])).toMatchObject({ token_ciphertext: "sealed-a" });
    await rpc(db, ME, "public.cancel_client_invites($1)", [c]);
    expect(await rpc(db, ME, "public.client_invite($1)", [c])).toBeNull();
    await expect(accept(DIVYA, token("a"))).rejects.toThrow(/no longer valid/);
    await invite(c, token("b"));
    await db.query("update public.invitations set expires_at = now() - interval '1 minute' where status = 'pending'");
    await expect(accept(DIVYA, token("b"))).rejects.toThrow(/no longer valid/);
    await invite(c, token("c"));
    await invite(c, token("d"));
    await accept(DIVYA, token("c"));
    await expect(accept(OTHER, token("c"))).rejects.toThrow(/no longer valid/);
    await expect(accept(OTHER, token("d"))).rejects.toThrow(/no longer valid/);
    expect(await seen(OTHER)).toBe(0);
  });

  it("only people who can edit the workspace can make, read or cancel one", async () => {
    const c = await card(ME, ws, "Divya");
    await expect(invite(c, token("a"), OTHER)).rejects.toThrow();
    await expect(rpc(db, OTHER, "public.client_invite($1)", [c])).rejects.toThrow();
    await expect(rpc(db, OTHER, "public.cancel_client_invites($1)", [c])).rejects.toThrow();
  });
});

describe("a mobile number confirmed by SMS", () => {
  it("connects the card with exactly that number, once", async () => {
    const c = await card(ME, ws, "Bestie", "098765 43210");
    await pay(c);
    await profile(DIVYA, "Divya Shah", "divya");
    expect(await withPhone(DIVYA, "+919876543210", true)).toBe(1);
    expect((await row(c)).linked_user_id).toBe(DIVYA);
    expect(await seen(DIVYA)).toBe(1);
    expect(await withPhone(DIVYA, "+919876543210", true)).toBe(0);
  });

  it("never acts on an unverified or typed number, or another country's lookalike", async () => {
    const c = await card(ME, ws, "Bestie", "9876543210");
    await pay(c);
    await profile(DIVYA, "Divya Shah", "divya", "9876543210");
    expect(await rpc(db, DIVYA, "public.connect_by_verified_phone()")).toBe(0);
    expect(await withPhone(DIVYA, "+919876543210", false)).toBe(0);
    expect(await withPhone(DIVYA, "+19876543210", true)).toBe(0);
    expect((await row(c)).linked_user_id).toBeNull();
    expect(await seen(DIVYA)).toBe(0);
  });

  it("leaves it alone when two cards share the number", async () => {
    const a = await card(ME, ws, "Divya", "9876543210");
    await card(ME, ws, "Divya office", "9876543210");
    await profile(DIVYA, "Divya Shah", "divya");
    expect(await withPhone(DIVYA, "+919876543210", true)).toBe(0);
    expect((await row(a)).linked_user_id).toBeNull();
  });
});
