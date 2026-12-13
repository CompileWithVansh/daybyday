'use server';

import { revalidatePath } from 'next/cache';
import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';

const NOTIFICATIONS_ENABLED_KEY = 'notifications_enabled';

let tableEnsured = false;

async function ensureAppSettingTable() {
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

function isVanshUser(user: { username: string; email: string; displayName: string }): boolean {
  const identifier = `${user.username || ''} ${user.email || ''} ${user.displayName || ''}`.toLowerCase();
  return identifier.includes('vansh');
}

export async function getNotificationsEnabled(): Promise<{
  success: boolean;
  enabled: boolean;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, enabled: false };

    await ensureAppSettingTable();
    const setting = await prisma.appSetting.findUnique({
      where: { key: NOTIFICATIONS_ENABLED_KEY },
    });

    const enabled = setting ? setting.value !== 'false' : true;
    return { success: true, enabled };
  } catch (error) {
    console.error('Failed to read notification setting:', error);
    return { success: false, enabled: false };
  }
}

export async function setNotificationsEnabled(enabled: boolean): Promise<{
  success: boolean;
  enabled?: boolean;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: 'Not authenticated' };
    }
    if (!isVanshUser(user)) {
      return { success: false, error: 'Only Vansh can manage notification settings.' };
    }

    await ensureAppSettingTable();
    await prisma.appSetting.upsert({
      where: { key: NOTIFICATIONS_ENABLED_KEY },
      update: { value: enabled ? 'true' : 'false' },
      create: { key: NOTIFICATIONS_ENABLED_KEY, value: enabled ? 'true' : 'false' },
    });

    revalidatePath('/settings');
    return { success: true, enabled };
  } catch (error) {
    console.error('Failed to update notification setting:', error);
    return { success: false, error: 'Unable to update notification setting.' };
  }
}
