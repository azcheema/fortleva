// Seeds the global Permission catalog (AUTHZ.md §3.2). Runs as the
// OWNER role (DIRECT_URL) — app_runtime deliberately has SELECT only
// on the catalog. Idempotent: codes are immutable upsert keys;
// description/module/requiresMfa follow the catalog.
import { config as loadEnv } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";

import { PERMISSIONS } from "../src/authz/catalog";
import { backfillTenantKeys } from "../src/crypto/tenant-key-backfill";
import { provenHost } from "../src/db/proven-host";
import { runTemplatePropagation } from "../src/members/templates";
import { PrismaClient } from "../src/generated/prisma/client";

// `quiet`: dotenv 17 otherwise prints a line of its own, tips included, on the evening somebody goes live.
loadEnv({ path: ".env.local", quiet: true });
loadEnv({ path: ".env", quiet: true });

async function main() {
  const url = process.env["DIRECT_URL"];
  if (!url) throw new Error("DIRECT_URL missing");

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: provenHost(url) }),
  });

  for (const perm of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: perm.code },
      create: {
        code: perm.code,
        description: perm.description,
        module: perm.module,
        requiresMfa: perm.requiresMfa,
      },
      update: {
        description: perm.description,
        module: perm.module,
        requiresMfa: perm.requiresMfa,
      },
    });
  }

  const count = await prisma.permission.count();
  console.log(`Permission catalog seeded: ${count} codes`);

  const stray = await prisma.permission.findMany({
    where: { code: { notIn: PERMISSIONS.map((p) => p.code) } },
    select: { code: true },
  });
  if (stray.length > 0) {
    console.warn(
      `WARNING: ${stray.length} code(s) in DB not in the catalog (codes are never deleted, only flagged):`,
      stray.map((s) => s.code),
    );
  }

  // B3 additive template propagation (AUTHZ.md §3.5): after a
  // TEMPLATE_VERSION bump, every tenant's system roles and clones receive
  // the codes they now lack; tombstones and ✦-on-clones are respected.
  const propagated = await runTemplatePropagation(prisma);
  console.log(
    `Template propagation: ${propagated.tenants} tenant(s), ${propagated.rolesTouched} role(s) touched, ${propagated.codesGranted} grant(s)`,
  );

  // Phase 3V: every tenant holds an ACTIVE envelope key before the vault
  // ships (SECURITY.md §6.1) — ONLY WHEN THE RELEASE ASKS (RUNBOOK). This
  // seed also runs in CI with a throwaway key, and until 2026-12-27 it ran
  // so against the SHARED dev database (neon-smoke.yml). Even when asked, it mints
  // nothing unless this process's root keyring unwraps keys the
  // application itself already wrote (`backfillTenantKeys`). The lazy
  // path mints a tenant's key on its first encrypt, so not running it
  // costs no correctness.
  if (process.env["TENANT_KEY_BACKFILL"] === "1") {
    const keys = await backfillTenantKeys(prisma);
    console.log(`Tenant keys: ${keys.scanned} tenant(s) without one, ${keys.created} created, keyring ${keys.keyring}`);
  } else {
    console.log("Tenant keys: back-fill not requested (TENANT_KEY_BACKFILL=1 runs it — RUNBOOK)");
  }

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
