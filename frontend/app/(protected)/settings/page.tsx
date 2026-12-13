'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PinkButton } from '@/components/PinkButton';
import { PinkCard } from '@/components/PinkCard';
import { PageTransition } from '@/components/PageTransition';
import { getMeetingDate, setMeetingDate } from '@/actions/meeting.actions';
import { logout, getProfile, getSecurityStatus, updateAccountSecurity } from '@/actions/auth.actions';
import { getNotificationsEnabled, setNotificationsEnabled } from '@/actions/notification.actions';
import { getPushClientConfig } from '@/actions/push.actions';
import { ensureWebPushSubscribed } from '@/lib/push-client';
import { usePwaInstall } from '@/lib/usePwaInstall';
import { getCachedEntries, getSyncQueue, syncPendingEntries } from '@/lib/offlineStorage';

export default function SettingsPage() {
  const [date, setDate] = useState('');
  const [currentDate, setCurrentDate] = useState<string | null>(null);
  const [setByName, setSetByName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(true);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    async function fetchMeetingDate() {
      const result = await getMeetingDate();
      if (result.success && result.data) {
        setCurrentDate(result.data.date);
        setSetByName(result.data.setBy?.displayName ?? null);
        setDate(result.data.date);
      }
      setFetching(false);
    }
    fetchMeetingDate();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);

    if (!date) {
      setMessage({ type: 'error', text: 'Please select a date.' });
      return;
    }

    setLoading(true);
    const result = await setMeetingDate(date);
    setLoading(false);

    if (result.success) {
      setCurrentDate(date);
      setSetByName(null); // Will refresh on next load
      setMessage({ type: 'success', text: 'Meeting date updated successfully!' });
    } else {
      setMessage({ type: 'error', text: result.error || 'Failed to set meeting date.' });
    }
  }

  return (
    <PageTransition>
    <div className="p-4 max-w-md mx-auto space-y-6">
      <h1 className="text-2xl font-bold text-pink-900">Settings</h1>

      <PinkCard>
        <h2 className="text-lg font-semibold text-pink-800 mb-4">Meeting Date</h2>

        {fetching ? (
          <p className="text-pink-400 text-sm">Loading...</p>
        ) : (
          <>
            {currentDate && (
              <div className="mb-4 p-3 bg-pink-50 rounded-lg">
                <p className="text-sm text-pink-700">
                  Current meeting date:{' '}
                  <span className="font-medium">
                    {new Date(currentDate + 'T00:00:00').toLocaleDateString('en-US', {
                      weekday: 'long',
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                    })}
                  </span>
                </p>
                {setByName && (
                  <p className="text-xs text-pink-500 mt-1">
                    Set by {setByName}
                  </p>
                )}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="meeting-date"
                  className="block text-sm font-medium text-pink-700 mb-1"
                >
                  {currentDate ? 'Update meeting date' : 'Set meeting date'}
                </label>
                <input
                  type="date"
                  id="meeting-date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full px-3 py-2 border border-pink-200 rounded-lg text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300 focus:border-pink-300"
                />
              </div>

              <PinkButton type="submit" disabled={loading} className="w-full">
                {loading ? 'Saving...' : currentDate ? 'Update Date' : 'Set Date'}
              </PinkButton>
            </form>

            {message && (
              <div
                className={`mt-4 p-3 rounded-lg text-sm ${
                  message.type === 'success'
                    ? 'bg-green-50 text-green-700 border border-green-200'
                    : 'bg-red-50 text-red-700 border border-red-200'
                }`}
                role="alert"
              >
                {message.text}
              </div>
            )}
          </>
        )}
      </PinkCard>

      {/* PWA & Offline App Section */}
      <PinkCard>
        <h2 className="text-lg font-semibold text-pink-800 mb-2 flex items-center gap-2">
          <span>📲</span> Mobile & Desktop App (PWA)
        </h2>
        <p className="text-xs text-pink-600 mb-4 leading-relaxed">
          Install DayByDay directly to your phone or desktop home screen for instant access and full offline support.
        </p>

        <PwaSettingsSection />
      </PinkCard>

      {/* Offline Diary & Sync Section */}
      <PinkCard>
        <h2 className="text-lg font-semibold text-pink-800 mb-2 flex items-center gap-2">
          <span>📖</span> Offline Diary Storage & Sync
        </h2>
        <p className="text-xs text-pink-600 mb-4 leading-relaxed">
          Write diary entries anytime without internet. All offline entries are saved safely on your device and auto-sync when online.
        </p>

        <OfflineDiarySettingsSection />
      </PinkCard>

      {/* Lock-Screen Push Notifications (both profiles can enable permission on their device) */}
      <LockScreenPushSection />

      {/* Vansh-only Notifications Control */}
      <NotificationControlSection />

      {/* Music Room (Beta - isolated inside Settings for now) */}
      <PinkCard>
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-pink-800 flex items-center gap-2">
              <span>🎧</span> Music Room
            </h2>
            <p className="text-xs text-pink-600 mt-1">
              Import Spotify playlists, listen together in sync, and chat live.
            </p>
          </div>
          <Link
            href="/music"
            className="shrink-0 px-4 py-2 rounded-xl bg-pink-500 hover:bg-pink-600 text-white text-xs font-semibold shadow-sm active:scale-95 transition-all"
          >
            Open 🎵
          </Link>
        </div>
      </PinkCard>

      {/* Account & Security */}
      <PinkCard>
        <h2 className="text-lg font-semibold text-pink-800 mb-4 flex items-center gap-2">
          <span>🔐</span> Account &amp; Security
        </h2>
        <AccountSecuritySection />
        <form action={logout} className="mt-4 pt-4 border-t border-pink-100">
          <button
            type="submit"
            className="w-full px-4 py-2.5 rounded-xl border border-pink-300 text-pink-700 font-medium hover:bg-pink-50 transition-colors"
          >
            Log out
          </button>
        </form>
      </PinkCard>
    </div>
    </PageTransition>
  );
}

function PwaSettingsSection() {
  const { isInstalled, isStandalone, canPrompt, isIOS, isOnline, isPrompting, promptInstall } = usePwaInstall();
  const [showIosTip, setShowIosTip] = useState(false);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 p-3 bg-pink-50/80 rounded-xl border border-pink-100">
        <img
          src="/icons/icon-192.png"
          alt="DayByDay App Icon"
          className="w-12 h-12 rounded-xl shadow-sm border border-pink-200 object-cover flex-shrink-0"
        />
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <span className={`w-2.5 h-2.5 rounded-full ${isOnline ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'}`} />
            <span className="text-xs font-semibold text-pink-900">
              {isOnline ? 'Online & Ready' : 'Offline Mode Active'}
            </span>
          </div>
          <p className="text-[11px] text-pink-600 mt-0.5">
            Progressive Web App • Service Worker Active
          </p>
        </div>
      </div>

      {isStandalone || isInstalled ? (
        <div className="p-3 bg-green-50 rounded-xl border border-green-200 flex items-center gap-2 text-xs font-semibold text-green-800">
          <span>✨</span> DayByDay App is installed on this device!
        </div>
      ) : canPrompt ? (
        <PinkButton onClick={promptInstall} disabled={isPrompting} className="w-full text-xs py-2.5">
          {isPrompting ? 'Opening Install Prompt...' : 'Install DayByDay App'}
        </PinkButton>
      ) : isIOS ? (
        <div>
          <button
            onClick={() => setShowIosTip(!showIosTip)}
            className="w-full py-2.5 px-4 rounded-xl border border-pink-300 bg-pink-50 text-pink-700 text-xs font-semibold hover:bg-pink-100 transition-colors flex items-center justify-between"
          >
            <span>iPhone / iPad Installation Guide</span>
            <span>{showIosTip ? '▲' : '▼'}</span>
          </button>
          {showIosTip && (
            <div className="mt-2.5 p-3.5 bg-pink-50/80 rounded-xl border border-pink-200 text-xs text-pink-800 space-y-2">
              <p className="font-semibold">To install on iOS Safari:</p>
              <ol className="list-decimal list-inside space-y-1 text-[11px] text-pink-700">
                <li>Tap the <strong>Share icon</strong> (square with up arrow) in Safari.</li>
                <li>Scroll down and select <strong>Add to Home Screen</strong>.</li>
              </ol>
            </div>
          )}
        </div>
      ) : (
        <div className="p-3.5 bg-pink-50 rounded-xl border border-pink-100 text-xs text-pink-800 space-y-1.5">
          <p className="font-semibold">Install via Chrome Menu (Android):</p>
          <p className="text-[11px] text-pink-700 leading-relaxed">
            Tap the <strong>⋮</strong> menu in Chrome &rarr; <strong>Add to home screen</strong> &rarr; <strong>Install</strong> (or <strong>Create shortcut</strong> if your device takes too long to install).
          </p>
        </div>
      )}
    </div>
  );
}

function OfflineDiarySettingsSection() {
  const [cachedCount, setCachedCount] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const refreshCounts = () => {
    setCachedCount(getCachedEntries().length);
    setPendingCount(getSyncQueue().length);
  };

  useEffect(() => {
    refreshCounts();
  }, []);

  const handleSync = async () => {
    if (typeof window !== 'undefined' && !navigator.onLine) {
      setSyncMessage('Cannot sync: device is currently offline.');
      setTimeout(() => setSyncMessage(null), 3500);
      return;
    }
    setSyncing(true);
    setSyncMessage(null);
    const res = await syncPendingEntries();
    setSyncing(false);
    refreshCounts();
    if (res.syncedCount > 0) {
      setSyncMessage(`Successfully synced ${res.syncedCount} entries! 💕`);
    } else if (res.errors.length > 0) {
      setSyncMessage(`Sync error: ${res.errors[0]}`);
    } else {
      setSyncMessage('All offline entries are already up to date! ✨');
    }
    setTimeout(() => setSyncMessage(null), 4000);
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="p-3 bg-pink-50/70 rounded-xl border border-pink-100 text-center">
          <p className="text-[11px] text-pink-500 font-medium">Cached Entries</p>
          <p className="text-lg font-bold text-pink-900 mt-0.5">{cachedCount}</p>
        </div>
        <div className="p-3 bg-pink-50/70 rounded-xl border border-pink-100 text-center">
          <p className="text-[11px] text-pink-500 font-medium">Pending Sync</p>
          <p className="text-lg font-bold text-pink-900 mt-0.5">{pendingCount}</p>
        </div>
      </div>

      <button
        type="button"
        onClick={handleSync}
        disabled={syncing}
        className="w-full py-2.5 px-4 rounded-xl bg-pink-500 hover:bg-pink-600 active:scale-95 text-white text-xs font-semibold shadow-sm transition-all flex items-center justify-center gap-1.5 disabled:opacity-50"
      >
        <span>{syncing ? '🔄' : '⚡'}</span>
        {syncing ? 'Syncing with Server...' : 'Sync Offline Entries Now'}
      </button>

      {syncMessage && (
        <p className="text-xs text-center font-medium text-pink-700 bg-pink-50 p-2 rounded-xl border border-pink-100">
          {syncMessage}
        </p>
      )}
    </div>
  );
}

function LockScreenPushSection() {
  const [supported, setSupported] = useState(true);
  const [permission, setPermission] = useState<'default' | 'granted' | 'denied'>('default');
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [hasVapidKey, setHasVapidKey] = useState(true);
  const [loading, setLoading] = useState(true);
  const [enabling, setEnabling] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      setSupported(false);
      setLoading(false);
      return;
    }

    setPermission(Notification.permission);
    getPushClientConfig()
      .then((cfg) => {
        if (!mounted) return;
        setHasVapidKey(Boolean(cfg.publicKey));
        setIsSubscribed(cfg.isSubscribed);
        setLoading(false);
      })
      .catch(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  if (!supported || loading) return null;

  const handleEnable = async () => {
    setEnabling(true);
    setFeedback(null);
    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== 'granted') {
        setFeedback('Notification permission denied. Please allow notifications in browser/app settings.');
        setEnabling(false);
        return;
      }

      const res = await ensureWebPushSubscribed();
      if (res.ok) {
        setIsSubscribed(true);
        setFeedback('Lock-screen notifications are active on this device! 💕');
      } else if (res.reason === 'no-vapid') {
        setFeedback('Push keys are not configured on the server yet.');
      } else {
        setFeedback('Could not register device push. Please try again after reloading.');
      }
    } catch {
      setFeedback('Could not enable lock-screen notifications.');
    }
    setEnabling(false);
  };

  return (
    <PinkCard>
      <h2 className="text-lg font-semibold text-pink-800 mb-2 flex items-center gap-2">
        <span>📱</span> Lock-Screen Notifications
      </h2>
      <p className="text-xs text-pink-600 mb-3 leading-relaxed">
        Receive exam, occasion, and daily reminders directly on your lock screen even when the app is closed.
      </p>

      {permission === 'granted' && isSubscribed ? (
        <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200 text-xs font-semibold text-emerald-800 flex items-center gap-2">
          <span>✅</span> Lock-screen notifications active on this device
        </div>
      ) : !hasVapidKey ? (
        <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-900">
          Add <code className="font-mono">NEXT_PUBLIC_VAPID_PUBLIC_KEY</code> &amp;{' '}
          <code className="font-mono">VAPID_PRIVATE_KEY</code> in Vercel to activate lock-screen push.
        </div>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={handleEnable}
            disabled={enabling}
            className="w-full py-2.5 px-4 rounded-xl bg-pink-500 hover:bg-pink-600 active:scale-95 text-white text-xs font-semibold shadow-sm transition-all disabled:opacity-60"
          >
            {enabling ? 'Enabling...' : 'Enable Lock-Screen Notifications'}
          </button>
          {feedback && (
            <p className="text-xs text-center font-medium text-pink-700 bg-pink-50 p-2 rounded-xl border border-pink-100">
              {feedback}
            </p>
          )}
        </div>
      )}
    </PinkCard>
  );
}

function NotificationControlSection() {
  const [userRole, setUserRole] = useState<'vansh' | 'pakhi' | null>(null);
  const [enabled, setEnabled] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    Promise.all([getProfile(), getNotificationsEnabled()])
      .then(([profile, setting]) => {
        if (!mounted) return;
        if (profile) {
          const id = `${profile.username || ''} ${profile.email || ''} ${profile.displayName || ''}`.toLowerCase();
          const role = id.includes('vansh') ? 'vansh' : 'pakhi';
          setUserRole(role);
        }
        if (setting.success) {
          setEnabled(setting.enabled);
        }
        setLoading(false);
      })
      .catch(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  // Only Vansh's profile can see and control scheduled notifications
  if (userRole !== 'vansh') {
    return null;
  }

  const handleToggle = async () => {
    if (saving) return;
    const nextEnabled = !enabled;
    setSaving(true);
    setStatusMessage(null);

    const res = await setNotificationsEnabled(nextEnabled);
    setSaving(false);

    if (res.success) {
      setEnabled(nextEnabled);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('daybyday-notification-setting-updated', {
            detail: { enabled: nextEnabled },
          })
        );
      }
      setStatusMessage(
        nextEnabled
          ? 'Notifications turned ON for both profiles.'
          : 'Notifications paused (Exam Mode) for both profiles.'
      );
      setTimeout(() => setStatusMessage(null), 3500);
    } else {
      setStatusMessage(res.error || 'Failed to update notification setting.');
    }
  };

  return (
    <PinkCard>
      <h2 className="text-lg font-semibold text-pink-800 mb-2 flex items-center gap-2">
        <span>🔔</span> Notifications Control
      </h2>
      <p className="text-xs text-pink-600 mb-4 leading-relaxed">
        Turn scheduled timetable and daily reminder notifications on or off (for example, pause during exams).
      </p>

      {loading ? (
        <p className="text-xs text-pink-400">Loading setting...</p>
      ) : (
        <div className="space-y-3">
          <div className="p-3.5 bg-pink-50/80 rounded-xl border border-pink-100 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-pink-900">
                {enabled ? 'Notifications Active' : 'Notifications Paused'}
              </p>
              <p className="text-[11px] text-pink-600 mt-0.5">
                {enabled
                  ? 'Daily & timetable alerts are enabled'
                  : 'Exam mode active — alerts are turned off'}
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label="Toggle daily notifications"
              onClick={handleToggle}
              disabled={saving}
              className={`relative inline-flex h-7 w-12 flex-shrink-0 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-pink-400 disabled:opacity-60 ${
                enabled ? 'bg-pink-500' : 'bg-pink-200'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                  enabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {statusMessage && (
            <p className="text-xs text-center font-medium text-pink-700 bg-pink-50 p-2 rounded-xl border border-pink-100">
              {statusMessage}
            </p>
          )}
        </div>
      )}
    </PinkCard>
  );
}

function AccountSecuritySection() {
  const [currentEmail, setCurrentEmail] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isVansh, setIsVansh] = useState(false);
  const [hasJwtSecret, setHasJwtSecret] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let mounted = true;
    Promise.all([getProfile(), getSecurityStatus()])
      .then(([profile, sec]) => {
        if (!mounted) return;
        if (profile) {
          setCurrentEmail(profile.email);
          setNewEmail(profile.email);
          const id = `${profile.username || ''} ${profile.email || ''} ${profile.displayName || ''}`.toLowerCase();
          setIsVansh(id.includes('vansh'));
        }
        if (sec.success) {
          setHasJwtSecret(sec.hasJwtSecret);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (newPassword && newPassword !== confirmPassword) {
      setFeedback({ type: 'error', text: 'New password and confirmation do not match.' });
      return;
    }

    setSaving(true);
    const res = await updateAccountSecurity({
      currentPassword,
      newEmail: newEmail.trim() !== currentEmail ? newEmail.trim() : undefined,
      newPassword: newPassword || undefined,
    });
    setSaving(false);

    if (res.success) {
      if (res.email) {
        setCurrentEmail(res.email);
        setNewEmail(res.email);
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setFeedback({ type: 'success', text: 'Account security details updated!' });
    } else {
      setFeedback({ type: 'error', text: res.error || 'Failed to update account details.' });
    }
  };

  return (
    <div className="space-y-4">
      {isVansh && hasJwtSecret !== null && (
        <div
          className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
            hasJwtSecret
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <span>{hasJwtSecret ? '🛡️' : '⚠️'}</span>
          <div>
            <p className="font-semibold">
              {hasJwtSecret ? 'Server JWT_SECRET configured' : 'JWT_SECRET not set in Vercel yet'}
            </p>
            {!hasJwtSecret && (
              <p className="text-[11px] mt-0.5 leading-snug">
                Add <code className="font-mono">JWT_SECRET</code> in Vercel &rarr; Settings &rarr; Environment Variables, then redeploy so we can lock down login tokens.
              </p>
            )}
          </div>
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-3">
        <div>
          <label htmlFor="account-email" className="block text-xs font-medium text-pink-700 mb-1">
            Account Email
          </label>
          <input
            id="account-email"
            type="email"
            value={newEmail}
            onChange={(e) => setNewEmail(e.target.value)}
            placeholder="your-real-email@example.com"
            className="w-full px-3 py-2 border border-pink-200 rounded-lg text-sm text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300"
          />
        </div>

        <div>
          <label htmlFor="current-password" className="block text-xs font-medium text-pink-700 mb-1">
            Current Password (required to save changes)
          </label>
          <input
            id="current-password"
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="Enter current password"
            autoComplete="current-password"
            className="w-full px-3 py-2 border border-pink-200 rounded-lg text-sm text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300"
          />
        </div>

        <div>
          <label htmlFor="new-password" className="block text-xs font-medium text-pink-700 mb-1">
            New Password (leave blank to keep current)
          </label>
          <input
            id="new-password"
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="At least 8 characters"
            autoComplete="new-password"
            className="w-full px-3 py-2 border border-pink-200 rounded-lg text-sm text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300"
          />
        </div>

        {newPassword && (
          <div>
            <label htmlFor="confirm-password" className="block text-xs font-medium text-pink-700 mb-1">
              Confirm New Password
            </label>
            <input
              id="confirm-password"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter new password"
              autoComplete="new-password"
              className="w-full px-3 py-2 border border-pink-200 rounded-lg text-sm text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300"
            />
          </div>
        )}

        <PinkButton type="submit" disabled={saving} className="w-full text-xs py-2.5">
          {saving ? 'Updating...' : 'Update Email / Password'}
        </PinkButton>

        {feedback && (
          <div
            role="alert"
            className={`p-2.5 rounded-lg text-xs border ${
              feedback.type === 'success'
                ? 'bg-green-50 text-green-700 border-green-200'
                : 'bg-red-50 text-red-700 border-red-200'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </form>
    </div>
  );
}


