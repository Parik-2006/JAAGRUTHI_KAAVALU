/** Presentation of the gas shut-off REQUEST lifecycle. Pure, unit-tested.
 *
 * Only states the backend records are shown (command_status enum, supabase/migrations/…0001):
 *   request_shutoff() creates REQUESTED -> AUTHORIZED -> QUEUED in one transaction (server accepted,
 *   waiting for the device); the device's poll marks DELIVERED; the device's acknowledgement records
 *   EXECUTED/ACKNOWLEDGED or FAILED; deadlines give EXPIRED (never delivered) or UNCONFIRMED (delivered,
 *   no reply). There is no valve position sensor: "device_reported" means the DEVICE SAID it carried out
 *   the request, never that the valve is confirmed closed.
 */
export type CommandStage =
  | "idle" | "submitting" | "accepted" | "waiting_device" | "delivered"
  | "device_reported" | "failed" | "expired" | "unconfirmed" | "not_sent_offline";

export function commandStage(status: string | null | undefined, local?: { submitting?: boolean; offlineFailure?: boolean }): CommandStage {
  if (local?.submitting) return "submitting";
  if (local?.offlineFailure) return "not_sent_offline";
  switch (status) {
    case "REQUESTED": case "AUTHORIZED": return "accepted";
    case "QUEUED": return "waiting_device";
    case "DELIVERED": return "delivered";
    case "EXECUTED": case "ACKNOWLEDGED": return "device_reported";
    case "FAILED": return "failed";
    case "EXPIRED": return "expired";
    case "UNCONFIRMED": return "unconfirmed";
    default: return "idle";
  }
}

/** Ordered steps shown as a progress list. A failed / expired / unconfirmed stage ends the list there. */
export const STAGE_STEPS: CommandStage[] = ["accepted", "waiting_device", "delivered", "device_reported"];

export function stageTone(s: CommandStage): "info" | "warn" | "danger" | "muted" {
  if (s === "failed" || s === "expired" || s === "unconfirmed" || s === "not_sent_offline") return "danger";
  if (s === "device_reported") return "warn";   // reported, not verified
  if (s === "idle") return "muted";
  return "info";
}

/** Whether a stage is final (no further device progress will be recorded for this request). */
export const isFinalStage = (s: CommandStage) => ["device_reported", "failed", "expired", "unconfirmed", "not_sent_offline"].includes(s);
