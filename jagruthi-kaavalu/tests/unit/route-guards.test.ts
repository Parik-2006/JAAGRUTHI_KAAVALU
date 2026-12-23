import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/* Fail-closed check: every API route handler must establish identity with one of the central
 * guards (src/lib/server/auth.ts, devices.ts) unless it is on this explicit public allowlist.
 * A new route without a guard fails this test until someone consciously allowlists it. */
const GUARDS = /\b(requireUser|requireMember|requireHouseholdAdmin|requireSystemAdmin|requireRecentAuth|authenticateDevice)\s*\(/;
const PUBLIC: Record<string, string> = {
  "auth/login": "sign-in; rate limited per email and per source",
  "auth/register": "sign-up; rate limited; same response for existing emails",
  "auth/forgot": "reset request; rate limited; same response for unknown emails",
  "auth/reset": "single-use reset token is the credential",
  "auth/verify": "single-use verification token is the credential",
  "auth/logout": "revokes whatever session the cookie names; harmless without one",
  "cron/offline-check": "CRON_SECRET bearer, compared in constant time",
};

function routes(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? routes(path.join(dir, e.name)) : e.name === "route.ts" ? [path.join(dir, e.name)] : []);
}

describe("API route guards", () => {
  const root = path.resolve("src/app/api");
  const all = routes(root);
  it("finds the route handlers", () => expect(all.length).toBeGreaterThan(40));
  for (const file of all) {
    const key = path.relative(root, path.dirname(file)).split(path.sep).join("/");
    it(`${key} is guarded or explicitly public`, () => {
      const src = fs.readFileSync(file, "utf8");
      if (PUBLIC[key]) expect(GUARDS.test(src) || key in PUBLIC).toBe(true);
      else expect(GUARDS.test(src), `${key} has no authentication guard`).toBe(true);
    });
  }
  it("the public allowlist only names routes that exist", () => {
    const keys = new Set(all.map((f) => path.relative(root, path.dirname(f)).split(path.sep).join("/")));
    for (const k of Object.keys(PUBLIC)) expect(keys.has(k), k).toBe(true);
  });
});

/* Pages under a guarded layout must guard themselves too: Next.js renders a layout and its page
 * concurrently, so the layout's redirect does not stop the page's own queries. (Found in Phase 3:
 * a member's request to a management page reached an administrator-only database function, which
 * refused it. No data was exposed, but the page must not run at all.) */
function pages(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? pages(path.join(dir, e.name)) : e.name === "page.tsx" ? [path.join(dir, e.name)] : []);
}
describe("page guards", () => {
  const manage = [...pages(path.resolve("src/app/app/manage")), ...pages(path.resolve("src/app/print"))];
  const system = [...pages(path.resolve("src/app/system")), ...pages(path.resolve("src/app/platform-report"))];
  it("finds the pages", () => { expect(manage.length).toBeGreaterThanOrEqual(7); expect(system.length).toBeGreaterThan(5); });
  for (const file of manage) it(`${path.relative("src/app", file)} requires a household administrator`, () =>
    expect(fs.readFileSync(file, "utf8")).toMatch(/\brequireHouseholdAdminPage\s*\(/));
  for (const file of system) it(`${path.relative("src/app", file)} requires a system administrator`, () =>
    expect(fs.readFileSync(file, "utf8")).toMatch(/\brequireSystemPageUser\s*\(/));
});
