import webpush from 'web-push';
import prisma from '@/lib/prisma';
import { ensurePushTables } from '@/lib/app-setting';

export interface WebPushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export function getVapidConfig(): {
  publicKey: string;
  privateKey: string;
  subject: string;
} | null {
  const publicKey = (
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ||
    process.env.VAPID_PUBLIC_KEY ||
    ''
  ).trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = (process.env.VAPID_SUBJECT || 'mailto:admin@countingdays.vercel.app').trim();

  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject };
}

/**
 * Sends a Web Push notification to matching subscribed devices and prunes expired endpoints.
 */
export async function sendWebPush(options: {
  payload: WebPushPayload;
  targetUserId?: number;
  excludeUserId?: number;
}): Promise<{ sent: number; failed: number; configured: boolean }> {
  const vapid = getVapidConfig();
  if (!vapid) {
    return { sent: 0, failed: 0, configured: false };
  }

  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  await ensurePushTables();

  const whereClause: Record<string, unknown> = {};
  if (options.targetUserId !== undefined) {
    whereClause.userId = options.targetUserId;
  } else if (options.excludeUserId !== undefined) {
    whereClause.NOT = { userId: options.excludeUserId };
  }

  const subscriptions = await prisma.pushSubscription.findMany({
    where: whereClause,
  });

  if (subscriptions.length === 0) {
    return { sent: 0, failed: 0, configured: true };
  }

  const payloadString = JSON.stringify({
    title: options.payload.title,
    body: options.payload.body,
    url: options.payload.url || '/home',
    tag: options.payload.tag || `daybyday-${Date.now()}`,
  });

  let sent = 0;
  let failed = 0;

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payloadString
        );
        sent++;
      } catch (err: unknown) {
        failed++;
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => {});
        }
      }
    })
  );

  return { sent, failed, configured: true };
}
