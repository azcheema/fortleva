/**
 * Is this the machine itself? Imports nothing and reads no setting, so the
 * operator's scripts can ask it too (`src/jobs/account-recovery-policy.ts`).
 */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const isLoopback = (hostname: string): boolean => LOOPBACK_HOSTS.has(hostname);
