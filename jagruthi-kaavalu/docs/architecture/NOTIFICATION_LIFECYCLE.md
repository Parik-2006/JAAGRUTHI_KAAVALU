# Notification lifecycle (Phase 5)

| | |
|---|---|
| Code | `src/lib/server/services/notifications.ts`, `src/lib/domain/push.ts` (pure policy), `public/sw.js` (push and notificationclick handlers), `src/lib/client/push.ts`, `src/components/profile/NotificationSettings.tsx`, `scripts/push-retry.ts` |
| Tests | `tests/integration/phase5-safety.test.ts`, which uses a mocked sender (`setPushSenderForTests`). No automated test contacts a real push service. `tests/unit/phase5-domain.test.ts` covers the allow-list, error classification and back-off. `tests/e2e/phase5.spec.ts` covers preferences and the readiness facts. |

Web Push is **best-effort**:
- Phones can delay or hide notifications in silent mode, Do Not Disturb, Focus or battery saver.
- Nothing in this project overrides those settings.
- "Sent" means **accepted by the push service**. It never means displayed or seen.
- Alerts always appear inside the app, whatever happens to push.

## 1. Processing an alert

```mermaid
flowchart TD
  A[alert opened: alert_events insert] --> F[notifyAlert: current members from the control plane]
  F --> IA[in_app row: 'sent' for every member]
  F --> SIM{practice / simulation?}
  SIM -->|yes| SK1[push 'skipped — practice: not pushed']
  SIM -->|no| PREF{notify_push on? category allowed?<br/>VAPID configured?}
  PREF -->|no| SK2[push 'skipped' + reason]
  PREF -->|yes| SUBS[person's live subscriptions<br/>filtered by the endpoint allow-list]
  SUBS -->|none| SK3[skipped: no subscription / no allowed subscription]
  SUBS --> SEND[web-push: TTL 10 min, urgency high for POSSIBLE_LEAK]
  SEND -->|any accepted| OK[sent = accepted by push service]
  SEND -->|404/410| EXP[subscription revoked; failed if none left]
  SEND -->|429 / 5xx / network| Q[queued: attempts+1, next_attempt_at]
  SEND -->|other 4xx| FL[failed]
```

- There is one push row per (alert, person), enforced by a unique key. A repeated call cannot send twice.
- **Categories.** `POSSIBLE_LEAK` is critical and `SENSOR_FAULT` is a warning: both are always attempted
  while the person's push switch is on. The person can turn off `DEVICE_OFFLINE`/`POWER_FAILURE` notices
  (connectivity) and informational notices.
- **Lock-screen privacy.** The payload carries generic alert wording in the person's language and a link to
  `/app/alerts/<id>`. It carries no household name, readings or device identifiers.

## 2. Bounded retry

```mermaid
stateDiagram-v2
  [*] --> queued: transient failure (attempt 1)
  queued --> sent: retry accepted
  queued --> queued: transient again (attempt 2, +2 min)
  queued --> failed: attempt 3 fails (PUSH_MAX_ATTEMPTS = 3)
  queued --> skipped: incident resolved / person no longer a member /<br/>preferences now forbid it
  sent --> [*]
  failed --> [*]
  skipped --> [*]
```

- **Back-off.** The first retry is 30 s after the first attempt; the next is 2 minutes later.
- **Re-checks before every retry.** The incident must still be active. The recipient must still be a
  member. Their preferences must still allow the push.
- **Where retries run.** `npm run notifications:retry` does one pass; `-- --watch` repeats every 30 s.
  `GET /api/cron/offline-check` (with `CRON_SECRET`) also processes due retries. There is no queue
  service and no paid dependency.
- **Without VAPID keys** nothing is sent. Rows are marked "push not configured", and in-app alerts are
  unaffected.

## 3. Subscription lifecycle

```mermaid
stateDiagram-v2
  [*] --> none
  none --> asked: person presses "Allow alerts on this browser"<br/>(permission is never requested automatically)
  asked --> denied: browser permission denied → help text, no retry loop
  asked --> registered: POST /api/me/push (endpoint must pass the allow-list)
  registered --> registered: PUT /api/me/push — server reports this browser's registration,<br/>account count, last accepted time
  registered --> revoked: 404/410 from push service, or 5 consecutive failures
  registered --> removed: "Turn off alerts on this browser", leaving the household,<br/>or signing out on this browser
  revoked --> registered: re-register
  removed --> [*]
```

**SSRF allow-list.** The server POSTs to the endpoint, so arbitrary endpoints are refused. The rules:
- HTTPS only, no port, no credentials in the URL.
- Hosts are limited to the browsers' push services: `fcm.googleapis.com`, `android.googleapis.com`,
  `*.push.services.mozilla.com`, `*.notify.windows.com`, `*.push.apple.com` and `web.push.apple.com`.
- `PUSH_ENDPOINT_EXTRA_HOSTS` adds exact host names for a private push service.

**Profile shows each fact separately:**
- browser support;
- permission (default / granted / denied);
- server configuration;
- this browser's registration;
- browsers on the account;
- the last time the push service accepted a notification.

**Test notification.** `POST /api/me/push/test` sends only to the signed-in person's own subscriptions and
reports how many the push service accepted.

## 4. In-app notification centre

`/app/alerts`:
- Unresolved incidents come first, then earlier ones.
- Filters: all, urgent, warnings, device, resolved, practice.
- "Not yet seen by you" appears on unresolved incidents the person has not acknowledged.
- "Load more" pages through 40 incidents at a time (10–200 per request).
- Each incident links to its detail page and recorded timeline.
