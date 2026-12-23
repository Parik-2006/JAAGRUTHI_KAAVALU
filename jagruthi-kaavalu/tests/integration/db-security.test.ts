import { afterAll, describe, expect, it } from "vitest";
import { as, email, errCode, household, physicalDevice, sha, sql, tok, TEST_URL, user } from "../helpers/db";

const d = TEST_URL ? describe : describe.skip;
afterAll(async () => { if (sql) await sql.end(); });

async function invite(admin: string, hid: string, to: string) {
  const t = tok();
  await as(admin, (tx) => tx`select public.create_invitation(${hid}, ${to}, ${sha(t)}, 72)`);
  return t;
}

d("tenant isolation", () => {
  it("a member of household A cannot read or act on household B", async () => {
    const A = await household(); const B = await household();
    const devB = await physicalDevice(B.hid);
    const [alertB] = await sql`insert into public.alert_events (household_id, device_id, type, severity, is_simulation)
      values (${B.hid}, ${devB}, 'POSSIBLE_LEAK', 'critical', false) returning id`;
    await sql`insert into public.sensor_readings (household_id, device_id, boot_id, sequence_number, sampled_at, mq6_adc, mq2_adc)
      values (${B.hid}, ${devB}, 'b1', 1, now(), 240, 770)`;

    const seen = await as(A.admin, async (tx) => ({
      households: (await tx`select id from public.households`).map((r) => r.id),
      devices: (await tx`select id from public.devices where id = ${devB}`).length,
      alerts: (await tx`select id from public.alert_events where id = ${alertB!.id}`).length,
      readings: (await tx`select id from public.sensor_readings where device_id = ${devB}`).length,
      members: (await tx`select user_id from public.household_members where household_id = ${B.hid}`).length,
      profile: (await tx`select id from public.profiles where id = ${B.admin}`).length,
      timeline: (await tx`select * from public.household_timeline where household_id = ${B.hid}`).length,
    }));
    expect(seen).toEqual({ households: [A.hid], devices: 0, alerts: 0, readings: 0, members: 0, profile: 0, timeline: 0 });

    expect(await errCode(as(A.admin, (tx) => tx`select public.request_shutoff(${devB}, 'cross-tenant-1', null)`))).toBe("FORBIDDEN");
    expect(await errCode(as(A.admin, (tx) => tx`select public.acknowledge_alert(${alertB!.id})`))).toBe("FORBIDDEN");
    expect(await errCode(as(A.admin, (tx) => tx`select public.rename_device(${devB}, 'mine')`))).toBe("FORBIDDEN");
    expect(await errCode(as(A.admin, (tx) => tx`select public.unpair_device(${devB})`))).toBe("FORBIDDEN");
    expect(await errCode(as(A.admin, (tx) => tx`select public.create_invitation(${B.hid}, 'x@test.local', ${sha(tok())}, 72)`))).toBe("FORBIDDEN");
  });

  it("authenticated users cannot write tables directly or escalate their role", async () => {
    const A = await household();
    expect(await errCode(as(A.admin, (tx) => tx`update public.profiles set system_role = 'system_admin' where id = ${A.admin}`))).toMatch(/permission denied/);
    expect(await errCode(as(A.admin, (tx) => tx`insert into public.household_members (household_id, user_id, role) values (${A.hid}, ${A.admin}, 'admin')`))).toMatch(/permission denied/);
    expect(await errCode(as(A.admin, (tx) => tx`select * from public.device_credentials`))).toMatch(/permission denied/);
    expect(await errCode(as(A.admin, (tx) => tx`insert into public.device_commands (device_id, is_simulation, idempotency_key, expires_at) values (gen_random_uuid(), false, 'xxxxxxxxxx', now())`))).toMatch(/permission denied/);
    const ok = await as(A.admin, (tx) => tx`update public.profiles set display_name = 'Asha' where id = ${A.admin} returning display_name`);
    expect(ok[0]!.display_name).toBe("Asha");
  });

  it("system admins see device telemetry but not household membership or invitations", async () => {
    const A = await household();
    const eng = await user(email("eng"));
    await sql`update public.profiles set system_role = 'system_admin' where id = ${eng}`;
    const dev = await physicalDevice(A.hid);
    await as(A.admin, (tx) => tx`select public.create_invitation(${A.hid}, ${email("inv")}, ${sha(tok())}, 72)`);
    const r = await as(eng, async (tx) => ({
      device: (await tx`select id from public.devices where id = ${dev}`).length,
      households: (await tx`select id from public.households where id = ${A.hid}`).length,
      members: (await tx`select 1 from public.household_members where household_id = ${A.hid}`).length,
      invitations: (await tx`select 1 from public.household_invitations where household_id = ${A.hid}`).length,
      profile: (await tx`select 1 from public.profiles where id = ${A.admin}`).length,
    }));
    expect(r).toEqual({ device: 1, households: 0, members: 0, invitations: 0, profile: 0 });
    expect(await errCode(as(eng, (tx) => tx`select public.request_shutoff(${dev}, 'engineer-attempt', null)`))).toBe("FORBIDDEN");
  });
});

d("household membership limits", () => {
  it("allows admin + 3 members (including pending invites) and rejects the fourth", async () => {
    const A = await household();
    for (let i = 0; i < 3; i++) await invite(A.admin, A.hid, email(`m${i}`));
    expect(await errCode(invite(A.admin, A.hid, email("m4")))).toBe("HOUSEHOLD_FULL");
  });

  it("concurrent invitations never exceed the cap", async () => {
    const A = await household();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => errCode(invite(A.admin, A.hid, email(`c${i}`)))));
    expect(results.filter((r) => r === "OK")).toHaveLength(3);
    expect(results.filter((r) => r === "HOUSEHOLD_FULL")).toHaveLength(5);
  });

  it("concurrent acceptance plus a direct insert cannot create a fifth account", async () => {
    const A = await household();
    const emails = [email("a"), email("b"), email("c")];
    const users = await Promise.all(emails.map((e) => user(e)));
    const tokens: string[] = [];
    for (const e of emails) tokens.push(await invite(A.admin, A.hid, e));
    const res = await Promise.all(users.map((u, i) => errCode(as(u, (tx) => tx`select public.accept_invitation(${sha(tokens[i]!)})`))));
    expect(res).toEqual(["OK", "OK", "OK"]);
    const extra = await user(email("extra"));
    expect(await errCode(sql`insert into public.household_members (household_id, user_id, role) values (${A.hid}, ${extra}, 'member')`)).toBe("HOUSEHOLD_FULL");
    const { n } = (await sql`select count(*)::int as n from public.household_members where household_id = ${A.hid}`)[0]!;
    expect(n).toBe(4);
  });

  it("rejects duplicate invitations and inviting an existing member", async () => {
    const A = await household();
    const e = email("dup");
    await invite(A.admin, A.hid, e);
    expect(await errCode(invite(A.admin, A.hid, e.toUpperCase()))).toBe("DUPLICATE_INVITATION");
    const { email: adminEmail } = (await sql`select email::text from public.profiles where id = ${A.admin}`)[0]!;
    expect(await errCode(invite(A.admin, A.hid, adminEmail))).toBe("ALREADY_MEMBER");
  });

  it("revoked invitations release their slot", async () => {
    const A = await household();
    for (let i = 0; i < 3; i++) await invite(A.admin, A.hid, email(`r${i}`));
    const [inv] = await sql`select id from public.household_invitations where household_id = ${A.hid} limit 1`;
    await as(A.admin, (tx) => tx`select public.revoke_invitation(${inv!.id})`);
    expect(await errCode(invite(A.admin, A.hid, email("r-new")))).toBe("OK");
  });

  it("expired invitations release their slot and cannot be accepted", async () => {
    const A = await household();
    const e = email("exp");
    const u = await user(e);
    const t = await invite(A.admin, A.hid, e);
    await sql`update public.household_invitations set expires_at = now() - interval '1 minute' where token_hash = ${sha(t)}`;
    expect(await errCode(as(u, (tx) => tx`select public.accept_invitation(${sha(t)})`))).toBe("INVITATION_EXPIRED");
  });
});

d("invitation acceptance", () => {
  it("binds acceptance to the invited, verified email and prevents replay", async () => {
    const A = await household();
    const e = email("bound");
    const t = await invite(A.admin, A.hid, e);
    const intruder = await user(email("intruder"));
    expect(await errCode(as(intruder, (tx) => tx`select public.accept_invitation(${sha(t)})`))).toBe("INVITATION_EMAIL_MISMATCH");
    const B = await user(e.replace("@", "+x@"));
    expect(await errCode(as(B, (tx) => tx`select public.accept_invitation(${sha(t)})`))).toBe("INVITATION_EMAIL_MISMATCH");
    const unverified = await user(email("unv"), false);
    const t2 = await sql`select email::text from public.profiles where id = ${unverified}`;
    const tu = await invite(A.admin, A.hid, t2[0]!.email);
    expect(await errCode(as(unverified, (tx) => tx`select public.accept_invitation(${sha(tu)})`))).toBe("EMAIL_NOT_VERIFIED");
    const invitee = await user(e);
    expect(await errCode(as(invitee, (tx) => tx`select public.accept_invitation(${sha(t)})`))).toBe("OK");
    expect(await errCode(as(invitee, (tx) => tx`select public.accept_invitation(${sha(t)})`))).toBe("INVITATION_NOT_PENDING");
    expect(await errCode(as(intruder, (tx) => tx`select public.accept_invitation(${sha("not-a-token")})`))).toBe("INVITATION_NOT_FOUND");
  });

  it("a user already in a household cannot join a second one", async () => {
    const A = await household(); const B = await household();
    const { email: e } = (await sql`select email::text from public.profiles where id = ${B.admin}`)[0]!;
    const t = await invite(A.admin, A.hid, e);
    expect(await errCode(as(B.admin, (tx) => tx`select public.accept_invitation(${sha(t)})`))).toBe("ALREADY_IN_HOUSEHOLD");
  });
});

d("member lifecycle", () => {
  it("removed members lose access immediately", async () => {
    const A = await household();
    const e = email("rm"); const m = await user(e);
    const t = await invite(A.admin, A.hid, e);
    await as(m, (tx) => tx`select public.accept_invitation(${sha(t)})`);
    const dev = await physicalDevice(A.hid);
    expect((await as(m, (tx) => tx`select id from public.devices where id = ${dev}`)).length).toBe(1);
    await as(A.admin, (tx) => tx`select public.remove_member(${A.hid}, ${m})`);
    expect((await as(m, (tx) => tx`select id from public.devices where id = ${dev}`)).length).toBe(0);
    expect(await errCode(as(m, (tx) => tx`select public.request_shutoff(${dev}, 'after-removal', null)`))).toBe("FORBIDDEN");
  });

  it("admin must transfer before leaving; transfer is proposed, accepted and atomic", async () => {
    const A = await household();
    const e = email("tr"); const m = await user(e);
    await as(m, (tx) => tx`select public.accept_invitation(${sha("x")})`).catch(() => {});
    const t = await invite(A.admin, A.hid, e);
    await as(m, (tx) => tx`select public.accept_invitation(${sha(t)})`);
    expect(await errCode(as(A.admin, (tx) => tx`select public.leave_household()`))).toBe("TRANSFER_REQUIRED");
    // Phase 2: the one-step transfer is no longer callable; a member cannot propose a transfer.
    expect(await errCode(as(A.admin, (tx) => tx`select public.transfer_admin(${A.hid}, ${m})`))).toMatch(/permission denied/);
    expect(await errCode(as(m, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${A.admin})`))).toBe("FORBIDDEN");
    const { id: tid } = (await as(A.admin, (tx) => tx`select public.initiate_admin_transfer(${A.hid}, ${m}) as id`))[0]!;
    expect((await sql`select role from public.household_members where user_id = ${A.admin}`)[0]!.role).toBe("admin");  // nothing changes until accepted
    expect(await errCode(as(A.admin, (tx) => tx`select public.respond_admin_transfer(${tid}, true)`))).toBe("FORBIDDEN");  // only the recipient
    await as(m, (tx) => tx`select public.respond_admin_transfer(${tid}, true)`);
    const roles = await sql`select user_id, role from public.household_members where household_id = ${A.hid} order by role`;
    expect(roles.map((r) => [r.user_id, r.role])).toEqual([[m, "admin"], [A.admin, "member"]]);
    expect(await errCode(as(A.admin, (tx) => tx`select public.leave_household()`))).toBe("OK");
  });
});

d("device pairing", () => {
  it("is one-time, expiring, duplicate-safe and rate-limited", async () => {
    const A = await household(); const B = await household();
    const dev = await physicalDevice(null);
    const code = "ABCD" + tok().slice(0, 4).toUpperCase();
    await sql`insert into public.device_pairing_tokens (device_id, code_hash, expires_at) values (${dev}, ${sha(code)}, now() + interval '10 minutes')`;
    const { id } = (await as(A.admin, (tx) => tx`select public.pair_device(${A.hid}, ${sha(code)}) as id`))[0]!;
    expect(id).toBe(dev);
    const { id: again } = (await as(B.admin, (tx) => tx`select public.pair_device(${B.hid}, ${sha(code)}) as id`))[0]!;
    expect(again).toBeNull();
    // second code for an already-paired device
    const code2 = "WXYZ" + tok().slice(0, 4).toUpperCase();
    await sql`insert into public.device_pairing_tokens (device_id, code_hash, expires_at) values (${dev}, ${sha(code2)}, now() + interval '10 minutes')`;
    expect(await errCode(as(B.admin, (tx) => tx`select public.pair_device(${B.hid}, ${sha(code2)})`))).toBe("DEVICE_ALREADY_PAIRED");
    // expired
    const dev2 = await physicalDevice(null);
    const code3 = "EXPD" + tok().slice(0, 4).toUpperCase();
    await sql`insert into public.device_pairing_tokens (device_id, code_hash, expires_at) values (${dev2}, ${sha(code3)}, now() - interval '1 second')`;
    const { id: exp } = (await as(B.admin, (tx) => tx`select public.pair_device(${B.hid}, ${sha(code3)}) as id`))[0]!;
    expect(exp).toBeNull();
    for (let i = 0; i < 3; i++) await as(B.admin, (tx) => tx`select public.pair_device(${B.hid}, ${sha("guess" + i)})`);
    expect(await errCode(as(B.admin, (tx) => tx`select public.pair_device(${B.hid}, ${sha("guess-x")})`))).toBe("RATE_LIMITED");
  });
});

d("shut-off commands", () => {
  it("concurrent and repeated requests converge on one command", async () => {
    const A = await household();
    const dev = await physicalDevice(A.hid);
    const res = await Promise.all(["k-aaaaaaaa", "k-bbbbbbbb", "k-cccccccc", "k-aaaaaaaa"].map((k) =>
      as(A.admin, async (tx) => (await tx`select (public.request_shutoff(${dev}, ${k}, null)).id as id`)[0]!.id).catch((e) => e.message)));
    expect(new Set(res).size).toBe(1);
    const rows = await sql`select status, is_simulation from public.device_commands where device_id = ${dev}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "QUEUED", is_simulation: false });
  });

  it("enforces forward-only command transitions", async () => {
    const A = await household();
    const dev = await physicalDevice(A.hid);
    const { id } = (await as(A.admin, (tx) => tx`select (public.request_shutoff(${dev}, 'transition-1', null)).id as id`))[0]!;
    expect(await errCode(sql`update public.device_commands set status = 'ACKNOWLEDGED' where id = ${id}`)).toBe("INVALID_COMMAND_TRANSITION");
    await sql`update public.device_commands set status = 'DELIVERED' where id = ${id}`;
    await sql`update public.device_commands set status = 'EXECUTED' where id = ${id}`;
    expect(await errCode(sql`update public.device_commands set status = 'QUEUED' where id = ${id}`)).toBe("INVALID_COMMAND_TRANSITION");
  });

  it("expired open commands do not block a new request", async () => {
    const A = await household();
    const dev = await physicalDevice(A.hid);
    const { id: first } = (await as(A.admin, (tx) => tx`select (public.request_shutoff(${dev}, 'exp-first-1', null)).id as id`))[0]!;
    await sql`update public.device_commands set expires_at = now() - interval '1 second' where id = ${first}`;
    const { id: second } = (await as(A.admin, (tx) => tx`select (public.request_shutoff(${dev}, 'exp-second-1', null)).id as id`))[0]!;
    expect(second).not.toBe(first);
    const { status } = (await sql`select status from public.device_commands where id = ${first}`)[0]!;
    expect(status).toBe("EXPIRED");
  });
});

d("simulation isolation", () => {
  it("keeps virtual and physical data and commands apart at the database level", async () => {
    const A = await household();
    const phys = await physicalDevice(A.hid);
    const { id: virt } = (await as(A.admin, (tx) => tx`select public.create_virtual_device(${A.hid}) as id`))[0]!;
    expect(await errCode(sql`insert into public.sensor_readings (device_id, boot_id, sequence_number, sampled_at) values (${virt}, 'b', 1, now())`)).toBe("SIMULATION_ISOLATION");
    expect(await errCode(sql`insert into public.simulation_sessions (device_id, mode, scenario, created_by) values (${phys}, 'synthetic', 'normal_ambient', ${A.admin})`)).toBe("SIMULATION_ISOLATION");
    expect(await errCode(sql`insert into public.device_commands (device_id, is_simulation, idempotency_key, expires_at) values (${phys}, true, 'sim-to-real-1', now() + interval '1 minute')`)).toBe("SIMULATION_ISOLATION");
    expect(await errCode(sql`insert into public.alert_events (device_id, type, severity, is_simulation) values (${virt}, 'POSSIBLE_LEAK', 'critical', false)`)).toBe("SIMULATION_ISOLATION");
    const [c] = await as(A.admin, (tx) => tx`select (public.request_shutoff(${virt}, 'virtual-cmd-1', null)).is_simulation as sim`);
    expect(c!.sim).toBe(true);
  });
});
