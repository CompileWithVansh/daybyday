'use client';

import { useEffect, useState } from 'react';
import { getProfile } from '@/actions/auth.actions';
import { getNotificationsEnabled } from '@/actions/notification.actions';
import { getTimetable } from '@/actions/timetable.actions';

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
};

// Helper function to send notifications (both system notification & in-app banner)
export async function sendLocalNotification(title: string, body: string): Promise<boolean> {
  // 1. Dispatch custom event for in-app alert banner
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('daybyday-inapp-notification', {
        detail: { title, body, timestamp: Date.now() },
      })
    );
  }

  if (typeof window === 'undefined' || !('Notification' in window)) return false;

  if (Notification.permission === 'granted') {
    // 2. Try Service Worker showNotification (crucial for Chrome on Android / mobile PWAs)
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

    // 4. Fallback to desktop window Notification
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

  Notification.requestPermission().then((permission) => {
    if (callback) {
      callback(permission === 'granted');
    }
  });
}

// ==========================
// CALENDAR POOLS - VANSH
// ==========================
export const CALENDAR_POOLS_VANSH = [
  "One little box left... future us will thank you. ❤️",
  "Today's almost over. Don't forget our tiny tradition. 🗓️💕",
  "Before you disappear... tap today's calendar. 😉",
  "A completed calendar looks almost as cute as us. 🌸",
  "One tap, one memory, one more day closer. 🥹❤️",
  "Today's square is waiting for your touch. ✨",
  "Don't let today leave without a tiny memory. 💕",
  "One checkmark today, countless memories tomorrow. ❤️",
  "Keep our little streak alive. 🗓️",
  "Every completed day tells our story. 🥰",
  "Just one tap before bedtime. 🌙",
  "Another day, another memory worth keeping. 💖",
  "Make today's box feel loved too. 🌸",
  "Tiny traditions become beautiful memories. ✨",
  "Goodnight starts after one little check. 😊",
  "One more page added to our journey. ❤️",
  "Leave a little smile on today's date. 🥹",
  "The calendar misses you today. 😉",
  "Complete today with one final tap. 💕",
  "Every day counts when it's part of our story. ❤️"
];

// ==========================
// CALENDAR POOLS - PAKHI
// ==========================
export const CALENDAR_POOLS_PAKHI = [
  "Princess, don't forget today's calendar... I want every day with you counted. 💖",
  "One more box checked means one day closer to another hug. 🥹",
  "Before sleeping, leave today's little heart on the calendar for us. ❤️",
  "Our countdown misses your touch... mark today. 🌸",
  "Complete today's box, pretty girl. Future us is waiting. ✨",
  "Today's memory deserves its place. 🗓️",
  "One tiny tap. One unforgettable day. 💕",
  "Don't leave today's square feeling lonely. 🥺",
  "Every checked day is another page in our story. ❤️",
  "Today's box is waiting for you. 😊",
  "A little heart looks good on today's date. 💖",
  "Our countdown grows prettier because of you. 🌸",
  "Mark today with love before sleeping. 😴",
  "Let's keep our little tradition alive. ❤️",
  "Another day, another memory together. 🥹",
  "Every calendar square hides a smile. 😊",
  "Today's emoji is still waiting for you. ✨",
  "Fill today's square with happiness. 💕",
  "One more day complete. One more reason to smile. ❤️",
  "Don't forget today's tiny celebration. 🎉"
];

// ==========================
// CLASS POOLS
// ==========================
export const CLASS_POOLS_PAKHI = [
  "Go make {subject} jealous of how pretty you look today. 😉💕 (Room {room})",
  "Class time! {subject} in {room}. Learn well... I'll be waiting to hear all about it. ❤️",
  "Don't let {subject} steal all your attention. Save some for me. 🥺 (Room {room})",
  "Time for {subject}! Be the cutest student in Room {room}. 🌸",
  "Your classroom is lucky to have you today. 💖",
  "Ace {subject} like the queen you are. 👑",
  "Go collect knowledge... and come back to me. ❤️",
  "Make today's lecture proud. You're going to shine. ✨",
  "Your smile will outscore every lecture today. 😊",
  "One class closer to coming back and talking to me. 🥹",
  "Best of luck in {subject}! I'm already proud of you. 💕",
  "Don't forget to eat after class too. ❤️",
  "Go conquer Room {room}. 💪",
  "Learn something cool and tell me later. ☺️",
  "You're smarter than you think. Go prove it! 🌸",
  "Another lecture, another chance to impress everyone. 💖",
  "Focus now... I'll steal your attention later. 😉",
  "Class first, boyfriend later... I'll wait. ❤️",
  "Give your best in {subject}. You always amaze me. 🥰",
  "Go shine, pretty girl. 🌟"
];

// ==========================
// LAB POOLS
// ==========================
export const LAB_POOLS_PAKHI = [
  "Good luck in {lab}! Don't flirt with the bugs, they're not as cute as me. 😂❤️ (Room {room})",
  "{lab} is waiting in {room}. Show them who's the smartest and prettiest. 💕",
  "Lab time! Break the code, not your patience. I'll be cheering for you. 🥹",
  "Go ace {lab}. I'll be waiting for my post-lab stories. 🌸",
  "Debug everything except our love story. ❤️",
  "Good luck, engineer. You've got this. 💪",
  "Go make the compiler happy today. 😄",
  "Even bugs can't stop someone as amazing as you. 💖",
  "Lab first, cuddles later. 🥰",
  "Take a deep breath... you'll do great. ❤️",
  "May your code compile on the first try. 🤞",
  "If the code doesn't work, you're still my favorite. 💕",
  "One experiment closer to success. ✨",
  "Go show everyone how brilliant you are. 🌟",
  "The lab is lucky to have you today. 💖",
  "Hope today's practical goes smoother than expected. ☺️",
  "Room {room} is about to witness greatness. 😉",
  "You've survived tougher bugs than this. ❤️",
  "I'll be waiting for the success story afterward. 🥹",
  "Good luck! Don't forget to smile. 🌸"
];

// ==========================
// LAB FINISHED
// ==========================
export const LAB_FINISHED_POOLS_PAKHI = [
  "Yayy! You're free now... does that mean I get your attention? 🥹❤️",
  "Mission survived. Reward: one call with your favorite person. ☎️💕",
  "College is over. Now it's my turn to steal your time. 😉",
  "You made it! Come tell me how your day went, pretty girl. 🌸",
  "Lab defeated. Boyfriend unlocked. ❤️",
  "Finally free! Guess who missed you all afternoon? 🥺",
  "Time to replace assignments with conversations. 💕",
  "The hardest part is over. The best part starts now. ❤️",
  "Your favorite human is available now. 😉",
  "Freedom looks good on you. 🌸",
  "Good job today! I'm proud of you. ❤️",
  "Go grab some water... then come talk to me. 🥹",
  "You survived another day of college. 💖",
  "Welcome back, genius. 😊",
  "I officially claim your free time now. 😌",
  "Today's classes are over. Missing you isn't. ❤️",
  "You've earned a break... and a hug. 🤗",
  "Smile! Your day just got better. 💕",
  "I hope your first free notification is from me. 🥹",
  "Congratulations! You've unlocked boyfriend mode. ❤️"
];

// ==========================
// TALK POOLS
// ==========================
export const TALK_POOLS_PAKHI = [
  "📞 Your boyfriend has been staring at his phone... coincidence? ❤️",
  "I prescribe one phone call immediately. Side effects include smiling. 😉",
  "Come here, I miss your voice more than I'll admit. 🥺💕",
  "Emergency! Someone loves you and wants to hear you. ☎️❤️",
  "It's our favorite time of the day... you, me, and endless talking. 🌙💕",
  "My day isn't complete until I hear your voice. ❤️",
  "Breaking News: Vansh is officially missing you again. 🥹",
  "One call. Unlimited smiles. Deal? ☺️",
  "Guess who's waiting? (Hint: It's always me.) 💖",
  "Your voice > every playlist on my phone. 🎧❤️",
  "Stop making me miss you and just call already. 😤💕",
  "I saved today's best smile for when you pick up. 😊",
  "I don't need goodnight yet... I need your voice first. 🌙",
  "This notification is basically me asking for your attention. 🥺",
  "Can I borrow five minutes? I promise I'll return them with love. ❤️",
  "Daily reminder: You're my favorite person to talk to. 💕",
  "The phone feels lighter when your name pops up. ☎️",
  "Knock knock... your boyfriend is waiting. 🚪❤️",
  "Every evening is secretly just an excuse to hear you laugh. 🥹",
  "Tap me, then call me. Simple. 😉"
];

// ==========================
// DIARY POOLS
// ==========================
export const DIARY_POOLS_PAKHI = [
  "Write today's favorite memory... I hope I made the list. 🥹❤️",
  "Dear Diary, today someone loved me a little more... hopefully. 💕",
  "Save today's little moments. One day we'll read them together. 📖🌸",
  "Write one happy thing before sleeping... even if it's just 'Vansh annoyed me.' 😂❤️",
  "A few words today become beautiful memories tomorrow. ✨",
  "Today's story deserves at least one page. ❤️",
  "Don't let today's memories disappear. 📖",
  "Future Pakhi will thank present Pakhi for writing today. 💕",
  "Every love story needs a journal. ❤️",
  "Write one sentence. That's enough. 🌸",
  "One smile, one memory, one page. 😊",
  "Capture today's little happiness before it runs away. ✨",
  "Some days become unforgettable because we wrote them down. 💖",
  "Leave a little message for your future self. 🥹",
  "Tiny memories become precious with time. 📖",
  "Today's page is waiting for your handwriting. 💕",
  "Write before your pillow steals all your thoughts. 😴",
  "Today's chapter deserves a happy ending. ❤️",
  "One minute of writing. A lifetime of memories. 🌸",
  "Let's not lose today's beautiful moments. ✨"
];

// Random rotation helper
export function getRotatedMessage(pool: string[], replacements?: Record<string, string>): string {
  const index = Math.floor(Math.random() * pool.length);
  let message = pool[index];

  if (replacements) {
    Object.entries(replacements).forEach(([key, val]) => {
      message = message.replace(new RegExp(`{${key}}`, 'g'), val);
    });
  }
  return message;
}

export default function NotificationManager() {
  const [userRole, setUserRole] = useState<'vansh' | 'pakhi' | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(false);
  const [timetableSlots, setTimetableSlots] = useState<TimetableSlotSummary[]>([]);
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

        const isEnabled = setting.success && setting.enabled;
        setNotificationsEnabled(isEnabled);

        if (isEnabled && role === 'pakhi') {
          getTimetable()
            .then((tt) => {
              if (isMounted && tt.success && tt.data) {
                setTimetableSlots(tt.data);
              }
            })
            .catch(() => {});
        }

        if (isEnabled && 'Notification' in window && Notification.permission === 'default') {
          Notification.requestPermission().catch(() => {});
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

    // Listen for in-app alert events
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

  // Robust Schedule Checker
  useEffect(() => {
    if (!userRole || !notificationsEnabled) return;

    const checkAndTriggerSchedule = () => {
      if (!notificationsEnabled) return;
      const now = new Date();
      const hours = now.getHours();
      const minutes = now.getMinutes();
      const dayName = now.toLocaleDateString('en-US', { weekday: 'long' });
      const todayKey = now.toISOString().split('T')[0];

      // Read sent today record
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

      // ============================================
      // VANSH'S SIDE (User 1) - PRIVACY MODE
      // ============================================
      if (userRole === 'vansh') {
        // 10:00 PM Calendar checklist reminder (between 22:00 and 23:59)
        if (hours >= 22 && !sentToday['calendar_vansh']) {
          markSent('calendar_vansh');
          const body = getRotatedMessage(CALENDAR_POOLS_VANSH);
          sendLocalNotification('🗓️ Calendar Reminder', body);
        }
        return;
      }

      // ============================================
      // PAKHI'S SIDE (User 2) - LIVE TIMETABLE MODE
      // ============================================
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

        // 1. Morning Class Alert (9:00 AM - 1:00 PM window)
        if (hours >= 9 && hours < 13 && !sentToday['class_pakhi'] && morningSlot) {
          markSent('class_pakhi');
          const subject = morningSlot.title
            ? `${morningSlot.courseCode || ''} (${morningSlot.title})`.trim()
            : morningSlot.courseCode || 'Class';
          const room = morningSlot.room || 'JM 103';
          const body = getRotatedMessage(CLASS_POOLS_PAKHI, { subject, room });
          sendLocalNotification('📚 Class Time!', body);
        }

        // 2. Evening Lab Alert (2:00 PM - 5:00 PM window)
        if (hours >= 14 && hours < 17 && !sentToday['lab_pakhi'] && labSlot) {
          markSent('lab_pakhi');
          const lab = labSlot.title
            ? `${labSlot.courseCode || ''} (${labSlot.title})`.trim()
            : labSlot.courseCode || 'In Silico Lab-II';
          const room = labSlot.room || 'JM L-103';
          const body = getRotatedMessage(LAB_POOLS_PAKHI, { lab, room });
          sendLocalNotification('🔬 Lab Session Starting!', body);
        }

        // 3. Evening Lab Completion Alert (6:00 PM - 8:00 PM window)
        if (hours >= 18 && hours < 20 && !sentToday['lab_finished_pakhi'] && labSlot) {
          markSent('lab_finished_pakhi');
          const body = getRotatedMessage(LAB_FINISHED_POOLS_PAKHI);
          sendLocalNotification('🥰 Lab is Over!', body);
        }

        // 4. Talk Reminder (8:30 PM - 10:00 PM window)
        const isTalkTime = (hours === 20 && minutes >= 30) || hours === 21;
        if (isTalkTime && !sentToday['talk_pakhi']) {
          markSent('talk_pakhi');
          const body = getRotatedMessage(TALK_POOLS_PAKHI);
          sendLocalNotification('☎️ Talk Time!', body);
        }

        // 5. Occasional Diary Prompt (9:30 PM - 11:59 PM window on Wed, Sat, Mon)
        const isDiaryTime = (hours === 21 && minutes >= 30) || hours >= 22;
        if (isDiaryTime && !sentToday['diary_pakhi']) {
          if (['Wednesday', 'Saturday', 'Monday'].includes(dayName)) {
            markSent('diary_pakhi');
            const body = getRotatedMessage(DIARY_POOLS_PAKHI);
            sendLocalNotification('📖 Diary Reminder', body);
          }
        }

        // 6. Calendar Checklist (10:00 PM - 11:59 PM window)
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
  }, [userRole, notificationsEnabled, timetableSlots]);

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
