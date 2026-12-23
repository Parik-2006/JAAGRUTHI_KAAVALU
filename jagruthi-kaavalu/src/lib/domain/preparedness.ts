/** Personal emergency-preparedness checklist (educational progress only: not a certification, inspection
 *  or readiness score). Completion is stored per person as tutorial_progress rows 'checklist.<key>'.
 *  Each item points to the content it is about. Items deliberately exclude equipment testing, leak
 *  testing or electrical work. */
export const CHECKLIST = [
  { key: "contacts", href: "/app/help#num-h" },
  { key: "leak_steps", href: "/app/help#leak-h" },
  { key: "leave_safely", href: "/app/help#leak-h" },
  { key: "limitations", href: "/app/help#limits-h" },
  { key: "family_app", href: "/app/profile" },
  { key: "notifications", href: "/app/profile#notif-h" },
  { key: "practice", href: "/app/practice" },
  { key: "shutoff_meaning", href: "/app/help#shutoff-meaning" },
] as const;
export type ChecklistKey = (typeof CHECKLIST)[number]["key"];
export const CHECKLIST_KEYS = CHECKLIST.map((c) => c.key) as ChecklistKey[];
export const checklistTourKey = (k: ChecklistKey) => `checklist.${k}`;

export function checklistProgress(completedTourKeys: string[]) {
  const done = CHECKLIST_KEYS.filter((k) => completedTourKeys.includes(checklistTourKey(k)));
  return { done: done.length, total: CHECKLIST_KEYS.length, completed: done };
}
