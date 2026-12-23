import { loadTestEnv } from "../../scripts/env";
import { disableLogins } from "../../scripts/db-roles";

/** Disables the per-run restricted e2e login (cluster-wide role) after the suite. */
export default async function teardown() {
  loadTestEnv();
  const url = process.env.E2E_DATABASE_URL;
  if (url) await disableLogins(url, ["jk_app_e2e"]);
}
