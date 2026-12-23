import { getFormatter, getTranslations } from "next-intl/server";
import { requireSystemPageUser } from "@/lib/server/auth";
import { rollupStatus, systemHealth, tenancyInfrastructure } from "@/lib/server/platform";
import { tutorialState } from "@/lib/server/queries";
import { KV, PageHead, Section, Stat, Unavailable } from "@/components/system/Platform";
import { RetentionButton } from "@/components/system/RetentionButton";
import { CopyCommand } from "@/components/system/CopyCommand";
import { Badge } from "@/components/ui/Badge";

export const dynamic = "force-dynamic";

export default async function HealthPage() {
  const user = await requireSystemPageUser();
  const [t, f, done, h, r, tn] = await Promise.all([getTranslations("plat"), getFormatter(), tutorialState(user.id),
    systemHealth(user).catch(() => null), rollupStatus(user).catch(() => null), tenancyInfrastructure(user).catch(() => null)]);
  const when = (iso: string | null | undefined) => (iso ? f.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : t("never"));
  const mb = (b: unknown) => `${f.number(Number(b) / 1_048_576, { maximumFractionDigits: 1 })} MB`;
  const info = h?.database.info as null | { databaseBytes?: number; migrations?: number; latestMigration?: string; serverVersion?: string; tables?: Record<string, { bytes: number; estimatedRows: number }> };
  const id = h?.database.identity;
  const privileged = !!id && (id.superuser || id.bypassRls);
  return (
    <div className="space-y-5">
      <PageHead title={t("nav.health")} intro={h ? t("measuredAt", { time: when(h.measuredAt) }) : undefined} tourKey="plat_health" tourDone={done.includes("plat_health")} />
      {!h ? <Unavailable /> : (
        <div className="grid gap-4 xl:grid-cols-2">
          <Section id="database" title={t("hl.db")} tour="plat_health-0">
            <KV items={[
              [t("hl.reachable"), h.database.reachable ? t("hl.ok") : t("hl.down")],
              [t("hl.latency"), h.database.latencyMs === null ? t("unavailable") : `${f.number(h.database.latencyMs)} ms`],
              [t("hl.size"), info?.databaseBytes ? mb(info.databaseBytes) : t("unavailable")],
              [t("hl.migrations"), info?.migrations === undefined || info?.migrations === null ? t("unavailable") : String(info.migrations)],
              [t("hl.latestMigration"), info?.latestMigration ?? t("unavailable")], [t("hl.server"), info?.serverVersion ?? t("unavailable")],
              [t("hl.identity"), id ? `${id.login}` : t("unavailable")],
            ]} />
            {id && <p className="mt-2"><Badge tone={privileged ? "warn" : "ok"} dot>{privileged ? t("hl.privileged") : t("hl.restricted")}</Badge></p>}
          </Section>
          <Section id="app" title={t("hl.app")}>
            <KV items={[
              [t("hl.version"), h.app.version ?? t("unknown")], [t("hl.build"), h.app.buildId ?? t("unknown")],
              [t("hl.uptime"), `${f.number(Math.floor(h.app.processUptimeS / 3600))} h ${Math.floor((h.app.processUptimeS % 3600) / 60)} min`],
              [t("hl.authMode"), h.app.authMode], [t("hl.push"), h.app.pushConfigured ? t("hl.configured") : t("hl.notConfigured")],
              [t("hl.cron"), h.app.cronConfigured ? t("hl.configured") : t("hl.notConfigured")],
              [t("hl.rollupsMode"), h.app.rollupsEnabled ? t("hl.rollupsOn") : t("hl.rollupsOff")],
            ]} />
            <p className="muted mt-2 text-sm">{t("hl.uptimeNote")}</p>
          </Section>
        </div>
      )}
      <Section id="rollups" title={t("hl.rollups")} tour="plat_health-1">
        {!r ? <Unavailable /> : (
          <div className="space-y-3">
            <KV items={[
              [t("hl.readyDirty"), f.number(r.readyDirty)], [t("hl.dirtyTotal"), f.number(r.dirtyTotal)], [t("hl.oldest"), when(r.oldestReadyAt)],
              [t("hl.lastSuccess"), when(r.lastSuccessAt)],
              [t("hl.backfill"), r.backfillComplete ? t("hl.backfillDone") : t("hl.backfillPending", { when: when(r.backfillEnqueuedFrom) })],
              [t("hl.purgedBefore"), r.rawPurgedBefore ? when(r.rawPurgedBefore) : t("none")],
            ]} />
            <h3 className="font-semibold">{t("hl.runs")}</h3>
            {r.recentRuns.length === 0 ? <p className="muted text-sm">{t("never")}</p> : (
              <ul className="divide-y divide-line text-sm">
                {r.recentRuns.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center gap-2 py-1.5">
                    <span className="font-medium">{t(`task.${x.task}`)}</span>
                    <Badge tone={x.status === "failed" ? "danger" : x.status === "ok" ? "ok" : "muted"}>{t(`runStatus.${x.status}`)}</Badge>
                    <span className="muted">{when(x.startedAt)} · {t("hl.runCol.items")}: {f.number(x.items)}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-sm">{t("hl.howTo")}</p>
            {tn?.mode === "database" ? (
              <CopyCommand label={t("hl.howTo")} code={`npm run tenancy -- status
npm run tenancy -- rollup                   # every household database, then platform sync
npm run tenancy -- worker --once            # jobs + rollups + sync, one pass`} />
            ) : (
              <CopyCommand label={t("hl.howTo")} code={`npm run analytics:rollup -- --status
npm run analytics:rollup                    # process completed hours
npm run analytics:rollup -- --backfill      # one-time, resumable
npm run analytics:rollup -- --watch         # keep running locally`} />
            )}
          </div>
        )}
      </Section>
      <Section id="retention" title={`${t("hl.storage")} · ${t("hl.retention")}`} tour="plat_health-2">
        {info?.tables ? (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("hl.storage")}>
            <table className="w-full min-w-[420px] text-sm">
              <caption className="sr-only">{t("hl.storage")}</caption>
              <thead><tr className="text-left"><th scope="col" className="py-1">{t("hl.table")}</th><th scope="col">{t("hl.bytes")}</th><th scope="col">{t("hl.rows")}</th></tr></thead>
              <tbody>{Object.entries(info.tables).sort(([, a], [, b]) => b.bytes - a.bytes).map(([k, v]) => (
                <tr key={k} className="border-t border-line"><td className="py-1.5 font-mono">{k}</td><td className="tabular-nums">{mb(v.bytes)}</td><td className="tabular-nums">≈ {f.number(v.estimatedRows)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        ) : <Unavailable compact />}
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
          <li>{t("hl.rawDays", { days: h?.app.rawRetentionDays ?? 30 })}</li><li>{t("hl.rollupDays")}</li><li>{t("hl.auditDays")}</li><li>{t("hl.sessionsKept")}</li>
        </ul>
        <div className="mt-3 flex flex-wrap items-center gap-3"><RetentionButton /><p className="muted text-sm">{t("hl.retentionNote")}</p></div>
      </Section>
      <Section id="tenancy" title={t("tn.title")} explain={t("tn.explain")} tour="plat_health-3">
        {!tn ? <Unavailable compact /> : (
          <div className="space-y-4">
            <KV items={[
              [t("tn.mode"), tn.mode === "database" ? t("tn.modeDatabase") : t("tn.modeShared")],
              ...(tn.mode === "database" ? [
                [t("tn.lastSync"), when(tn.sync.lastSyncedAt as string | null)] as [string, string],
                [t("tn.oldestSync"), when(tn.sync.oldestSyncedAt as string | null)] as [string, string],
                [t("tn.oldestJob"), tn.oldestPendingJob ? when(tn.oldestPendingJob) : t("tn.noJobs")] as [string, string],
              ] : []),
            ]} />
            {tn.mode !== tn.configuredMode && (
              <p role="alert" className="rounded-card border border-danger/50 p-3 text-sm">{t("tn.modeMismatch", { configured: tn.configuredMode, recorded: tn.mode })}</p>
            )}
            {tn.mode === "shared" ? <p className="muted text-sm">{t("tn.sharedNote")}</p> : (
              <>
                <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
                  <Stat label={t("tn.status.ready")} value={f.number(tn.registry.ready ?? 0)} tone="ok" />
                  <Stat label={t("tn.fresh")} value={f.number(Number(tn.sync.fresh ?? 0))} />
                  <Stat label={t("tn.stale")} value={f.number(Number(tn.sync.stale ?? 0))} tone={Number(tn.sync.stale) > 0 ? "warn" : undefined} />
                  <Stat label={t("tn.missing")} value={f.number(Number(tn.sync.missing ?? 0))} tone={Number(tn.sync.missing) > 0 ? "warn" : undefined} />
                  <Stat label={t("tn.status.failed")} value={f.number((tn.registry.failed ?? 0) + (tn.registry.retry_scheduled ?? 0))} tone={(tn.registry.failed ?? 0) > 0 ? "danger" : undefined} />
                  <Stat label={t("tn.status.upgrade_required")} value={f.number(tn.registry.upgrade_required ?? 0)} tone={(tn.registry.upgrade_required ?? 0) > 0 ? "warn" : undefined} />
                  <Stat label={`${t("tn.storage")} · ${t("tn.total")}`} value={mb(tn.storage.totalBytes)} hint={`${t("tn.count")}: ${f.number(Number(tn.storage.householdDatabases ?? 0))}`} />
                  <Stat label={`${t("tn.storage")} · ${t("tn.largest")}`} value={tn.storage.largestBytes ? mb(tn.storage.largestBytes) : t("none")} />
                </div>
                <div className="grid gap-4 xl:grid-cols-2">
                  <div>
                    <h3 className="font-semibold">{t("tn.registry")}</h3>
                    <ul className="mt-1 flex flex-wrap gap-2 text-sm">
                      {Object.entries(tn.registry).map(([k, v]) => <li key={k}><Badge tone={k === "failed" ? "danger" : k === "ready" ? "ok" : "muted"}>{t(`tn.status.${k}` as never)}: {f.number(v)}</Badge></li>)}
                    </ul>
                    <h3 className="mt-3 font-semibold">{t("tn.jobs")}</h3>
                    {Object.keys(tn.jobs).length === 0 ? <p className="muted text-sm">{t("tn.noJobs")}</p> : (
                      <ul className="mt-1 space-y-0.5 text-sm">{Object.entries(tn.jobs).map(([k, v]) => <li key={k} className="font-mono">{k} · {f.number(v)}</li>)}</ul>
                    )}
                    <p className="mt-3 text-sm"><span className="font-semibold">{t("tn.keys")}:</span> {Object.entries(tn.credentialKeys).map(([k, v]) => `${k} (${f.number(v)})`).join(", ") || t("none")}</p>
                  </div>
                  {tn.pools && (
                    <div>
                      <h3 className="font-semibold">{t("tn.pools")}</h3>
                      <KV items={[
                        [t("tn.cached"), f.number(tn.pools.cachedPools)], [t("tn.inFlight"), f.number(tn.pools.inFlight)],
                        [t("tn.saturation"), f.number(tn.pools.saturationEvents)], [t("tn.failures"), f.number(tn.pools.connectionFailures)],
                        [t("tn.backoff"), f.number(tn.pools.backoffTenants)],
                      ]} />
                      <p className="muted mt-2 text-xs">{t("tn.limits", tn.pools.limits)}</p>
                    </div>
                  )}
                </div>
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("tn.table")}>
                  <table className="w-full min-w-[520px] text-sm">
                    <caption className="sr-only">{t("tn.table")}</caption>
                    <thead><tr className="text-left">
                      <th scope="col" className="py-1">{t("tn.col.ref")}</th><th scope="col">{t("tn.col.status")}</th><th scope="col">{t("tn.col.schema")}</th>
                      <th scope="col">{t("tn.col.sync")}</th><th scope="col">{t("tn.col.size")}</th><th scope="col">{t("tn.col.failures")}</th>
                    </tr></thead>
                    <tbody>{tn.households.slice(0, 50).map((x) => (
                      <tr key={x.ref} className="border-t border-line">
                        <td className="py-1.5 font-mono">{x.ref}</td>
                        <td><Badge tone={x.status === "ready" ? "ok" : x.status === "failed" ? "danger" : "muted"}>{t(`tn.status.${x.status}` as never)}</Badge></td>
                        <td className="tabular-nums">{x.schemaVersion ?? "—"}</td>
                        <td>{x.syncState === "not_applicable" ? "—" : <><Badge tone={x.syncState === "fresh" ? "ok" : "warn"}>{t(`tn.${x.syncState}` as never)}</Badge> <span className="muted">{x.syncedAt ? when(x.syncedAt) : ""}</span></>}</td>
                        <td className="tabular-nums">{x.databaseBytes === null ? "—" : mb(x.databaseBytes)}</td>
                        <td className="tabular-nums">{f.number(x.failures)}{x.errorCode ? <span className="muted"> · {x.errorCode}</span> : null}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </>
            )}
            <p className="text-sm">{t("tn.howTo")}</p>
            <CopyCommand label={t("tn.howTo")} code={`npm run tenancy -- status
npm run tenancy -- provision --pending      # create waiting household databases
npm run tenancy -- migrate --all            # apply household-schema migrations
npm run tenancy -- backup <household-id>    # pg_dump of one household database`} />
          </div>
        )}
      </Section>
    </div>
  );
}
