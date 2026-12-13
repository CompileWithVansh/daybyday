import prisma from '@/lib/prisma';

let tableEnsured = false;

/**
 * Ensures the AppSetting table exists in Postgres without requiring a separate manual db push.
 */
export async function ensureAppSettingTable(): Promise<void> {
  if (tableEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "AppSetting" (
      "key" TEXT NOT NULL PRIMARY KEY,
      "value" TEXT NOT NULL,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  tableEnsured = true;
}
