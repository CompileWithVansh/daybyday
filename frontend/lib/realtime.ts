import crypto from 'crypto';
import { MUSIC_CHANNEL } from '@/lib/music-helpers';

export { MUSIC_CHANNEL };

export function getPusherPublicConfig(): { key: string; cluster: string } | null {
  const key = (process.env.NEXT_PUBLIC_PUSHER_KEY || process.env.PUSHER_KEY || '').trim();
  const cluster = (
    process.env.NEXT_PUBLIC_PUSHER_CLUSTER ||
    process.env.PUSHER_CLUSTER ||
    'ap2'
  ).trim();
  if (!key) return null;
  return { key, cluster };
}

function getPusherServerConfig(): {
  appId: string;
  key: string;
  secret: string;
  cluster: string;
} | null {
  const appId = (process.env.PUSHER_APP_ID || '').trim();
  const key = (process.env.PUSHER_KEY || process.env.NEXT_PUBLIC_PUSHER_KEY || '').trim();
  const secret = (process.env.PUSHER_SECRET || '').trim();
  const cluster = (
    process.env.PUSHER_CLUSTER ||
    process.env.NEXT_PUBLIC_PUSHER_CLUSTER ||
    'ap2'
  ).trim();

  if (!appId || !key || !secret) return null;
  return { appId, key, secret, cluster };
}

/**
 * Broadcasts a real-time event via Pusher's HTTP REST API (zero external npm packages needed).
 * Fails open as a no-op if Pusher credentials are not configured yet.
 */
export async function broadcastMusicEvent(
  eventName: string,
  data: Record<string, unknown>
): Promise<boolean> {
  const cfg = getPusherServerConfig();
  if (!cfg) return false;

  try {
    const body = JSON.stringify({
      name: eventName,
      channels: [MUSIC_CHANNEL],
      data: JSON.stringify(data),
    });

    const bodyMd5 = crypto.createHash('md5').update(body).digest('hex');
    const timestamp = Math.floor(Date.now() / 1000);
    const path = `/apps/${cfg.appId}/events`;
    const queryParams = `auth_key=${cfg.key}&auth_timestamp=${timestamp}&auth_version=1.0&body_md5=${bodyMd5}`;
    const stringToSign = `POST\n${path}\n${queryParams}`;
    const signature = crypto
      .createHmac('sha256', cfg.secret)
      .update(stringToSign)
      .digest('hex');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);

    const res = await fetch(
      `https://api-${cfg.cluster}.pusher.com${path}?${queryParams}&auth_signature=${signature}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      }
    ).finally(() => clearTimeout(timer));

    return res.ok;
  } catch {
    return false;
  }
}
