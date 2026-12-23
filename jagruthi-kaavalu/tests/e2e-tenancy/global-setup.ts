/* Creates the throwaway tenancy harness (see tests/tenancy/global-setup.ts) and returns its teardown, which
 * drops only provable test household databases and disables the test logins. */
import setup from "../tenancy/global-setup";

export default async function globalSetup() {
  const teardown = await setup();
  if (!teardown) throw new Error("TEST_DATABASE_URL is not set: the database-mode browser suite needs the local test server");
  return teardown;
}
