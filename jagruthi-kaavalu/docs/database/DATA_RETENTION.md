# Data retention (Phase 2)

| Data | Retention | Mechanism |
|---|---|---|
| Households | Archived, never deleted, when the last administrator leaves | `leave_household()` sets `archived_at` |
| Alerts, commands, acknowledgements, readings of archived households | Kept with the household | — |
| Raw sensor readings | 30 days by default, except sessions marked `keep_high_resolution` | `purge_old_readings()` (system administrator or scheduler) |
| Rate-limit windows | 1 day | opportunistic cleanup in `rateLimit()`, plus `purge_old_readings()` |
| Audit log | Append-only. Deletable only by `purge_audit_logs(days >= 180)` (system administrator); the purge itself is audited | trigger `audit_logs_append_only` |
| Sessions (local mode) | Expired sessions more than 1 day old, and sessions revoked more than 30 days ago, are pruned at the user's next sign-in | `createSession()` |
| Local mailbox (development only) | Unbounded. It contains raw verification, reset and invitation links by design, so never enable `LOCAL_MAILBOX` on a shared or public server | `local_auth.mail_outbox` |
| Research consent and exports | Unchanged from Phase 1: exports only of consented, anonymised simulation data | `research_exports` |

Audit rows contain no passwords, password hashes, tokens, session identifiers, device secrets or authorization headers. Invitation events store only the email domain.

Account deletion is not implemented. A future implementation must decide whether to:

- anonymise `audit_logs.actor_id`;
- keep alert acknowledgements as safety history;
- revoke all sessions and push subscriptions;
- remove `local_auth.credentials`.


## Phase 4 update

Raw household readings are now deleted only after their hour is summarised (hourly summaries are kept
400 days). Policy, commands and guarantees: [`ANALYTICS_MAINTENANCE_GUIDE.md`](../setup/ANALYTICS_MAINTENANCE_GUIDE.md).
