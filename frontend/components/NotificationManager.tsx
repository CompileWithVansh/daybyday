'use client';

import { useEffect, useState } from 'react';
import { getProfile } from '@/actions/auth.actions';
import { getNotificationsEnabled } from '@/actions/notification.actions';
import { getTimetable } from '@/actions/timetable.actions';
import { autoMarkTodayCompleted } from '@/actions/calendar.actions';
import { getCalendarEvents, type CalendarEventItem } from '@/actions/calendar-events.actions';
import { getIstDateInfo, formatEventTime } from '@/lib/calendar-events';
import { ensureWebPushSubscribed } from '@/lib/push-client';
import {
  CALENDAR_POOLS_VANSH,
  CALENDAR_POOLS_PAKHI,
  CLASS_POOLS_PAKHI,
  LAB_POOLS_PAKHI,
  LAB_FINISHED_POOLS_PAKHI,
  TALK_POOLS_PAKHI,
  DIARY_POOLS_PAKHI,
  getRotatedMessage,
} from '@/lib/notification-pools';

export {
  CALENDAR_POOLS_VANSH,
  CALENDAR_POOLS_PAKHI,
  CLASS_POOLS_PAKHI,
  LAB_POOLS_PAKHI,
  LAB_FINISHED_POOLS_PAKHI,
  TALK_POOLS_PAKHI,
  DIARY_POOLS_PAKHI,
  getRotatedMessage,
};

interface TimetableSlotSummary {
  day: string;
  time: string;
  period: string;
  courseCode: string | null;
  title: string | null;
  room: string | null;
  notes: string | null;
  type: string | null;
}

const STORAGE_KEYS = {
  SENT_TODAY: 'daybyday_sent_notifications',
  AUTO_MARKED_DATE: 'daybyday_auto_marked_date',
};

// Helper function to send notifications (both system notification & in-app banner)
export async function sendLocalNotification(title: string, body: string): Promise<boolean> {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('daybyday-inapp-notification', {
        detail: { title, body, timestamp: Date.now() },
      })
    );
  }

  if (typeof window === 'undefined' || !('Notification' in window)) return false;

  if (Notification.permission === 'granted') {
    if ('serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.ready;
        if (reg && 'showNotification' in reg) {
          await reg.showNotification(title, {
            body,
            icon: '/icons/icon-192.png',
            badge: '/icons/icon-192.png',
            tag: `daybyday-${Date.now()}`,
          } as NotificationOptions);
          return true;
        }
      } catch (swErr) {
        console.warn('SW notification fallback:', swErr);
      }
    }

    try {
      new Notification(title, {
        body,
        icon: '/icons/icon-192.png',
      });
      return true;
    } catch (e) {
      console.warn('Window Notification fallback failed:', e);
    }
  }
  return false;
}

export function requestNotificationPermission(callback?: (granted: boolean) => void) {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    if (callback) callback(false);
    return;
  }

  Notification.requestPermission().then(async (permission) => {
    const granted = permission === 'granted';
    if (granted) {
      await ensureWebPushSubscribed().catch(() => {});
    }
    if (callback) {
      callback(granted);
    }
  });
}

export default function NotificationManager() {
  const [userRole, setUserRole] = useState<'vansh' | 'pakhi' | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(false);
  const [timetableSlots, setTimetableSlots] = useState<TimetableSlotSummary[]>([]);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEventItem[]>([]);
  const [inAppAlert, setInAppAlert] = useState<{ title: string; body: string } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let isMounted = true;

    const syncProfileAndSetting = async () => {
      try {
        const [profile, setting] = await Promise.all([
          getProfile(),
          getNotificationsEnabled(),
        ]);
        if (!isMounted || !profile) return;

        const identifier = `${profile.username || ''} ${profile.email || ''} ${profile.displayName || ''}`.toLowerCase();
        const role = identifier.includes('vansh') ? 'vansh' : 'pakhi';
        setUserRole(role);

        // Auto-mark today's calendar check-in once per IST day when opening the app
        const ist = getIstDateInfo();
        try {
          if (localStorage.getItem(STORAGE_KEYS.AUTO_MARKED_DATE) !== ist.dateStr) {
            const markRes = await autoMarkTodayCompleted(ist.dateStr);
            if (markRes.success) {
              localStorage.setItem(STORAGE_KEYS.AUTO_MARKED_DATE, ist.dateStr);
              window.dispatchEvent(new Event('daybyday-calendar-updated'));
            }
          }
        } catch {}

        const isEnabled = setting.success && setting.enabled;
        setNotificationsEnabled(isEnabled);

        getCalendarEvents()
          .then((evRes) => {
            if (isMounted && evRes.success && evRes.data) {
              setCalendarEvents(evRes.data);
            }
          })
          .catch(() => {});

        if (isEnabled && role === 'pakhi') {
          getTimetable()
            .then((tt) => {
              if (isMounted && tt.success && tt.data) {
                setTimetableSlots(tt.data);
              }
            })
            .catch(() => {});
        }

        // Sync Web Push subscription automatically if permission is already granted
        if ('Notification' in window && Notification.permission === 'granted') {
          ensureWebPushSubscribed().catch(() => {});
        } else if (isEnabled && 'Notification' in window && Notification.permission === 'default') {
          Notification.requestPermission()
            .then((perm) => {
              if (perm === 'granted') {
                ensureWebPushSubscribed().catch(() => {});
              }
            })
            .catch(() => {});
        }
      } catch (err) {
        console.error('Failed to load notification config:', err);
      }
    };

    syncProfileAndSetting();

    const handleSettingUpdated = (e: Event) => {
      const customEvent = e as CustomEvent<{ enabled: boolean }>;
      if (customEvent.detail && typeof customEvent.detail.enabled === 'boolean') {
        setNotificationsEnabled(customEvent.detail.enabled);
      } else {
        syncProfileAndSetting();
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncProfileAndSetting();
      }
    };

    const handleInApp = (e: Event) => {
      const customEvent = e as CustomEvent<{ title: string; body: string }>;
      if (customEvent.detail) {
        setInAppAlert({
          title: customEvent.detail.title,
          body: customEvent.detail.body,
        });
      }
    };

    const settingPoll = setInterval(syncProfileAndSetting, 60000);
    window.addEventListener('daybyday-notification-setting-updated', handleSettingUpdated);
    window.addEventListener('daybyday-inapp-notification', handleInApp);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      isMounted = false;
      clearInterval(settingPoll);
      window.removeEventListener('daybyday-notification-setting-updated', handleSettingUpdated);
      window.removeEventListener('daybyday-inapp-notification', handleInApp);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  // Auto-dismiss in-app banner after 8 seconds
  useEffect(() => {
    if (!inAppAlert) return;
    const timer = setTimeout(() => {
      setInAppAlert(null);
    }, 8000);
    return () => clearTimeout(timer);
  }, [inAppAlert]);

  // Foreground schedule & calendar event checker
  useEffect(() => {
    if (!userRole) return;

    const checkAndTriggerSchedule = () => {
      const now = new Date();
      const ist = getIstDateInfo(now);
      const hours = now.getHours();
      const minutes = now.getMinutes();
      const dayName = now.toLocaleDateString('en-US', { weekday: 'long' });
      const todayKey = ist.dateStr;

      let sentToday: Record<string, boolean> = {};
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.SENT_TODAY);
        if (raw) {
          const parsed = JSON.parse(raw);
          sentToday = parsed[todayKey] || {};
        }
      } catch {
        sentToday = {};
      }

      const markSent = (type: string) => {
        sentToday[type] = true;
        try {
          localStorage.setItem(
            STORAGE_KEYS.SENT_TODAY,
            JSON.stringify({ [todayKey]: sentToday })
          );
        } catch {}
      };

      // Calendar Events due today (respects per-event notifyEvenWhenPaused)
      const nowMinutes = hours * 60 + minutes;
      for (const ev of calendarEvents) {
        if (!ev.notifyOnDay) continue;
        if (!notificationsEnabled && !ev.notifyEvenWhenPaused) continue;
        const isDue =
          ev.date === ist.dateStr || (ev.repeatYearly && ev.date.slice(5) === ist.monthDay);
        if (!isDue) continue;

        const key = `event_${ev.id}`;
        if (sentToday[key]) continue;

        let dueNow = false;
        if (ev.time && /^\d{2}:\d{2}$/.test(ev.time)) {
          const [hStr, mStr] = ev.time.split(':');
          const evMinutes = Number(hStr) * 60 + Number(mStr);
          dueNow = nowMinutes >= evMinutes - 60 && nowMinutes <= evMinutes + 45;
        } else {
          dueNow = hours >= 8;
        }

        if (dueNow) {
          markSent(key);
          const timeLabel = formatEventTime(ev.time);
          const body = [timeLabel ? `At ${timeLabel}` : 'Today', ev.notes || null]
            .filter(Boolean)
            .join(' — ');
          sendLocalNotification(
            `${ev.emoji} ${ev.category}: ${ev.title}`,
            body || "Don't forget today's occasion!"
          );
        }
      }

      if (!notificationsEnabled) return;

      if (userRole === 'vansh') {
        if (hours >= 22 && !sentToday['calendar_vansh']) {
          markSent('calendar_vansh');
          const body = getRotatedMessage(CALENDAR_POOLS_VANSH);
          sendLocalNotification('🗓️ Calendar Reminder', body);
        }
        return;
      }

      if (userRole === 'pakhi') {
        const todaysClasses = timetableSlots.filter(
          (s) => s.day === dayName && (s.type === 'Class' || (!s.type && s.courseCode))
        );
        const morningSlot = todaysClasses.find((s) => ['1', '2', '3', '4'].includes(String(s.period)));
        const labSlot = todaysClasses.find(
          (s) =>
            String(s.period) === '6-9' ||
            (s.notes || '').toLowerCase().includes('lab') ||
            (s.title || '').toLowerCase().includes('lab') ||
            (s.courseCode || '').toUpperCase().endsWith('L')
        );

        if (hours >= 9 && hours < 13 && !sentToday['class_pakhi'] && morningSlot) {
          markSent('class_pakhi');
          const subject = morningSlot.title
            ? `${morningSlot.courseCode || ''} (${morningSlot.title})`.trim()
            : morningSlot.courseCode || 'Class';
          const room = morningSlot.room || 'JM 103';
          const body = getRotatedMessage(CLASS_POOLS_PAKHI, { subject, room });
          sendLocalNotification('📚 Class Time!', body);
        }

        if (hours >= 14 && hours < 17 && !sentToday['lab_pakhi'] && labSlot) {
          markSent('lab_pakhi');
          const lab = labSlot.title
            ? `${labSlot.courseCode || ''} (${labSlot.title})`.trim()
            : labSlot.courseCode || 'In Silico Lab-II';
          const room = labSlot.room || 'JM L-103';
          const body = getRotatedMessage(LAB_POOLS_PAKHI, { lab, room });
          sendLocalNotification('🔬 Lab Session Starting!', body);
        }

        if (hours >= 18 && hours < 20 && !sentToday['lab_finished_pakhi'] && labSlot) {
          markSent('lab_finished_pakhi');
          const body = getRotatedMessage(LAB_FINISHED_POOLS_PAKHI);
          sendLocalNotification('🥰 Lab is Over!', body);
        }

        const isTalkTime = (hours === 20 && minutes >= 30) || hours === 21;
        if (isTalkTime && !sentToday['talk_pakhi']) {
          markSent('talk_pakhi');
          const body = getRotatedMessage(TALK_POOLS_PAKHI);
          sendLocalNotification('☎️ Talk Time!', body);
        }

        const isDiaryTime = (hours === 21 && minutes >= 30) || hours >= 22;
        if (isDiaryTime && !sentToday['diary_pakhi']) {
          if (['Wednesday', 'Saturday', 'Monday'].includes(dayName)) {
            markSent('diary_pakhi');
            const body = getRotatedMessage(DIARY_POOLS_PAKHI);
            sendLocalNotification('📖 Diary Reminder', body);
          }
        }

        if (hours >= 22 && !sentToday['calendar_pakhi']) {
          markSent('calendar_pakhi');
          const body = getRotatedMessage(CALENDAR_POOLS_PAKHI);
          sendLocalNotification('🗓️ Calendar Reminder', body);
        }
      }
    };

    checkAndTriggerSchedule();
    const interval = setInterval(checkAndTriggerSchedule, 30000);
    return () => clearInterval(interval);
  }, [userRole, notificationsEnabled, timetableSlots, calendarEvents]);

  if (!inAppAlert) return null;

  return (
    <aside
      aria-label="In-App Notification"
      className="fixed top-3 left-3 right-3 z-[99999] max-w-md mx-auto bg-gradient-to-r from-pink-600 via-rose-500 to-pink-500 text-white p-3.5 rounded-2xl shadow-2xl border border-white/25 flex items-start gap-3 animate-in slide-in-from-top-4 duration-300 backdrop-blur-sm"
    >
      <span className="text-2xl flex-shrink-0">💌</span>
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between">
          <h4 className="text-[11px] font-bold uppercase tracking-wider text-pink-100 font-sans">
            {inAppAlert.title}
          </h4>
          <span className="text-[10px] text-pink-200">Just now</span>
        </div>
        <p className="text-xs font-medium text-white mt-0.5 leading-snug">
          {inAppAlert.body}
        </p>
      </div>
      <button
        onClick={() => setInAppAlert(null)}
        className="text-pink-200 hover:text-white text-xs font-bold p-1 transition-colors"
        aria-label="Close notification banner"
      >
        ✕
      </button>
    </aside>
  );
}
