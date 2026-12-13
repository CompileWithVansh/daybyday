'use server';

import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ensurePushTables } from '@/lib/app-setting';
import { getVapidConfig } from '@/lib/web-push';

export async function getPushClientConfig(): Promise<{
  success: boolean;
  publicKey: string | null;
  isSubscribed: boolean;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, publicKey: null, isSubscribed: false };

    const vapid = getVapidConfig();
    await ensurePushTables();

    const count = await prisma.pushSubscription.count({
      where: { userId: user.id },
    });

    return {
      success: true,
      publicKey: vapid?.publicKey || null,
      isSubscribed: count > 0,
    };
  } catch {
    return { success: false, publicKey: null, isSubscribed: false };
  }
}

export async function savePushSubscription(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    if (!input.endpoint || !input.p256dh || !input.auth) {
      return { success: false, error: 'Invalid push subscription.' };
    }

    await ensurePushTables();

    await prisma.pushSubscription.upsert({
      where: { endpoint: input.endpoint },
      update: {
        userId: user.id,
        p256dh: input.p256dh,
        auth: input.auth,
        userAgent: input.userAgent?.slice(0, 200) || null,
      },
      create: {
        userId: user.id,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        userAgent: input.userAgent?.slice(0, 200) || null,
      },
    });

    return { success: true };
  } catch (error) {
    console.error('Failed to save push subscription:', error);
    return { success: false, error: 'Unable to enable lock-screen notifications.' };
  }
}

export async function removePushSubscription(endpoint: string): Promise<{ success: boolean }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false };

    await ensurePushTables();
    await prisma.pushSubscription.deleteMany({
      where: { endpoint, userId: user.id },
    });
    return { success: true };
  } catch {
    return { success: false };
  }
}
