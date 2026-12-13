'use server';

import { revalidatePath } from 'next/cache';
import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ensureCalendarEventTable } from '@/lib/app-setting';
import {
  getIstDateInfo,
  sanitizeParsedEvent,
  fallbackParseHinglishEvent,
  formatEventTime,
  type EventCategory,
  type ParsedCalendarEvent,
} from '@/lib/calendar-events';
import { sendWebPush } from '@/lib/web-push';

export interface CalendarEventItem {
  id: number;
  title: string;
  date: string;
  time: string | null;
  category: EventCategory;
  emoji: string;
  notes: string;
  repeatYearly: boolean;
  notifyOnDay: boolean;
  notifyEvenWhenPaused: boolean;
  createdBy: { id: number; displayName: string } | null;
}

export async function getCalendarEvents(): Promise<{
  success: boolean;
  data?: CalendarEventItem[];
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureCalendarEventTable();
    const rows = await prisma.calendarEvent.findMany({
      include: { createdBy: { select: { id: true, displayName: true } } },
      orderBy: [{ date: 'asc' }, { time: 'asc' }, { id: 'asc' }],
    });

    return {
      success: true,
      data: rows.map((r) => ({
        id: r.id,
        title: r.title,
        date: r.date,
        time: r.time,
        category: (r.category as EventCategory) || 'Occasion',
        emoji: r.emoji,
        notes: r.notes,
        repeatYearly: r.repeatYearly,
        notifyOnDay: r.notifyOnDay,
        notifyEvenWhenPaused: r.notifyEvenWhenPaused,
        createdBy: r.createdBy,
      })),
    };
  } catch (error) {
    console.error('Failed to load calendar events:', error);
    return { success: false, error: 'Unable to load events.' };
  }
}

/**
 * Loads annotations for the requested month + all events + currentUserId in one round-trip.
 */
export async function getCalendarBundle(
  month: number,
  year: number
): Promise<{
  success: boolean;
  currentUserId?: number;
  annotations?: Array<{
    id: number;
    date: string;
    completed: boolean;
    emojis: string;
    note: string;
    user: { id: number; displayName: string } | null;
    createdAt: string;
    updatedAt: string;
  }>;
  events?: CalendarEventItem[];
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureCalendarEventTable();

    const lastDay = new Date(year, month, 0).getDate();
    const startDate = new Date(`${year}-${String(month).padStart(2, '0')}-01T00:00:00.000Z`);
    const endDate = new Date(`${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}T23:59:59.999Z`);

    const [annotationRows, eventRows] = await Promise.all([
      prisma.calendarAnnotation.findMany({
        where: { date: { gte: startDate, lte: endDate } },
        include: { user: { select: { id: true, displayName: true } } },
        orderBy: { date: 'asc' },
      }),
      prisma.calendarEvent.findMany({
        include: { createdBy: { select: { id: true, displayName: true } } },
        orderBy: [{ date: 'asc' }, { time: 'asc' }, { id: 'asc' }],
      }),
    ]);

    return {
      success: true,
      currentUserId: user.id,
      annotations: annotationRows.map((a) => ({
        id: a.id,
        date: a.date.toISOString().split('T')[0],
        completed: a.completed,
        emojis: a.emojis,
        note: a.note,
        user: a.user ? { id: a.user.id, displayName: a.user.displayName } : null,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.updatedAt.toISOString(),
      })),
      events: eventRows.map((r) => ({
        id: r.id,
        title: r.title,
        date: r.date,
        time: r.time,
        category: (r.category as EventCategory) || 'Occasion',
        emoji: r.emoji,
        notes: r.notes,
        repeatYearly: r.repeatYearly,
        notifyOnDay: r.notifyOnDay,
        notifyEvenWhenPaused: r.notifyEvenWhenPaused,
        createdBy: r.createdBy,
      })),
    };
  } catch (error) {
    console.error('Failed to load calendar bundle:', error);
    return { success: false, error: 'Unable to load calendar data.' };
  }
}

export async function createCalendarEvent(input: {
  title: string;
  date: string;
  time?: string | null;
  category: EventCategory;
  emoji?: string;
  notes?: string;
  repeatYearly?: boolean;
  notifyOnDay?: boolean;
  notifyEvenWhenPaused?: boolean;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const title = input.title?.trim();
    if (!title) return { success: false, error: 'Event title is required.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date || '')) {
      return { success: false, error: 'Valid event date is required.' };
    }

    const cleanTime = input.time && /^\d{2}:\d{2}$/.test(input.time) ? input.time : null;
    await ensureCalendarEventTable();

    const created = await prisma.calendarEvent.create({
      data: {
        title: title.slice(0, 120),
        date: input.date,
        time: cleanTime,
        category: input.category || 'Occasion',
        emoji: (input.emoji || '🎉').slice(0, 4),
        notes: (input.notes || '').trim().slice(0, 300),
        repeatYearly: Boolean(input.repeatYearly),
        notifyOnDay: input.notifyOnDay !== false,
        notifyEvenWhenPaused: input.notifyEvenWhenPaused !== false,
        createdById: user.id,
      },
    });

    // Notify partner immediately when an event is added (best-effort, non-blocking)
    const timeLabel = formatEventTime(cleanTime);
    await sendWebPush({
      excludeUserId: user.id,
      respectPaused: true,
      timeoutMs: 2500,
      payload: {
        title: `${created.emoji} New ${created.category}: ${created.title}`,
        body: `${user.displayName} added "${created.title}" on ${created.date}${timeLabel ? ` at ${timeLabel}` : ''}.`,
        url: '/calendar',
        tag: `event-new-${created.id}`,
      },
    }).catch(() => {});

    revalidatePath('/calendar');
    return { success: true };
  } catch (error) {
    console.error('Failed to create calendar event:', error);
    return { success: false, error: 'Unable to save event.' };
  }
}

export async function updateCalendarEvent(
  id: number,
  input: {
    title: string;
    date: string;
    time?: string | null;
    category: EventCategory;
    emoji?: string;
    notes?: string;
    repeatYearly?: boolean;
    notifyOnDay?: boolean;
    notifyEvenWhenPaused?: boolean;
  }
): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const title = input.title?.trim();
    if (!title) return { success: false, error: 'Event title is required.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date || '')) {
      return { success: false, error: 'Valid event date is required.' };
    }

    await ensureCalendarEventTable();
    await prisma.calendarEvent.update({
      where: { id },
      data: {
        title: title.slice(0, 120),
        date: input.date,
        time: input.time && /^\d{2}:\d{2}$/.test(input.time) ? input.time : null,
        category: input.category || 'Occasion',
        emoji: (input.emoji || '🎉').slice(0, 4),
        notes: (input.notes || '').trim().slice(0, 300),
        repeatYearly: Boolean(input.repeatYearly),
        notifyOnDay: input.notifyOnDay !== false,
        notifyEvenWhenPaused: input.notifyEvenWhenPaused !== false,
        lastNotifiedDate: null,
      },
    });

    revalidatePath('/calendar');
    return { success: true };
  } catch (error) {
    console.error('Failed to update calendar event:', error);
    return { success: false, error: 'Unable to update event.' };
  }
}

export async function deleteCalendarEvent(id: number): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureCalendarEventTable();
    await prisma.calendarEvent.delete({ where: { id } });

    revalidatePath('/calendar');
    return { success: true };
  } catch (error) {
    console.error('Failed to delete calendar event:', error);
    return { success: false, error: 'Unable to delete event.' };
  }
}

/**
 * Uses Gemini Flash to parse Hinglish or English text into structured Calendar Event fields.
 */
const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];

/**
 * Uses Gemini (multi-model with timeout) to parse a natural English or Hinglish event description,
 * falling back to the built-in Hinglish parser if Gemini is unavailable or rate-limited.
 */
export async function parseEventWithGemini(text: string): Promise<{
  success: boolean;
  data?: ParsedCalendarEvent;
  notice?: string;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const input = text?.trim();
    if (!input) return { success: false, error: 'Type an event in English or Hinglish first.' };

    const ist = getIstDateInfo();
    const apiKey = process.env.GEMINI_API_KEY?.trim();

    if (!apiKey) {
      return {
        success: true,
        data: fallbackParseHinglishEvent(input, ist.dateStr),
        notice: 'Filled with quick Hinglish parser (no GEMINI_API_KEY set).',
      };
    }

    const prompt = `You are a calendar event parser for a couple app (English + Hinglish).
Today in IST (Asia/Kolkata) is ${ist.dateStr} (${ist.weekday}).
Convert the user's text into ONLY a valid JSON object (no markdown):
{
  "title": "short clear event title",
  "date": "YYYY-MM-DD",
  "time": "HH:mm" or null (24-hour format; e.g. subah 9 baje -> "09:00", shaam 6 baje -> "18:00"),
  "category": "Exam" | "Occasion" | "Date" | "Reminder",
  "emoji": "single relevant emoji like 📝, 🎂, 💕, ✈️, ⏰",
  "notes": "any extra room/details or empty string",
  "repeatYearly": boolean (true for birthdays/anniversaries, else false)
}
Rules:
- "aaj" = ${ist.dateStr}, "kal" = tomorrow, "parso" = day after tomorrow.
- If year is omitted, pick the upcoming occurrence on or after ${ist.dateStr}.
User text: ${JSON.stringify(input)}`;

    let lastStatus = '';

    for (const model of GEMINI_MODELS) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5500);

        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 600,
              responseMimeType: 'application/json',
            },
          }),
        }).finally(() => clearTimeout(timer));

        if (!response.ok) {
          lastStatus = `${model}: ${response.status}`;
          console.warn('Gemini Magic Fill HTTP error:', lastStatus);
          continue;
        }

        const payload = (await response.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const rawText = payload?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        if (!rawText) {
          lastStatus = `${model}: empty`;
          continue;
        }

        const parsed = sanitizeParsedEvent(rawText, ist.dateStr);
        if (parsed.success && parsed.data) {
          return parsed;
        }
        lastStatus = `${model}: parse error`;
      } catch (err) {
        lastStatus = `${model}: ${err instanceof Error ? err.name : 'network error'}`;
      }
    }

    // Automatic built-in Hinglish/English fallback so Magic Fill never leaves the user blocked
    return {
      success: true,
      data: fallbackParseHinglishEvent(input, ist.dateStr),
      notice: `Quick-filled with built-in parser (${lastStatus || 'AI unavailable'}). Check & adjust if needed!`,
    };
  } catch (error) {
    console.error('Gemini event parse failed:', error);
    const ist = getIstDateInfo();
    return {
      success: true,
      data: fallbackParseHinglishEvent(text.trim(), ist.dateStr),
      notice: 'Quick-filled with built-in parser. Check & adjust if needed!',
    };
  }
}
