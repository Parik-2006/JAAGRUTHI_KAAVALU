import "server-only";
/* Phase 4.5 (database mode): read models that combine a household database with control-plane facts.
 * Household data (readings, alerts, commands, device/alert/command audit) comes from the household's own
 * database via householdTx (membership re-checked); people (names, roles, membership audit, push
 * readiness) stay in the control plane and are read with the member's own RLS identity (asUser). Nothing
 * here joins across databases in SQL: the two results are merged in the server. */
import { asUser } from "../db";
import type { CurrentUser, Membership } from "../auth";
import { householdTx } from "./household";
import * as repo from "../analytics/repository";

type Member = CurrentUser & { membership: Membership };

/** Display names of the given users, as visible to this member under control-plane RLS. */
export async function memberNames(user: Member, ids: string[]): Promise<Map<string, string | null>> {
  if (!ids.length) return new Map();
  const rows = await asUser(user.id, (tx) => tx`select id::text, nullif(display_name, '') as name from public.profiles where id = any(${ids}::uuid[])`);
  return new Map(rows.map((r) => [r.id as string, (r.name as string | null) ?? null]));
}

export async function householdContextSplit(user: Member) {
  const hid = user.membership.householdId;
  const [[h], [n]] = await Promise.all([
    asUser(user.id, (tx) => tx`select name, is_demonstration from public.households where id = ${hid}`),
    householdTx(user, (tx) => tx`select count(*)::int as n from public.alert_events a where a.household_id = ${hid} and a.status = 'active'
      and not a.is_simulation and not coalesce((a.details ->> 'software_simulation')::boolean, false)`),
  ]);
  return { name: h!.name as string, isDemonstration: h!.is_demonstration as boolean, activeNow: n!.n as number };
}

/** The household activity page from both databases. Cursor ids: positive = control-plane audit row,
 *  negative = household-database audit row; equal timestamps order control-plane rows first. */
export async function mergedActivity(user: Member, filter: repo.ActivityFilter, cursor: { at: string; id: number } | null, pageSize = 30) {
  const hid = user.membership.householdId;
  const cpAfter = !cursor ? null : cursor.id > 0 ? { at: cursor.at, id: cursor.id, inclusive: false } : { at: cursor.at, id: null, inclusive: false };
  const tnAfter = !cursor ? null : cursor.id > 0 ? { at: cursor.at, id: null, inclusive: true } : { at: cursor.at, id: -cursor.id, inclusive: false };
  const [cp, tn] = await Promise.all([
    asUser(user.id, (tx) => repo.activityRows(tx, hid, filter, cpAfter, pageSize + 1)),
    householdTx(user, (tx) => repo.activityRows(tx, hid, filter, tnAfter, pageSize + 1), { adminOnly: true }),
  ]);
  const all = [
    ...cp.map((x) => ({ x, key: Number(x.id), src: 0 })),
    ...tn.map((x) => ({ x, key: -Number(x.id), src: 1 })),
  ].sort((a, b) => {
    const d = new Date(b.x.created_at).getTime() - new Date(a.x.created_at).getTime();
    if (d) return d;
    if (a.src !== b.src) return a.src - b.src;
    return Math.abs(b.key) - Math.abs(a.key);
  });
  const page = all.slice(0, pageSize);
  const names = await memberNames(user, [...new Set(page.map((p) => p.x.actor_id as string | null).filter((x): x is string => !!x && /^[0-9a-f-]{36}$/.test(x)))]);
  const items = page.map(({ x, key }) => ({
    id: key, action: x.action as string, outcome: x.outcome as "ok" | "rejected", at: new Date(x.created_at).toISOString(),
    actor: x.actor_type === "device" ? null : (names.get(x.actor_id as string) ?? null), byDevice: x.actor_type === "device", bySystem: x.actor_type === "system",
  }));
  const last = items.at(-1);
  return { items, next: all.length > pageSize && last ? { at: last.at, id: last.id } : null };
}
