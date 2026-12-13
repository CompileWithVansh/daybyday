'use client';

import { getPushClientConfig, savePushSubscription } from '@/actions/push.actions';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

/**
 * Subscribes the current browser/PWA to Web Push (VAPID) and saves the subscription to Postgres.
 */
export async function ensureWebPushSubscribed(): Promise<{
  ok: boolean;
  reason?: 'unsupported' | 'denied' | 'no-vapid' | 'error';
}> {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return { ok: false, reason: 'unsupported' };
  }

  if (Notification.permission === 'denied') {
    return { ok: false, reason: 'denied' };
  }

  const config = await getPushClientConfig();
  if (!config.success || !config.publicKey) {
    return { ok: false, reason: 'no-vapid' };
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(config.publicKey) as unknown as BufferSource,
      });
    }

    const json = subscription.toJSON();
    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;

    if (!json.endpoint || !p256dh || !auth) {
      return { ok: false, reason: 'error' };
    }

    const res = await savePushSubscription({
      endpoint: json.endpoint,
      p256dh,
      auth,
      userAgent: navigator.userAgent,
    });

    return { ok: res.success, reason: res.success ? undefined : 'error' };
  } catch (err) {
    console.warn('Web Push subscribe error:', err);
    return { ok: false, reason: 'error' };
  }
}
