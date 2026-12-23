/* Durable PostgreSQL-backed jobs for tenancy work (Phase 4.5): no Redis, no external queue.
 *
 * Claiming: candidates are chosen fairly (at most one job per household per claim, oldest first), then
 * locked with FOR UPDATE SKIP LOCKED and leased to one worker. A job whose worker crashed becomes
 * claimable again when its lease expires; attempts are counted on claim, so a job that crashes its worker
 * every time still reaches max_attempts and stops (no retry storm). Failures back off exponentially with
 * jitter (2^attempts x base, at most 1 hour). Completion and failure only apply while the caller still
 * owns the lease. Error codes are short and safe (never a message with internal detail). */
import type postgres from "postgres";

export type JobKind = "provision" | "device_attach" | "device_release" | "migrate" | "rollup" | "sync" | "archive";
export type Job = { id: string; household_id: string | null; kind: JobKind; idempotency_key: string; attempts: number; max_attempts: number; payload: Record<string, unknown> };

/** `role` is the control-plane group the worker assumes: jk_provisioning (provision, migrate) or
 *  jk_maintenance (everything else; its policy forbids provisioning jobs). */
export async function claimJobs(sql: postgres.Sql, role: "jk_provisioning" | "jk_maintenance", kinds: JobKind[], owner: string, limit = 5, leaseSeconds = 300): Promise<Job[]> {
  return sql.begin(async (tx) => {
    await tx.unsafe(`set local role ${role === "jk_provisioning" ? "jk_provisioning" : "jk_maintenance"}`);
    return tx<Job[]>`
      with cand as (
        select id from (
          select id, row_number() over (partition by household_id order by run_after, id) rn, run_after
            from public.tenant_jobs
           where kind = any(${kinds}::text[]) and attempts < max_attempts
             and ((status in ('pending', 'retry_scheduled') and run_after <= now())
                  or (status = 'running' and lease_expires_at < now()))
        ) x where rn = 1 order by run_after, id limit ${limit * 4}
      ), locked as (
        select j.id from public.tenant_jobs j join cand c on c.id = j.id
         where (j.status in ('pending', 'retry_scheduled') and j.run_after <= now()) or (j.status = 'running' and j.lease_expires_at < now())
         order by j.run_after, j.id limit ${limit}
         for update of j skip locked
      )
      update public.tenant_jobs j set status = 'running', attempts = j.attempts + 1, lease_owner = ${owner},
             lease_expires_at = now() + make_interval(secs => ${leaseSeconds}), updated_at = now()
        from locked where j.id = locked.id
      returning j.id::text, j.household_id::text, j.kind, j.idempotency_key, j.attempts, j.max_attempts, j.payload`;
  }) as Promise<Job[]>;
}

export async function completeJob(sql: postgres.Sql, role: string, id: string, owner: string) {
  await sql.begin(async (tx) => {
    await tx.unsafe(`set local role ${role === "jk_provisioning" ? "jk_provisioning" : "jk_maintenance"}`);
    await tx`update public.tenant_jobs set status = 'succeeded', finished_at = now(), updated_at = now(), lease_owner = null, lease_expires_at = null,
      last_error_code = null where id = ${id} and lease_owner = ${owner} and status = 'running'`;
  });
}

export const backoffSeconds = (attempts: number, base = 15) => Math.min(3600, base * 2 ** Math.max(0, attempts - 1)) * (0.8 + Math.random() * 0.4);

export async function failJob(sql: postgres.Sql, role: string, id: string, owner: string, code: string) {
  await sql.begin(async (tx) => {
    await tx.unsafe(`set local role ${role === "jk_provisioning" ? "jk_provisioning" : "jk_maintenance"}`);
    const [j] = await tx`select attempts, max_attempts from public.tenant_jobs where id = ${id} and lease_owner = ${owner} and status = 'running' for update`;
    if (!j) return;
    const final = (j.attempts as number) >= (j.max_attempts as number);
    await tx`update public.tenant_jobs set status = ${final ? "failed" : "retry_scheduled"},
      run_after = now() + make_interval(secs => ${backoffSeconds(j.attempts as number)}), last_error_code = ${code.slice(0, 80)}, last_error_at = now(),
      lease_owner = null, lease_expires_at = null, updated_at = now(), finished_at = case when ${final} then now() else null end
      where id = ${id}`;
  });
}

/** Operator retry of a failed job (CLI): resets attempts and schedules it now. Audited by the caller. */
export async function retryJob(sql: postgres.Sql, role: string, id: string) {
  return sql.begin(async (tx) => {
    await tx.unsafe(`set local role ${role === "jk_provisioning" ? "jk_provisioning" : "jk_maintenance"}`);
    const r = await tx`update public.tenant_jobs set status = 'pending', attempts = 0, run_after = now(), updated_at = now(), finished_at = null
      where id = ${id} and status in ('failed', 'retry_scheduled') returning id`;
    return r.length === 1;
  });
}

export async function enqueueJob(sql: postgres.Sql | postgres.TransactionSql, j: { householdId: string | null; kind: JobKind; key: string; payload?: Record<string, unknown> }) {
  const [r] = await sql`insert into public.tenant_jobs (household_id, kind, idempotency_key, payload)
    values (${j.householdId}, ${j.kind}, ${j.key}, ${sql.json((j.payload ?? {}) as never)})
    on conflict (idempotency_key) do nothing returning id::text`;
  return (r?.id as string | undefined) ?? null;
}
