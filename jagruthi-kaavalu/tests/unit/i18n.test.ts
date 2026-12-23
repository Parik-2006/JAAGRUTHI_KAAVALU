import { describe, expect, it } from "vitest";
import en from "@/messages/en.json";
import kn from "@/messages/kn.json";
import hi from "@/messages/hi.json";

function shape(o: unknown, p = ""): string[] {
  if (Array.isArray(o)) return [`${p}[${o.length}]`, ...o.flatMap((v, i) => shape(v, `${p}[${i}]`))];
  if (o && typeof o === "object") return Object.entries(o).flatMap(([k, v]) => shape(v, p ? `${p}.${k}` : k));
  return [p];
}
const placeholders = (s: string) => (s.match(/\{[a-z]+\}/gi) ?? []).sort().join(",");
function leaves(o: unknown, p = ""): [string, string][] {
  if (Array.isArray(o)) return o.flatMap((v, i) => leaves(v, `${p}[${i}]`));
  if (o && typeof o === "object") return Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k));
  return [[p, String(o)]];
}

describe("translations", () => {
  for (const [name, dict] of [["kn", kn], ["hi", hi]] as const) {
    it(`${name} has exactly the English keys`, () => {
      const a = new Set(shape(en)), b = new Set(shape(dict));
      expect([...a].filter((k) => !b.has(k))).toEqual([]);
      expect([...b].filter((k) => !a.has(k))).toEqual([]);
    });
    it(`${name} keeps the same placeholders`, () => {
      const ref = new Map(leaves(en));
      const bad = leaves(dict).filter(([k, v]) => placeholders(v) !== placeholders(ref.get(k) ?? ""));
      expect(bad).toEqual([]);
    });
    it(`${name} has no empty strings`, () => expect(leaves(dict).filter(([, v]) => !v.trim())).toEqual([]));
  }
  it("emergency helpline is 1906 in every language", () => {
    for (const d of [en, kn, hi]) expect(d.emergency.s6).toContain("1906");
  });
});
