import en from "@/messages/en.json";
import kn from "@/messages/kn.json";
import hi from "@/messages/hi.json";

const DICTS = { en, kn, hi } as const;
type NotifyKey = keyof typeof en.notify;

/** Push text in the recipient's own language (not the sender's). */
export function notificationText(locale: "en" | "kn" | "hi", type: string, isSimulation: boolean) {
  const n = (DICTS[locale] ?? en).notify;
  const entry = (n[type as NotifyKey] ?? n.POSSIBLE_LEAK) as { title: string; body: string };
  return { title: (isSimulation ? n.simPrefix : "") + entry.title, body: entry.body };
}
