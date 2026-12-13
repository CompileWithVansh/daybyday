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

let diaryExtEnsured = false;

/**
 * Ensures MeetPlanItem and Diary extension tables (reactions, replies, time capsules, read receipts) exist.
 */
export async function ensureDiaryExtensionTables(): Promise<void> {
  if (diaryExtEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "MeetPlanItem" (
      "id" SERIAL PRIMARY KEY,
      "text" TEXT NOT NULL,
      "category" TEXT NOT NULL DEFAULT 'Idea',
      "completed" BOOLEAN NOT NULL DEFAULT false,
      "createdById" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "DiaryReaction" (
      "id" SERIAL PRIMARY KEY,
      "entryId" INTEGER NOT NULL REFERENCES "DiaryEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
      "emoji" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE ("entryId", "userId", "emoji")
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "DiaryReply" (
      "id" SERIAL PRIMARY KEY,
      "entryId" INTEGER NOT NULL REFERENCES "DiaryEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "userId" INTEGER NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
      "message" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "DiaryTimeCapsule" (
      "id" SERIAL PRIMARY KEY,
      "entryId" INTEGER NOT NULL UNIQUE REFERENCES "DiaryEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "unlockDate" TEXT NOT NULL,
      "notifiedDate" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "DiaryReadReceipt" (
      "id" SERIAL PRIMARY KEY,
      "entryId" INTEGER NOT NULL UNIQUE REFERENCES "DiaryEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "seenById" INTEGER NOT NULL,
      "seenByName" TEXT NOT NULL,
      "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  diaryExtEnsured = true;
}

let musicTablesEnsured = false;

/**
 * Ensures isolated Music Room tables exist in Postgres without requiring manual db push.
 */
export async function ensureMusicRoomTables(): Promise<void> {
  if (musicTablesEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "MusicPlaylist" (
      "id" SERIAL PRIMARY KEY,
      "name" TEXT NOT NULL,
      "sourceType" TEXT NOT NULL DEFAULT 'spotify',
      "spotifyPlaylistId" TEXT UNIQUE,
      "coverUrl" TEXT,
      "createdById" INTEGER NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "MusicTrack" (
      "id" SERIAL PRIMARY KEY,
      "playlistId" INTEGER NOT NULL REFERENCES "MusicPlaylist"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      "position" INTEGER NOT NULL DEFAULT 0,
      "title" TEXT NOT NULL,
      "artist" TEXT NOT NULL DEFAULT '',
      "coverUrl" TEXT,
      "durationSec" INTEGER,
      "spotifyTrackId" TEXT,
      "youtubeVideoId" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "MusicRoomState" (
      "id" INTEGER PRIMARY KEY,
      "activePlaylistId" INTEGER,
      "activeTrackId" INTEGER,
      "youtubeVideoId" TEXT,
      "trackTitle" TEXT NOT NULL DEFAULT '',
      "trackArtist" TEXT NOT NULL DEFAULT '',
      "coverUrl" TEXT,
      "durationSec" INTEGER NOT NULL DEFAULT 0,
      "isPlaying" BOOLEAN NOT NULL DEFAULT false,
      "positionSec" DOUBLE PRECISION NOT NULL DEFAULT 0,
      "playbackUpdatedAt" BIGINT NOT NULL DEFAULT 0,
      "updatedByName" TEXT NOT NULL DEFAULT '',
      "presenceJson" TEXT NOT NULL DEFAULT '{}',
      "lastInviteById" INTEGER,
      "lastInviteByName" TEXT NOT NULL DEFAULT '',
      "lastInviteAt" BIGINT NOT NULL DEFAULT 0,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "MusicRoomState" ADD COLUMN IF NOT EXISTS "presenceJson" TEXT NOT NULL DEFAULT '{}'`
  );
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "MusicRoomState" ADD COLUMN IF NOT EXISTS "lastInviteById" INTEGER`
  );
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "MusicRoomState" ADD COLUMN IF NOT EXISTS "lastInviteByName" TEXT NOT NULL DEFAULT ''`
  );
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "MusicRoomState" ADD COLUMN IF NOT EXISTS "lastInviteAt" BIGINT NOT NULL DEFAULT 0`
  );
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "MusicChatMessage" (
      "id" SERIAL PRIMARY KEY,
      "senderId" INTEGER NOT NULL,
      "senderName" TEXT NOT NULL,
      "message" TEXT NOT NULL,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  musicTablesEnsured = true;
}
