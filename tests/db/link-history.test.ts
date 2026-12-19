import { beforeEach, describe, expect, it } from "vitest";
import { as, createDb, rpc, type Db } from "./harness";

const ME = "user_me";
const DIVYA = "user_divya";
const j = (v: unknown) => JSON.stringify(v);
type Prompt = { kind: string; card_id: string; linked_id?: string } | null;

let db: Db;
let ws: string;
let theirs: string;

const person = async (id: string, name: string, username: string, phone: string) => {
  await rpc(db, id, "public.save_my_profile($1, $2)", [name, phone]);
  await rpc(db, id, "public.set_my_username($1)", [username]);
  return rpc<string>(db, id, "public.create_workspace($1, $2, $3)", [name, name, null]);
};
const card = async (who: string, workspace: string, name: string) =>
  (await as(db, who, (q) => q<{ id: string }>("insert into public.contractors (workspace_id, name, kind, created_by) values ($1, $2, 'personal', $3) returning id", [workspace, name, who])))[0].id;
const pay = (id: string) =>
  rpc(db, ME, "public.record_client_payment($1::jsonb)", [j({ workspace_id: ws, contractor_id: id, direction: "paid", amount: "500", txn_date: "2026-11-02" })]);
/** Divya adds me by username, the way the app does it. */
const theyAddMe = async () => rpc(db, DIVYA, "public.link_client_by_username($1, $2)", [await card(DIVYA, theirs, "Vishwa Shah"), "vishwa"]);
const prompt = (id: string) => rpc<Prompt>(db, ME, "public.client_history_prompt($1)", [id]);
const seen = async () => (await as(db, DIVYA, (q) => q<{ amount: string }>("select amount from public.settlements"))).map((r) => Number(r.amount));
const linkedCard = async () => (await as(db, ME, (q) => q<{ id: string }>("select id from public.contractors where workspace_id = $1 and linked_user_id = $2", [ws, DIVYA])))[0].id;

beforeEach(async () => {
  db = await createDb();
  ws = await person(ME, "Vishwa Shah", "vishwa", "9000000001");
});

describe("entries from before a friend joined, when they link first", () => {
  it("same name: nothing opens until I confirm, then they see every entry", async () => {
    const mine = await card(ME, ws, "divya shah");
    await pay(mine);
    theirs = await person(DIVYA, "Divya Shah", "divya", "9000000002");
    await theyAddMe();
    expect(await seen()).toEqual([]);
    expect(await prompt(mine)).toMatchObject({ kind: "open", card_id: mine });
    const note = await as(db, ME, (q) => q<{ href: string }>("select href from public.notifications where kind = 'joined'"));
    expect(note).toEqual([{ href: `/contractors/${mine}` }]);
    await rpc(db, ME, "public.open_client_history($1)", [mine]);
    expect(await seen()).toEqual([500]);
    expect(await prompt(mine)).toBeNull();
  });

  it("first name only: asks from either card, and merging keeps mine and opens its entries", async () => {
    const mine = await card(ME, ws, "Divya");
    await pay(mine);
    theirs = await person(DIVYA, "Divya Shah", "divya", "9000000002");
    await theyAddMe();
    const fresh = await linkedCard();
    expect(fresh).not.toBe(mine);
    const expected = { kind: "merge", card_id: mine, linked_id: fresh };
    expect(await prompt(mine)).toMatchObject(expected);
    expect(await prompt(fresh)).toMatchObject(expected);
    expect(await seen()).toEqual([]);
    await rpc(db, ME, "public.merge_contractors($1, $2)", [fresh, mine]);
    expect(await linkedCard()).toBe(mine);
    expect(await seen()).toEqual([500]);
    expect(await prompt(mine)).toBeNull();
    await pay(mine);
    expect(await seen()).toEqual([500, 500]);
  });

  it("does not ask about unrelated people, and they cannot open it themselves", async () => {
    const other = await card(ME, ws, "Rahul");
    await pay(other);
    theirs = await person(DIVYA, "Divya Shah", "divya", "9000000002");
    await theyAddMe();
    expect(await prompt(other)).toBeNull();
    await expect(rpc(db, DIVYA, "public.open_client_history($1)", [other])).rejects.toThrow();
    await expect(rpc(db, DIVYA, "public.client_history_prompt($1)", [other])).rejects.toThrow();
  });
});
