export type ReplayRow = { mq6: number | null; mq2: number | null; temperature: number | null; humidity: number | null; ir: boolean };

/** Parses a serial log exported as CSV (mq6,mq2,temperature,humidity,ir). Header optional. */
export function parseReplayCsv(text: string): ReplayRow[] {
  const num = (s: string | undefined) => { const v = Number(s); return s === undefined || s.trim() === "" || Number.isNaN(v) ? null : v; };
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^[a-z#]/i.test(l)).map((l) => l.split(/[,;\t]/)).map((c) => ({
    mq6: num(c[0]) === null ? null : Math.max(0, Math.min(4095, Math.round(num(c[0])!))), mq2: num(c[1]) === null ? null : Math.max(0, Math.min(4095, Math.round(num(c[1])!))),
    temperature: num(c[2]), humidity: num(c[3]), ir: ["1", "true", "yes"].includes((c[4] ?? "").trim().toLowerCase()),
  })).slice(0, 5000);
}

