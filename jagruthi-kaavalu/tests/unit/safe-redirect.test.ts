import { describe, expect, it } from "vitest";
import { safeNext } from "@/lib/safe-redirect";

describe("safeNext", () => {
  it("keeps same-origin paths with query and hash", () => {
    expect(safeNext("/app/help")).toBe("/app/help");
    expect(safeNext("/invite/abc_DEF-123?x=1#y")).toBe("/invite/abc_DEF-123?x=1#y");
  });
  it.each([
    ["//evil.example"], ["/\\evil.example"], ["/%5Cevil.example"], ["/%2F%2Fevil.example"], ["https://evil.example"],
    ["\\\\evil.example"], ["/\t/evil.example"], ["/\n/evil.example"], ["javascript:alert(1)"], ["evil.example"], [""], ["/%E0%A4%A"],
  ])("rejects %j", (next) => expect(safeNext(next)).toBe("/app"));
  it("uses the fallback for missing or oversized values", () => {
    expect(safeNext(undefined, "/x")).toBe("/x");
    expect(safeNext("/" + "a".repeat(600))).toBe("/app");
  });
});
