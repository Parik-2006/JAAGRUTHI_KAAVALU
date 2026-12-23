import { afterAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { as, email, errCode, household, physicalDevice, sha, sql, tok, TEST_URL, user } from "../helpers/db";

/* Phase 2 database rules, exercised as the restricted `authenticated` role (RLS applies).
 * Race tests force real overlap: transaction 1 is held open after its work, transaction 2 is
 * shown to block on the household/device lock, then 1 commits and 2's outcome is checked. */

const d = TEST_URL ? describe : describe.skip;
afterAll(async () => { if (sql) await sql.end(); });

async function invite(admin: string, hid: string, to: string) {
  const t = tok();
  await as(admin, (tx) => tx`select public.create_invitation(${hid}, ${to}, ${sha(t)}, 72)`);
  return t;
}
async function join(admin: string, hid: string) {
  const e = email("m"); const u = await user(e);
  await as(u, async (tx) => tx`select public.accept_invitation(${sha(await invite(admin, hid, e))})`);
  return u;
}
const seats = async (hid: string) => (await sql`select count(*) filter (where occupies_seat)::int s, count(*)::int a,
  count(*) filter (where role = 'admin')::int admins from public.household_members where household_id = ${hid}`)[0]!;

/** Runs fn as `uid` inside a transaction that stays open until release() is called. */
function held<T>(uid: string, fn: (tx: postgres.TransactionSql) => Promise<T>) {
  let release!: () => void; let ready!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const isReady = new Promise<void>((r) => (ready = r));
  const result = sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: uid })}, true)`;
    await tx.unsafe("set local role authenticated");
    const v = await fn(tx); ready(); await gate; return v;
  }).then(() => "OK", (e: { message: string }) => e.message);
  return { result, release, ready: isReady };
}
/** Resolves to "PENDING" if p has not settled within ms (it is blocked on a lock). */
const stillPending = (p: Promise<unknown>, ms = 400) => Promise.race([p.then(() => "SETTLED"), new Promise((r) => setTimeout(() => r("PENDING"), ms))]);

d("household seats (3 family seats + 1 administrator)", () => {
  it("scenario A: admin-only plus three members is valid; a fourth member is rejected", async () => {
    const A = await household();
    for (let i = 0; i < 3; i++) await join(A.admin, A.hid);
    expect(await seats(A.hid)).toEqual({ s: 3, a: 4, admins: 1 });
    expect(await errCode(as(A.admin, (tx) => tx`select public.create_invitation(${A.hid}, ${email("x")}, ${sha(tok())}, 72)`))).toBe("HOUSEHOLD_FULL");
    expect(await errCode(sql`insert into public.household_members (household_id, user_id, role) values (${A.hid}, ${await user(email("d"))}, 'member')`)).toBe("HOUSEHOLD_FULL");
  });

  it("scenario B: an administrator who also uses a seat leaves room for two members", async () => {
    const A = await household();
    await as(A.admin, (tx) => tx`select public.set_admin_seat(${A.hid}, true)`);
    await join(A.admin, A.hid); await join(A.admin, A.hid);
    expect(await seats(A.hid)).toEqual({ s: 3, a: 3, admins: 1 });
    expect(await errCode(as(A.admin, (tx) => tx`select public.create_invitation(${A.hid}, ${email("x")}, ${sha(tok())}, 72)`))).toBe("HOUSEHOLD_FULL");
    // giving the seat back frees one
    await as(A.admin, (tx) => tx`select public.set_admin_seat(${A.hid}, false)`);
    expect(await errCode(as(A.admin, (tx) => tx`select public.create_invitation(${A.hid}, ${email("x")}, ${sha(tok())}, 72)`))).toBe("OK");
    // ...and now the seat is reserved by that invitation, so the admin cannot take it back
    expect(await errCode(as(A.admin, (tx) => tx`select public.set_admin_seat(${A.hid}, true)`))).toBe("HOUSEHOLD_FULL");
  });

  it("scenario C: a second administrator is impossible, even by direct insert", async () => {
    const A = await household();
    const m = await join(A.admin, A.hid);
    expect(await errCode(sql`update public.household_members set role = 'admin' where user_id = ${m}`)).toMatch(/household_one_admin|duplicate key/);
  });

  it("members cannot change seats, roles or membership rows directly", async () => {
    const A = await household(); const m = await join(A.admin, A.hid);
    expect(await errCode(as(m, (tx) => tx`update public.household_members set role = 'admin' where user_id = ${m}`))).toMatch(/permission denied/);
    expect(await errCode(as(m, (tx) => tx`select public.set_admin_seat(${A.hid}, true)`))).toBe("FORBIDDEN");
    expect(await errCode(as(m, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m})`))).toBe("FORBIDDEN");
  });

  it("seat usage is only visible to members of that household", async () => {
    const A = await household(); const B = await household();
    expect(await errCode(as(A.admin, (tx) => tx`select * from public.household_seat_usage(${B.hid})`))).toBe("FORBIDDEN");
    const [u] = await as(A.admin, (tx) => tx`select * from public.household_seat_usage(${A.hid})`);
    expect(u).toMatchObject({ seats_used: 0, pending_invitations: 0, admin_has_seat: false, accounts: 1 });
  });

  it("final-seat race: two acceptances overlap, exactly one wins", async () => {
    const A = await household();
    await join(A.admin, A.hid); await join(A.admin, A.hid);                       // 2 seats used
    const e1 = email("r1"), e2 = email("r2"); const u1 = await user(e1), u2 = await user(e2);
    const t1 = await invite(A.admin, A.hid, e1);                                   // reserves seat 3
    // a second pending invitation over the reservation (as could exist from older data)
    const t2 = tok();
    await sql`insert into public.household_invitations (household_id, email, token_hash, invited_by, expires_at)
      values (${A.hid}, ${e2}, ${sha(t2)}, ${A.admin}, now() + interval '1 hour')`;
    const h = held(u1, (tx) => tx`select public.accept_invitation(${sha(t1)})`);
    await h.ready;
    const second = errCode(as(u2, (tx) => tx`select public.accept_invitation(${sha(t2)})`));
    expect(await stillPending(second)).toBe("PENDING");                           // blocked on the household lock
    h.release();
    expect(await h.result).toBe("OK");
    expect(await second).toBe("HOUSEHOLD_FULL");
    expect((await seats(A.hid)).s).toBe(3);
  });
});

d("invitation lifecycle", () => {
  it("regenerating replaces the credential: the old link stops working, the new one works once", async () => {
    const A = await household(); const e = email("g"); const u = await user(e);
    const old = await invite(A.admin, A.hid, e);
    const { id } = (await sql`select id from public.household_invitations where token_hash = ${sha(old)}`)[0]!;
    const fresh = tok();
    await as(A.admin, (tx) => tx`select public.regenerate_invitation(${id}, ${sha(fresh)}, 72)`);
    expect(await errCode(as(u, (tx) => tx`select public.accept_invitation(${sha(old)})`))).toBe("INVITATION_NOT_FOUND");
    expect(await errCode(as(u, (tx) => tx`select public.accept_invitation(${sha(fresh)})`))).toBe("OK");
    expect(await errCode(as(u, (tx) => tx`select public.accept_invitation(${sha(fresh)})`))).toBe("INVITATION_NOT_PENDING");
  });

  it("expired invitations can be re-issued only if a seat is free; revoked ones cannot be revived", async () => {
    const A = await household(); const e = email("x"); const u = await user(e);
    const t = await invite(A.admin, A.hid, e);
    const { id } = (await sql`update public.household_invitations set expires_at = now() - interval '1 minute' where token_hash = ${sha(t)} returning id`)[0]!;
    expect(await errCode(as(u, (tx) => tx`select public.accept_invitation(${sha(t)})`))).toBe("INVITATION_EXPIRED");
    const t2 = tok();
    await as(A.admin, (tx) => tx`select public.regenerate_invitation(${id}, ${sha(t2)}, 24)`);
    await as(A.admin, (tx) => tx`select public.revoke_invitation(${id})`);
    expect(await errCode(as(u, (tx) => tx`select public.accept_invitation(${sha(t2)})`))).toBe("INVITATION_NOT_PENDING");
    expect(await errCode(as(A.admin, (tx) => tx`select public.regenerate_invitation(${id}, ${sha(tok())}, 24)`))).toBe("INVITATION_NOT_PENDING");
    expect(await errCode(as(A.admin, (tx) => tx`select public.revoke_invitation(${id})`))).toBe("INVITATION_NOT_PENDING");
    const [r] = await sql`select status, revoked_at is not null as stamped from public.household_invitations where id = ${id}`;
    expect(r).toEqual({ status: "revoked", stamped: true });
  });

  it("another household's administrator cannot regenerate, revoke or read invitations", async () => {
    const A = await household(); const B = await household();
    await invite(B.admin, B.hid, email("b"));
    const { id } = (await sql`select id from public.household_invitations where household_id = ${B.hid}`)[0]!;
    expect(await errCode(as(A.admin, (tx) => tx`select public.regenerate_invitation(${id}, ${sha(tok())}, 24)`))).toBe("FORBIDDEN");
    expect(await errCode(as(A.admin, (tx) => tx`select public.revoke_invitation(${id})`))).toBe("FORBIDDEN");
    expect((await as(A.admin, (tx) => tx`select id from public.household_invitations where id = ${id}`)).length).toBe(0);
  });
});

d("administrator transfer", () => {
  it("swaps roles and seat choice atomically; the outgoing admin keeps a seat; exactly one admin", async () => {
    const A = await household();
    const m1 = await join(A.admin, A.hid); await join(A.admin, A.hid); await join(A.admin, A.hid);  // full: admin + 3
    const { id } = (await as(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m1}) as id`))[0]!;
    await as(m1, (tx) => tx`select public.respond_admin_transfer(${id}, true)`);
    const rows = await sql`select user_id, role, occupies_seat from public.household_members where household_id = ${A.hid} and user_id in (${A.admin}, ${m1})`;
    const by = Object.fromEntries(rows.map((r) => [r.user_id, [r.role, r.occupies_seat]]));
    expect(by[A.admin]).toEqual(["member", true]);
    expect(by[m1]).toEqual(["admin", false]);                                     // took the manage-only position
    expect(await seats(A.hid)).toEqual({ s: 3, a: 4, admins: 1 });
    // the former admin lost authority immediately
    expect(await errCode(as(A.admin, (tx) => tx`select public.create_invitation(${A.hid}, ${email("z")}, ${sha(tok())}, 72)`))).toBe("FORBIDDEN");
  });

  it("decline, cancel, expiry and replay are handled; transfers cannot target non-members", async () => {
    const A = await household(); const B = await household();
    const m = await join(A.admin, A.hid);
    expect(await errCode(as(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${B.admin})`))).toBe("MEMBER_NOT_FOUND");
    const { id } = (await as(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m}) as id`))[0]!;
    await as(m, (tx) => tx`select public.respond_admin_transfer(${id}, false)`);
    expect(await errCode(as(m, (tx) => tx`select public.respond_admin_transfer(${id}, true)`))).toBe("TRANSFER_NOT_PENDING");
    const { id: id2 } = (await as(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m}) as id`))[0]!;
    await as(A.admin, (tx) => tx`select public.cancel_admin_transfer(${id2})`);
    expect(await errCode(as(m, (tx) => tx`select public.respond_admin_transfer(${id2}, true)`))).toBe("TRANSFER_NOT_PENDING");
    const { id: id3 } = (await as(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m}) as id`))[0]!;
    await sql`update public.household_admin_transfers set expires_at = now() - interval '1 second' where id = ${id3}`;
    expect(await errCode(as(m, (tx) => tx`select public.respond_admin_transfer(${id3}, true)`))).toBe("TRANSFER_EXPIRED");
    expect((await seats(A.hid)).admins).toBe(1);
  });

  it("removing the recipient cancels the pending transfer", async () => {
    const A = await household(); const m = await join(A.admin, A.hid);
    const { id } = (await as(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m}) as id`))[0]!;
    await as(A.admin, (tx) => tx`select public.remove_member(${A.hid}, ${m})`);
    expect((await sql`select status from public.household_admin_transfers where id = ${id}`)[0]!.status).toBe("cancelled");
  });

  it("concurrent proposals: the second waits for the first and is refused", async () => {
    const A = await household(); const m1 = await join(A.admin, A.hid); const m2 = await join(A.admin, A.hid);
    const h = held(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m1})`);
    await h.ready;
    const second = errCode(as(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m2})`));
    expect(await stillPending(second)).toBe("PENDING");
    h.release();
    expect(await h.result).toBe("OK");
    expect(await second).toBe("TRANSFER_PENDING");
  });

  it("acceptance racing a cancellation: one outcome, never two administrators", async () => {
    const A = await household(); const m = await join(A.admin, A.hid);
    const { id } = (await as(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m}) as id`))[0]!;
    const h = held(m, (tx) => tx`select public.respond_admin_transfer(${id}, true)`);
    await h.ready;
    const cancel = errCode(as(A.admin, (tx) => tx`select public.cancel_admin_transfer(${id})`));
    h.release();
    expect(await h.result).toBe("OK");
    expect(["TRANSFER_NOT_PENDING", "FORBIDDEN"]).toContain(await cancel);           // the old admin is no longer admin
    expect((await seats(A.hid)).admins).toBe(1);
  });
});

d("household lifecycle and integrity", () => {
  it("creation needs a verified email, trims names and is idempotent for a repeated submission", async () => {
    const unverified = await user(email("u"), false);
    expect(await errCode(as(unverified, (tx) => tx`select public.create_household('Home')`))).toBe("EMAIL_NOT_VERIFIED");
    const v = await user(email("v"));
    const { id: a } = (await as(v, (tx) => tx`select public.create_household('  Sharma   home ') as id`))[0]!;
    const { id: b } = (await as(v, (tx) => tx`select public.create_household('Sharma home') as id`))[0]!;
    expect(b).toBe(a);
    expect((await sql`select name from public.households where id = ${a}`)[0]!.name).toBe("Sharma home");
    expect(await errCode(as(v, (tx) => tx`select public.create_household('Another home')`))).toBe("ALREADY_IN_HOUSEHOLD");
    expect(await errCode(as(v, (tx) => tx`select public.create_household(' x ')`))).toBe("VALIDATION_FAILED");
  });

  it("the last administrator leaving archives the household and keeps its history", async () => {
    const A = await household(); const dev = await physicalDevice(A.hid);
    const [al] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation)
      values (${A.hid}, ${dev}, 'POSSIBLE_LEAK', 'critical', false) returning id`;
    const t = await invite(A.admin, A.hid, email("p"));
    await as(A.admin, (tx) => tx`select public.leave_household()`);
    const [h] = await sql`select archived_at is not null as archived from public.households where id = ${A.hid}`;
    expect(h!.archived).toBe(true);
    expect((await sql`select 1 from public.alert_events where id = ${al!.id}`).length).toBe(1);          // history kept
    expect((await sql`select household_id, state from public.devices where id = ${dev}`)[0]).toEqual({ household_id: null, state: "unpaired" });
    expect((await as(A.admin, (tx) => tx`select * from public.preview_invitation(${sha(t)})`)).length).toBe(0);
    expect(await errCode(sql`insert into public.household_members (household_id, user_id, role) values (${A.hid}, ${await user(email("q"))}, 'member')`)).toBe("HOUSEHOLD_ARCHIVED");
  });

  it("rename is limited to the household's own administrator", async () => {
    const A = await household(); const B = await household(); const m = await join(A.admin, A.hid);
    expect(await errCode(as(A.admin, (tx) => tx`select public.rename_household(${B.hid}, 'Taken over')`))).toBe("FORBIDDEN");
    expect(await errCode(as(m, (tx) => tx`select public.rename_household(${A.hid}, 'Mine now')`))).toBe("FORBIDDEN");
    expect(await errCode(as(A.admin, (tx) => tx`select public.rename_household(${A.hid}, '  New   name ')`))).toBe("OK");
  });

  it("commands and alerts must belong to their device's household", async () => {
    const A = await household(); const B = await household(); const devA = await physicalDevice(A.hid);
    expect(await errCode(sql`insert into public.device_commands (household_id, device_id, is_simulation, idempotency_key, expires_at)
      values (${B.hid}, ${devA}, false, 'x-tenant', now() + interval '1 minute')`)).toBe("HOUSEHOLD_MISMATCH");
    expect(await errCode(sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation)
      values (${B.hid}, ${devA}, 'POSSIBLE_LEAK', 'critical', false)`)).toBe("HOUSEHOLD_MISMATCH");
  });

  it("audit records are append-only and not writable by users", async () => {
    const A = await household();
    const [row] = await sql`select id from public.audit_logs where household_id = ${A.hid} limit 1`;
    expect(await errCode(sql`update public.audit_logs set action = 'tampered' where id = ${row!.id}`)).toBe("AUDIT_IMMUTABLE");
    expect(await errCode(sql`delete from public.audit_logs where id = ${row!.id}`)).toBe("AUDIT_IMMUTABLE");
    expect(await errCode(as(A.admin, (tx) => tx`insert into public.audit_logs (actor_type, action) values ('user', 'forged')`))).toMatch(/permission denied/);
    expect(await errCode(as(A.admin, (tx) => tx`select public.purge_audit_logs(365)`))).toBe("FORBIDDEN");
  });

  it("anonymous callers cannot execute any public function", async () => {
    const rows = await sql`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')`;
    expect(rows.map((r) => r.proname)).toEqual([]);
  });
});

d("device pairing race", () => {
  it("one pairing code used by two households at once is consumed exactly once", async () => {
    const A = await household(); const B = await household();
    const dev = await physicalDevice(null);
    const code = tok();
    await sql`insert into public.device_pairing_tokens (device_id, code_hash, expires_at) values (${dev}, ${sha(code)}, now() + interval '10 minutes')`;
    const h = held(A.admin, (tx) => tx`select public.pair_device(${A.hid}, ${sha(code)})`);
    await h.ready;
    const second = as(B.admin, (tx) => tx`select public.pair_device(${B.hid}, ${sha(code)}) as id`).then((r) => r[0]!.id, (e) => e.message);
    expect(await stillPending(second)).toBe("PENDING");                            // blocked on the token row lock
    h.release();
    expect(await h.result).toBe("OK");
    expect(await second).toBeNull();                                               // generic "invalid or expired"
    expect((await sql`select household_id from public.devices where id = ${dev}`)[0]!.household_id).toBe(A.hid);
  });
});
