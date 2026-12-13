import prisma from '@/lib/prisma';

let appSettingEnsured = false;
let calendarEventEnsured = false;
let pushTablesEnsured = false;

/**
 * Ensures the AppSetting table exists in Postgres without requiring a separate manual db push.
 */
export async function ensureAppSettingTable(): Promise<void> {
  if (appSettingEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "AppSetting" (
      "key" TEXT NOT NULL PRIMARY KEY,
      "value" TEXT NOT NULL,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  appSettingEnsured = true;
}

/**
 * Ensures the CalendarEvent table exists in Postgres without requiring a separate manual db push.
 */
export async function ensureCalendarEventTable(): Promise<void> {
  if (calendarEventEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CalendarEvent" (
      "id" SERIAL PRIMARY KEY,
      "title" TEXT NOT NULL,
      "date" TEXT NOT NULL,
      "time" TEXT,
      "category" TEXT NOT NULL DEFAULT 'Occasion',
      "emoji" TEXT NOT NULL DEFAULT '🎉',
      "notes" TEXT NOT NULL DEFAULT '',
      "repeatYearly" BOOLEAN NOT NULL DEFAULT false,
      "notifyOnDay" BOOLEAN NOT NULL DEFAULT true,
      "notifyEvenWhenPaused" BOOLEAN NOT NULL DEFAULT true,
      "lastNotifiedDate" TEXT,
      "createdById" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  calendarEventEnsured = true;
}

/**
 * Ensures PushSubscription and PushDispatchLog tables exist in Postgres.
 */
export async function ensurePushTables(): Promise<void> {
  if (pushTablesEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PushSubscription" (
      "id" SERIAL PRIMARY KEY,
      "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
      "endpoint" TEXT NOT NULL UNIQUE,
      "p256dh" TEXT NOT NULL,
      "auth" TEXT NOT NULL,
      "userAgent" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "PushDispatchLog" (
      "key" TEXT NOT NULL PRIMARY KEY,
      "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  pushTablesEnsured = true;
}
