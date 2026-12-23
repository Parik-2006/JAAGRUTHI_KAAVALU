import "server-only";
import { asService, asUser } from "../db";
import { databaseTenancy, householdTx } from "../tenancy/household";
import { reconcileSoon } from "../tenancy/reconcile";
import { pairingCode, randomToken, sha256, normalisePairingCode } from "../crypto";
import { rateLimit } from "../ratelimit";
import { sendMail } from "../mail";
import { AppError } from "../errors";
import type { CurrentUser } from "../auth";

const appUrl = () => process.env.APP_URL ?? "http://localhost:3000";

export async function createHousehold(user: CurrentUser, name: string) {
  if (!user.emailVerified) throw new AppError("EMAIL_NOT_VERIFIED", 403);
  return asUser(user.id, async (tx) => {
    const [r] = await tx`select public.create_household(${name}) as id`;
    return r!.id as string;
  });
}

/** Creates an invitation bound to the email. The raw token exists only in the link. */
export async function inviteMember(user: CurrentUser & { membership: { householdId: string } }, email: string) {
  const token = randomToken(32);
  await asUser(user.id, (tx) => tx`select public.create_invitation(${user.membership.householdId}, ${email}, ${sha256(token)}, 72)`);
  const link = `${appUrl()}/invite/${token}`;
  const mail = await sendMail(email, `${user.displayName || "A family member"} invited you to Jagruthi Kaavalu`,
    "Open the link and sign in with this email address to join the household. The link expires in 72 hours.", link);
  return { link, emailDelivered: mail.delivered, channel: mail.channel };
}

export const previewInvitation = (user: CurrentUser | null, token: string) =>
  asUser(user?.id ?? "00000000-0000-0000-0000-000000000000", async (tx) => {
    const [r] = await tx`select * from public.preview_invitation(${sha256(token)})`;
    return r ? { householdName: r.household_name as string, email: r.email as string, status: r.status as string } : null;
  });

export const acceptInvitation = (user: CurrentUser, token: string) =>
  asUser(user.id, async (tx) => (await tx`select public.accept_invitation(${sha256(token)}) as id`)[0]!.id as string);

export const revokeInvitation = (user: CurrentUser, id: string) => asUser(user.id, (tx) => tx`select public.revoke_invitation(${id})`);

/** Issues a fresh link for a pending or expired invitation; the previous link stops working. */
export async function regenerateInvitation(user: CurrentUser, id: string) {
  const token = randomToken(32);
  const email = await asUser(user.id, async (tx) => {
    await tx`select public.regenerate_invitation(${id}, ${sha256(token)}, 72)`;
    return (await tx`select email::text from public.household_invitations where id = ${id}`)[0]!.email as string;
  });
  const link = `${appUrl()}/invite/${token}`;
  const mail = await sendMail(email, `${user.displayName || "A family member"} invited you to Jagruthi Kaavalu`,
    "Open the link and sign in with this email address to join the household. The link expires in 72 hours. Any earlier link no longer works.", link);
  return { link, emailDelivered: mail.delivered, channel: mail.channel, email };
}

export const removeMember = (user: CurrentUser, hid: string, uid: string) => asUser(user.id, (tx) => tx`select public.remove_member(${hid}, ${uid})`);
export const leaveHousehold = (user: CurrentUser) => asUser(user.id, (tx) => tx`select public.leave_household()`);
export const renameHousehold = (user: CurrentUser, hid: string, name: string) => asUser(user.id, (tx) => tx`select public.rename_household(${hid}, ${name})`);
export const setAdminSeat = (user: CurrentUser, hid: string, occupies: boolean) => asUser(user.id, (tx) => tx`select public.set_admin_seat(${hid}, ${occupies})`);

/** Administrator transfer: proposed by the administrator, accepted or declined by the member. */
export const initiateTransfer = (user: CurrentUser, hid: string, to: string) =>
  asUser(user.id, async (tx) => (await tx`select public.initiate_admin_transfer(${hid}, ${to}) as id`)[0]!.id as string);
export const cancelTransfer = (user: CurrentUser, id: string) => asUser(user.id, (tx) => tx`select public.cancel_admin_transfer(${id})`);
export const respondTransfer = (user: CurrentUser, id: string, accept: boolean) => asUser(user.id, (tx) => tx`select public.respond_admin_transfer(${id}, ${accept})`);

// Phase 4.5 (database mode): after a registry change commits, the household database's device history is
// reconciled immediately (best effort); the outbox job queued by the registry trigger guarantees it.
const hidOf = (u: CurrentUser) => (u as { membership?: { householdId?: string } | null }).membership?.householdId ?? null;
const after = async <T>(hid: string | null, v: T) => { if (databaseTenancy()) await reconcileSoon(hid); return v; };

export async function pairDevice(user: CurrentUser, householdId: string, code: string) {
  const id = await asUser(user.id, async (tx) => (await tx`select public.pair_device(${householdId}, ${sha256(normalisePairingCode(code))}) as id`)[0]!.id);
  if (!id) throw new AppError("PAIRING_CODE_INVALID", 400);
  return after(householdId, id as string);
}

/** A household administrator registers a NEW physical sensor unit for their own household. The unit is
 *  created unpaired (exactly as the system console does) and then paired through the ordinary
 *  public.pair_device path as the administrator, so the household-admin check, the one-active-physical-
 *  device limit, the device.pair audit and the database-mode attach (registry triggers on the pairing
 *  UPDATE) all apply unchanged. The household comes only from the caller's server-side membership.
 *  The device secret is returned once; only its SHA-256 digest is stored. */
export async function registerHouseholdDevice(user: CurrentUser & { membership: { householdId: string; role: string } }, name: string) {
  const hid = user.membership.householdId;
  await rateLimit(`devreg:u:${user.id}`, 5, 3600);
  await rateLimit(`devreg:h:${hid}`, 5, 3600);
  const [has] = await asService((tx) => tx`select 1 from public.devices where household_id = ${hid} and kind = 'physical' and state = 'active' limit 1`);
  if (has) throw new AppError("HOUSEHOLD_HAS_DEVICE", 409);

  const secret = randomToken(32);
  const serial = "JK-" + randomToken(8).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 8).padEnd(6, "X");
  const code = pairingCode();
  const deviceId = await asService(async (tx) => {
    const [d] = await tx`insert into public.devices (serial, kind, name) values (${serial}, 'physical', ${name}) returning id`;
    await tx`insert into public.device_credentials (device_id, secret_hash) values (${d!.id}, ${sha256(secret)})`;
    await tx`insert into public.device_status (device_id) values (${d!.id})`;
    await tx`insert into public.device_pairing_tokens (device_id, code_hash, expires_at) values (${d!.id}, ${sha256(code)}, now() + interval '10 minutes')`;
    await tx`insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, details)
      values (${user.id}, 'user', ${hid}, 'device.register', 'device', ${d!.id}, ${tx.json({ by: "household_admin" })})`;
    return d!.id as string;
  });
  try {
    await pairDevice(user, hid, code);
  } catch (e) {
    // e.g. a concurrent registration won the one-physical-device limit: retire the orphan unit
    await asService(async (tx) => {
      await tx`update public.devices set state = 'revoked' where id = ${deviceId} and household_id is null`;
      await tx`update public.device_credentials set revoked_at = now() where device_id = ${deviceId} and revoked_at is null`;
      await tx`update public.device_pairing_tokens set consumed_at = now() where device_id = ${deviceId} and consumed_at is null`;
    }).catch(() => {});
    throw e;
  }
  return { deviceId, serial, secret };
}

export const createVirtualDevice = async (user: CurrentUser, householdId: string) =>
  after(householdId, await asUser(user.id, async (tx) => (await tx`select public.create_virtual_device(${householdId}) as id`)[0]!.id as string));
export const renameDevice = async (user: CurrentUser, id: string, name: string) =>
  after(hidOf(user), await asUser(user.id, (tx) => tx`select public.rename_device(${id}, ${name})`));
export const unpairDevice = async (user: CurrentUser, id: string) =>
  after(hidOf(user), await asUser(user.id, (tx) => tx`select public.unpair_device(${id})`));
export const acknowledgeAlert = (user: CurrentUser & { membership: { householdId: string } }, id: string) =>
  householdTx(user, (tx) => tx`select public.acknowledge_alert(${id})`);   // Phase 4.5: alerts live in the household database

/** Records a rejected sensitive action. Runs in its own transaction because the rejected
 *  database call rolled back, taking any in-function audit row with it. */
export async function auditRejected(actorId: string | null, action: string, targetType: string, targetId: string, code: string, householdId: string | null = null) {
  const { asService } = await import("../db");
  await asService((tx) => tx`insert into public.audit_logs (actor_id, actor_type, household_id, action, target_type, target_id, outcome, details)
    values (${actorId}, ${actorId ? "user" : "system"}, ${householdId}, ${action}, ${targetType}, ${targetId.slice(0, 64)}, 'rejected', ${tx.json({ code })})`).catch(() => {});
}

/** Runs a household-management action for the caller's own household. Non-administrators and
 *  database refusals (e.g. another household's id) are recorded as rejected attempts in the
 *  caller's household audit log, then the error is returned unchanged. */
export async function managementAction<T>(user: CurrentUser, action: string, targetType: string, targetId: string,
  fn: (u: CurrentUser & { membership: { householdId: string; role: "admin" | "member" } }) => Promise<T>): Promise<T> {
  if (!user.membership) throw new AppError("NOT_IN_HOUSEHOLD", 404);
  const hid = user.membership.householdId;
  if (user.membership.role !== "admin") {
    await auditRejected(user.id, action, targetType, targetId, "FORBIDDEN", hid);
    throw new AppError("FORBIDDEN", 403);
  }
  try {
    return await fn(user as never);
  } catch (e) {
    const { fromDbError } = await import("../errors");
    const err = fromDbError(e);
    if (err && (err.code === "FORBIDDEN" || err.code === "MEMBER_NOT_FOUND")) await auditRejected(user.id, action, targetType, targetId, err.code, hid);
    throw e;
  }
}
