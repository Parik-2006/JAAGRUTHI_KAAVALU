# Physical household database tenancy: assessment and Phase 4.5 proposal

**Status: not implemented.** The original requirement ("every household should have a separate
database") is **outstanding**. Today all households share one PostgreSQL database, isolated by
household-scoped queries and row-level security (RLS), now with restricted runtime roles (Phase 4).
That is logical isolation, not physical separation. No proof of concept was built in Phase 4.

## Options

| | A. Shared DB + RLS + restricted roles (current) | B. Schema per household | C. Database per household + control plane |
|---|---|---|---|
| Security boundary | policies; a policy bug or privileged role crosses households | per-schema grants; same cluster and catalog | separate databases; credentials per tenant |
| Admin privileges | one owner | owner + per-schema roles | per-database owner; provisioning needs CREATEDB |
| Scalability | very good up to large row counts | catalog grows with tenants (tables × households) | connections and pools grow with tenants |
| Connections | one pool | one pool (search_path per request) | pool per active tenant; needs a router and limits |
| Migrations | once | once per schema (N runs) | once per database (N runs, partial failure handling) |
| Backup / restore of one home | logical extract | per schema dump | per database dump (simplest) |
| Local PostgreSQL | trivial | easy | feasible (tested locally for other databases) |
| Supabase | native | possible, PostgREST unfriendly | one project per household or external databases: impractical and costly |
| Hosting cost | lowest | low | highest (free tier: not viable beyond a handful) |
| Device → household routing | device row | device row + schema | control-plane registry → tenant database |
| Research consent | query time | query time per schema | per-tenant extraction into a research store |
| Platform analytics | SQL aggregates | union over schemas | push aggregates from tenants to the control plane |
| Failure isolation | none | low | high |
| Operational complexity | low | medium | high |

## Proposed Option C design (if the requirement is kept)

```mermaid
flowchart LR
  REQ[HTTP request] --> AUTH[session → user → membership<br/>control plane]
  AUTH --> ROUTER{tenant router<br/>household id from server-side membership}
  ROUTER --> POOL1[(pool: hh_0001 db)]
  ROUTER --> POOL2[(pool: hh_0002 db)]
  DEV[device bearer secret] --> REG[control plane: device registry] --> ROUTER
  POOL1 -. hourly aggregate push .-> CP[(control plane:<br/>identities, household registry,<br/>device registry, tenant routing,<br/>platform aggregates)]
  POOL2 -. hourly aggregate push .-> CP
```

* **Control plane:** identities, sessions, household registry, membership, tenant routing
  (`tenant_id → database name, secret reference`), device provisioning registry, platform aggregates.
* **Tenant database:** telemetry, hourly summaries, alerts, commands, household audit, consent copy.
* **Router:** resolves the tenant only from server-side membership or the device registry; never from a
  client-supplied database name; per-tenant credentials from a secret store; LRU of small pools with a
  global connection cap.
* **Platform analytics:** each tenant's maintenance run pushes counts and coverage aggregates (no sensor
  values) to the control plane; platform pages read only the control plane; staleness shown per tenant.
* **Provisioning:** a separate `jk_provisioner` identity with CREATEDB only, used by a CLI, never by the
  web app.

## Phase 4 compatibility work already done

* Repository functions take a transaction (`tx`) argument; the hybrid analytics and rollup functions
  are per household and per device, so a router can supply a tenant connection without changing callers.
* Platform pages depend on aggregate functions, not on reading household tables, which matches the
  control-plane model.

## Phase 4.5 plan (estimate: 2–3 weeks)

1. Decide A vs C with the project supervisor (cost and Supabase constraints).
2. Control-plane / tenant schema split and migration runner for N databases (with resume).
3. Tenant router + pool manager; throwaway-database isolation tests (cross-tenant connection must be
   impossible with tenant A's credentials).
4. Aggregate push and platform read model.
5. Data migration tool from the shared database, dry-run and verification per household.
6. Never run against `jk_dev` without an explicit backup and approval.
