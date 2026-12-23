import { describe, expect, it } from "vitest";
import { householdLayoutProblem, tenantProblem } from "@/components/household/HouseholdDataState";

/* Phase 5.2 (found on the owner's actual application): a request already in flight when the last
 * administrator archived the household read the membership, then the tenant router re-checked it and
 * failed closed with FORBIDDEN. The household layout re-threw it and showed the generic error page. */
describe("household layout: errors while reading the household", () => {
  it("a membership that ended mid-request is 'revoked' (no access), not an error page", () => {
    expect(householdLayoutProblem({ code: "FORBIDDEN", status: 403 })).toBe("revoked");
    expect(householdLayoutProblem({ code: "NOT_IN_HOUSEHOLD", status: 404 })).toBe("revoked");
  });
  it("tenancy problems keep their Phase 5.1 states", () => {
    expect(householdLayoutProblem({ code: "TENANT_NOT_READY" })).toBe("preparing");
    expect(householdLayoutProblem({ code: "TENANT_UPGRADE_REQUIRED" })).toBe("upgrade");
    expect(householdLayoutProblem({ code: "TENANCY_MODE_MISMATCH" })).toBe("unavailable");
  });
  it("anything else still fails loudly, and other pages are unchanged", () => {
    expect(householdLayoutProblem(new Error("boom"))).toBeNull();
    expect(householdLayoutProblem({ code: "INTERNAL_ERROR" })).toBeNull();
    expect(tenantProblem({ code: "FORBIDDEN" })).toBeNull();   // admin-only refusals elsewhere are not "revoked"
  });
});
