import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import {
  ensureAppSettingTable,
  ensureCalendarEventTable,
  ensureDiaryExtensionTables,
  ensurePushTables,
} from '@/lib/app-setting';
import { getIstDateInfo, formatEventTime } from '@/lib/calendar-events';
import { sendWebPush } from '@/lib/web-push';
import {
  CALENDAR_POOLS_PAKHI,
  CALENDAR_POOLS_VANSH,
  CLASS_POOLS_PAKHI,
  DIARY_POOLS_PAKHI,
  LAB_FINISHED_POOLS_PAKHI,
  LAB_POOLS_PAKHI,
  TALK_POOLS_PAKHI,
  getRotatedMessage,
} from '@/lib/notification-pools';

export const dynamic = 'force-dynamic';

function isAuthorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  const authHeader = req.headers.get('authorization');
  if (authHeader === `Bearer ${secret}`) return true;

  const querySecret = req.nextUrl.searchParams.get('secret');
  return querySecret === secret;
}

async function claimDispatchSlot(key: string): Promise<boolean> {
  const existing = await prisma.pushDispatchLog.findUnique({ where: { key } });
  if (existing) return false;

  try {
    await prisma.pushDispatchLog.create({ data: { key } });
    return true;
  } catch {
    return false;
  }
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await Promise.all([
      ensureAppSettingTable(),
      ensureCalendarEventTable(),
      ensureDiaryExtensionTables(),
      ensurePushTables(),
    ]);

    const ist = getIstDateInfo();
    const nowMinutes = ist.hours * 60 + ist.minutes;

    const setting = await prisma.appSetting.findUnique({
      where: { key: 'notifications_enabled' },
    });
    const notificationsEnabled = setting ? setting.value !== 'false' : true;

    let sentEvents = 0;
    let sentScheduled = 0;
    let sentCapsules = 0;

    // 1. Check Calendar Events due today (including yearly recurring events)
    const allEvents = await prisma.calendarEvent.findMany({
      where: { notifyOnDay: true },
    });

    for (const ev of allEvents) {
      const isDueToday =
        ev.date === ist.dateStr || (ev.repeatYearly && ev.date.slice(5) === ist.monthDay);

      if (!isDueToday) continue;
      if (ev.lastNotifiedDate === ist.dateStr) continue;
      if (!notificationsEnabled && !ev.notifyEvenWhenPaused) continue;

      let withinWindow = false;
      if (ev.time && /^\d{2}:\d{2}$/.test(ev.time)) {
        const [hStr, mStr] = ev.time.split(':');
        const evMinutes = Number(hStr) * 60 + Number(mStr);
        withinWindow = nowMinutes >= evMinutes - 60 && nowMinutes <= evMinutes + 45;
      } else {
        withinWindow = ist.hours >= 8;
      }

      if (!withinWindow) continue;

      const timeLabel = formatEventTime(ev.time);
      const bodyParts = [
        timeLabel ? `At ${timeLabel}` : 'Today',
        ev.notes ? ev.notes : null,
      ].filter(Boolean);

      const res = await sendWebPush({
        payload: {
          title: `${ev.emoji} ${ev.category}: ${ev.title}`,
          body: bodyParts.join(' — ') || "Don't forget today's occasion!",
          url: '/calendar',
          tag: `event-day-${ev.id}-${ist.dateStr}`,
        },
      });

      if (res.sent > 0 || res.configured) {
        await prisma.calendarEvent.update({
          where: { id: ev.id },
          data: { lastNotifiedDate: ist.dateStr },
        });
        sentEvents += res.sent;
      }
    }

    // 2. Check Daily / Timetable Alerts when Vansh's global switch is ON
    if (notificationsEnabled) {
      const users = await prisma.user.findMany({
        select: { id: true, username: true, email: true, displayName: true },
      });

      const vanshUser = users.find((u) =>
        `${u.username} ${u.email} ${u.displayName}`.toLowerCase().includes('vansh')
      );
      const pakhiUser = users.find((u) => u.id !== vanshUser?.id);

      if (pakhiUser) {
        const todaysClasses = await prisma.timetableSlot.findMany({
          where: {
            day: ist.weekday,
            OR: [{ type: 'Class' }, { courseCode: { not: null } }],
          },
          orderBy: { id: 'asc' },
        });

        const morningSlot = todaysClasses.find((s) =>
          ['1', '2', '3', '4'].includes(String(s.period))
        );
        const labSlot = todaysClasses.find(
          (s) =>
            String(s.period) === '6-9' ||
            (s.notes || '').toLowerCase().includes('lab') ||
            (s.title || '').toLowerCase().includes('lab') ||
            (s.courseCode || '').toUpperCase().endsWith('L')
        );

        // Morning class (8:45 AM - 10:30 AM IST)
        if (morningSlot && nowMinutes >= 8 * 60 + 45 && nowMinutes < 10 * 60 + 30) {
          if (await claimDispatchSlot(`sched:pakhi:${ist.dateStr}:class`)) {
            const subject = morningSlot.title
              ? `${morningSlot.courseCode || ''} (${morningSlot.title})`.trim()
              : morningSlot.courseCode || 'Class';
            const room = morningSlot.room || 'JM 103';
            const r = await sendWebPush({
              targetUserId: pakhiUser.id,
              payload: {
                title: '📚 Class Time!',
                body: getRotatedMessage(CLASS_POOLS_PAKHI, { subject, room }),
                url: '/timetable',
                tag: `class-${ist.dateStr}`,
              },
            });
            sentScheduled += r.sent;
          }
        }

        // Lab start (1:50 PM - 3:00 PM IST)
        if (labSlot && nowMinutes >= 13 * 60 + 50 && nowMinutes < 15 * 60) {
          if (await claimDispatchSlot(`sched:pakhi:${ist.dateStr}:lab_start`)) {
            const lab = labSlot.title
              ? `${labSlot.courseCode || ''} (${labSlot.title})`.trim()
              : labSlot.courseCode || 'In Silico Lab-II';
            const room = labSlot.room || 'JM L-103';
            const r = await sendWebPush({
              targetUserId: pakhiUser.id,
              payload: {
                title: '🔬 Lab Session Starting!',
                body: getRotatedMessage(LAB_POOLS_PAKHI, { lab, room }),
                url: '/timetable',
                tag: `lab-start-${ist.dateStr}`,
              },
            });
            sentScheduled += r.sent;
          }
        }

        // Lab finished (6:00 PM - 7:00 PM IST)
        if (labSlot && nowMinutes >= 18 * 60 && nowMinutes < 19 * 60) {
          if (await claimDispatchSlot(`sched:pakhi:${ist.dateStr}:lab_over`)) {
            const r = await sendWebPush({
              targetUserId: pakhiUser.id,
              payload: {
                title: '🥰 Lab is Over!',
                body: getRotatedMessage(LAB_FINISHED_POOLS_PAKHI),
                url: '/home',
                tag: `lab-over-${ist.dateStr}`,
              },
            });
            sentScheduled += r.sent;
          }
        }

        // Talk time (8:30 PM - 9:30 PM IST)
        if (nowMinutes >= 20 * 60 + 30 && nowMinutes < 21 * 60 + 30) {
          if (await claimDispatchSlot(`sched:pakhi:${ist.dateStr}:talk`)) {
            const r = await sendWebPush({
              targetUserId: pakhiUser.id,
              payload: {
                title: '☎️ Talk Time!',
                body: getRotatedMessage(TALK_POOLS_PAKHI),
                url: '/home',
                tag: `talk-${ist.dateStr}`,
              },
            });
            sentScheduled += r.sent;
          }
        }

        // Diary reminder (Wed, Sat, Mon 9:30 PM - 10:30 PM IST)
        if (
          ['Wednesday', 'Saturday', 'Monday'].includes(ist.weekday) &&
          nowMinutes >= 21 * 60 + 30 &&
          nowMinutes < 22 * 60 + 30
        ) {
          if (await claimDispatchSlot(`sched:pakhi:${ist.dateStr}:diary`)) {
            const r = await sendWebPush({
              targetUserId: pakhiUser.id,
              payload: {
                title: '📖 Diary Reminder',
                body: getRotatedMessage(DIARY_POOLS_PAKHI),
                url: '/diary',
                tag: `diary-${ist.dateStr}`,
              },
            });
            sentScheduled += r.sent;
          }
        }

        // Calendar reminder (10:00 PM - 11:00 PM IST)
        if (nowMinutes >= 22 * 60 && nowMinutes < 23 * 60) {
          if (await claimDispatchSlot(`sched:pakhi:${ist.dateStr}:calendar`)) {
            const r = await sendWebPush({
              targetUserId: pakhiUser.id,
              payload: {
                title: '🗓️ Calendar Reminder',
                body: getRotatedMessage(CALENDAR_POOLS_PAKHI),
                url: '/calendar',
                tag: `calendar-pakhi-${ist.dateStr}`,
              },
            });
            sentScheduled += r.sent;
          }
        }
      }

      if (vanshUser && nowMinutes >= 22 * 60 && nowMinutes < 23 * 60) {
        if (await claimDispatchSlot(`sched:vansh:${ist.dateStr}:calendar`)) {
          const r = await sendWebPush({
            targetUserId: vanshUser.id,
            payload: {
              title: '🗓️ Calendar Reminder',
              body: getRotatedMessage(CALENDAR_POOLS_VANSH),
              url: '/calendar',
              tag: `calendar-vansh-${ist.dateStr}`,
            },
          });
          sentScheduled += r.sent;
        }
      }

      // 3. Time Capsule Unlock notifications (once per capsule at >= 8:00 AM IST)
      if (ist.hours >= 8) {
        const dueCapsules = await prisma.diaryTimeCapsule.findMany({
          where: {
            unlockDate: { lte: ist.dateStr },
            notifiedDate: null,
          },
          include: {
            entry: {
              include: {
                user: { select: { displayName: true } },
              },
            },
          },
        });

        for (const capsule of dueCapsules) {
          const senderName = capsule.entry.user?.displayName || 'Your partner';
          const titleText = capsule.entry.title
            ? `"${capsule.entry.title}" is now open!`
            : `A sealed letter from ${senderName} just unlocked!`;
          const r = await sendWebPush({
            excludeUserId: capsule.entry.userId,
            payload: {
              title: '💌 Time Capsule Unlocked!',
              body: `${senderName}: ${titleText}`,
              url: `/diary/${capsule.entryId}?readonly=true`,
              tag: `capsule-${capsule.entryId}`,
            },
          });
          sentCapsules += r.sent;
          await prisma.diaryTimeCapsule.update({
            where: { id: capsule.id },
            data: { notifiedDate: ist.dateStr },
          });
        }
      }
    }

    return NextResponse.json({
      ok: true,
      ist,
      notificationsEnabled,
      sentEvents,
      sentScheduled,
      sentCapsules,
    });
  } catch (error) {
    console.error('Cron notifications error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
