export type EventCategory = 'Occasion' | 'Exam' | 'Date' | 'Reminder';

export interface ParsedCalendarEvent {
  title: string;
  date: string; // YYYY-MM-DD
  time: string | null; // HH:mm (24h) or null
  category: EventCategory;
  emoji: string;
  notes: string;
  repeatYearly: boolean;
}

const VALID_CATEGORIES: EventCategory[] = ['Occasion', 'Exam', 'Date', 'Reminder'];

const CATEGORY_DEFAULT_EMOJI: Record<EventCategory, string> = {
  Occasion: '🎉',
  Exam: '📝',
  Date: '💕',
  Reminder: '⏰',
};

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Computes IST (Asia/Kolkata, UTC+05:30) date/time components deterministically.
 */
export function getIstDateInfo(now: Date = new Date()): {
  dateStr: string;
  monthDay: string;
  hours: number;
  minutes: number;
  weekday: string;
} {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  const hours = ist.getUTCHours();
  const minutes = ist.getUTCMinutes();
  const weekday = WEEKDAYS[ist.getUTCDay()];

  return {
    dateStr: `${year}-${month}-${day}`,
    monthDay: `${month}-${day}`,
    hours,
    minutes,
    weekday,
  };
}

/**
 * Computes next occurrence date and days remaining relative to `todayStr` (YYYY-MM-DD).
 */
export function computeEventOccurrence(
  eventDateStr: string,
  repeatYearly: boolean,
  todayStr: string
): { nextDateStr: string; daysAway: number } {
  let targetDateStr = eventDateStr;

  if (repeatYearly && /^\d{4}-\d{2}-\d{2}$/.test(eventDateStr) && /^\d{4}-\d{2}-\d{2}$/.test(todayStr)) {
    const todayYear = Number(todayStr.slice(0, 4));
    const mmdd = eventDateStr.slice(5);
    const thisYearCandidate = `${todayYear}-${mmdd}`;
    targetDateStr = thisYearCandidate >= todayStr ? thisYearCandidate : `${todayYear + 1}-${mmdd}`;
  }

  const targetMs = Date.parse(`${targetDateStr}T00:00:00Z`);
  const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
  const daysAway = Math.round((targetMs - todayMs) / (24 * 60 * 60 * 1000));

  return { nextDateStr: targetDateStr, daysAway };
}

/**
 * Formats an event's "HH:mm" (24h) string to "9:00 AM".
 */
export function formatEventTime(time: string | null | undefined): string | null {
  if (!time || !/^\d{2}:\d{2}$/.test(time)) return null;
  const [hStr, mStr] = time.split(':');
  const h = Number(hStr);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mStr} ${period}`;
}

/**
 * Sanitizes a Gemini JSON response into a safe, validated ParsedCalendarEvent.
 */
export function sanitizeParsedEvent(
  rawText: string,
  fallbackDateStr: string
): { success: boolean; data?: ParsedCalendarEvent; error?: string } {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    return { success: false, error: 'Could not understand the event text. Please try again or fill manually.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { success: false, error: 'Invalid AI response format.' };
  }

  const title = typeof parsed.title === 'string' ? parsed.title.trim().slice(0, 120) : '';
  if (!title) {
    return { success: false, error: 'Could not find an event title. Try adding what the event is.' };
  }

  const rawDate = typeof parsed.date === 'string' ? parsed.date.trim() : '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : fallbackDateStr;

  const rawTime = typeof parsed.time === 'string' ? parsed.time.trim() : '';
  const time = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : null;

  const rawCategory = typeof parsed.category === 'string' ? parsed.category.trim() : '';
  const matchedCat = VALID_CATEGORIES.find((c) => c.toLowerCase() === rawCategory.toLowerCase());
  const category: EventCategory = matchedCat || 'Occasion';

  const rawEmoji = typeof parsed.emoji === 'string' ? parsed.emoji.trim() : '';
  const emoji = rawEmoji ? Array.from(rawEmoji).slice(0, 2).join('') : CATEGORY_DEFAULT_EMOJI[category];

  const notes = typeof parsed.notes === 'string' ? parsed.notes.trim().slice(0, 300) : '';
  const repeatYearly = Boolean(parsed.repeatYearly);

  return {
    success: true,
    data: {
      title,
      date,
      time,
      category,
      emoji,
      notes,
      repeatYearly,
    },
  };
}
