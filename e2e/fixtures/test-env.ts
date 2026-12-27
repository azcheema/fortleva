import { config as loadEnv } from "dotenv";

import { refuseDatabaseForTests } from "../../src/jobs/operator-cli";

/**
 * `.env.local`, then `.env`, for a test suite: once it is known that the window names
 * no database the tests have no business in (`refuseDatabaseForTests`). What it starts
 * inherits these addresses, and is told that they have been asked about.
 */
export function loadTestEnv(): void {
  const refusal = refuseDatabaseForTests(process.env);
  if (refusal !== null) throw new Error(refusal);
  process.env["TESTS_MAY_WRITE_HERE"] = "1";
  loadEnv({ path: ".env.local" });
  loadEnv({ path: ".env" });
}
