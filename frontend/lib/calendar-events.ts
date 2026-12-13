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
  let cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned.startsWith('{')) {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) cleaned = match[0];
  }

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

function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const HINGLISH_WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0, raviwar: 0, itwar: 0,
  monday: 1, mon: 1, somwar: 1, somvar: 1,
  tuesday: 2, tue: 2, tues: 2, mangalwar: 2, mangal: 2,
  wednesday: 3, wed: 3, budhwar: 3, budh: 3,
  thursday: 4, thu: 4, thurs: 4, guruwar: 4, veerwar: 4, brihaspatiwar: 4,
  friday: 5, fri: 5, shukrawar: 5, shukra: 5,
  saturday: 6, sat: 6, shaniwar: 6, shani: 6,
};

/**
 * Deterministic English + Hinglish event parser used as an instant fallback when Gemini is unavailable or rate-limited.
 */
export function fallbackParseHinglishEvent(input: string, todayStr: string): ParsedCalendarEvent {
  const raw = input.trim();
  const lower = raw.toLowerCase();

  // 1. Resolve date
  let date = todayStr;
  let dateMatched = false;

  const isoMatch = raw.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) {
    date = isoMatch[1];
    dateMatched = true;
  }

  if (!dateMatched) {
    const dmyMatch = raw.match(/\b(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?\b/);
    if (dmyMatch) {
      const dd = Number(dmyMatch[1]);
      const mm = Number(dmyMatch[2]);
      let yyyy = dmyMatch[3] ? Number(dmyMatch[3]) : Number(todayStr.slice(0, 4));
      if (yyyy < 100) yyyy += 2000;
      if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
        let candidate = `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
        if (!dmyMatch[3] && candidate < todayStr) {
          candidate = `${yyyy + 1}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
        }
        date = candidate;
        dateMatched = true;
      }
    }
  }

  if (!dateMatched) {
    const monDay = lower.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/)
      || lower.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/);

    if (monDay) {
      const firstIsNum = /^\d/.test(monDay[1]);
      const dd = Number(firstIsNum ? monDay[1] : monDay[2]);
      const monthName = firstIsNum ? monDay[2] : monDay[1];
      const explicitYear = monDay[3] ? Number(monDay[3]) : null;
      const mm = MONTH_MAP[monthName];
      if (mm && dd >= 1 && dd <= 31) {
        const todayYear = Number(todayStr.slice(0, 4));
        let yyyy = explicitYear || todayYear;
        let candidate = `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
        if (!explicitYear && candidate < todayStr) {
          candidate = `${yyyy + 1}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
        }
        date = candidate;
        dateMatched = true;
      }
    }
  }

  if (!dateMatched) {
    if (/\b(parso|parson|day after tomorrow)\b/.test(lower)) {
      date = addDaysIso(todayStr, 2);
      dateMatched = true;
    } else if (/\b(kal|tomorrow|tmrw)\b/.test(lower)) {
      date = addDaysIso(todayStr, 1);
      dateMatched = true;
    } else if (/\b(aaj|today)\b/.test(lower)) {
      date = todayStr;
      dateMatched = true;
    } else {
      const todayIdx = new Date(`${todayStr}T00:00:00Z`).getUTCDay();
      for (const [word, targetIdx] of Object.entries(HINGLISH_WEEKDAYS)) {
        if (new RegExp(`\\b${word}\\b`).test(lower)) {
          let diff = (targetIdx - todayIdx + 7) % 7;
          if (diff === 0 && /\bnext\b/.test(lower)) diff = 7;
          date = addDaysIso(todayStr, diff);
          dateMatched = true;
          break;
        }
      }
    }
  }

  // 2. Resolve time
  let time: string | null = null;
  const partHintMatch = lower.match(/\b(subah|morning|dopahar|afternoon|shaam|sham|evening|raat|night)\b/);
  const partHint = partHintMatch?.[1] || '';

  const timeRegex = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|baje)?\b/g;
  let timeMatch: RegExpExecArray | null;
  while ((timeMatch = timeRegex.exec(lower)) !== null) {
    const rawH = Number(timeMatch[1]);
    const rawM = timeMatch[2] ? Number(timeMatch[2]) : 0;
    const suffix = timeMatch[3] || '';
    const restAfter = lower.slice(timeMatch.index + timeMatch[0].length);
    const followedByMonth = /^\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(restAfter);
    const hasExplicitMarker = Boolean(timeMatch[2] || suffix);
    const hasTimeHint = hasExplicitMarker || (Boolean(partHint) && !followedByMonth && rawH >= 1 && rawH <= 12);
    if (hasTimeHint && rawH >= 0 && rawH <= 23 && rawM >= 0 && rawM <= 59) {
      let hh = rawH;
      if (suffix === 'pm' && hh < 12) hh += 12;
      else if (suffix === 'am' && hh === 12) hh = 0;
      else if ((!suffix || suffix === 'baje') && hh <= 12) {
        if (['dopahar', 'afternoon', 'shaam', 'sham', 'evening', 'raat', 'night'].includes(partHint) && hh < 12) {
          hh += 12;
        }
      }
      time = `${String(hh).padStart(2, '0')}:${String(rawM).padStart(2, '0')}`;
      break;
    }
  }

  // 3. Category, emoji, repeatYearly
  let category: EventCategory = 'Occasion';
  let emoji = '🎉';
  let repeatYearly = false;

  if (/\b(exam|paper|test|viva|practical|quiz|midsem|endsem|lab exam)\b/.test(lower)) {
    category = 'Exam';
    emoji = '📝';
  } else if (/\b(birthday|bday|janamdin)\b/.test(lower)) {
    category = 'Occasion';
    emoji = '🎂';
    repeatYearly = true;
  } else if (/\b(anniversary|anniv|monthiversary)\b/.test(lower)) {
    category = 'Occasion';
    emoji = '💕';
    repeatYearly = /\banniversary\b/.test(lower);
  } else if (/\b(date|movie|dinner|lunch|coffee|meet|outing|picnic)\b/.test(lower)) {
    category = 'Date';
    emoji = '💕';
  } else if (/\b(remind|reminder|call|bill|medicine|wake|submit)\b/.test(lower)) {
    category = 'Reminder';
    emoji = '⏰';
  }

  // 4. Clean title (strip explicit time phrases before stripping standalone Hinglish fillers)
  const cleanedTitle = raw
    .replace(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm|baje)\b/gi, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b(aaj|kal|parso|parson|today|tomorrow|tmrw|subah|morning|dopahar|afternoon|shaam|sham|evening|raat|night|baje|ko|pe|par|hai|h|on|at)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const title = (cleanedTitle.length >= 3 ? cleanedTitle : raw).slice(0, 120);

  return {
    title,
    date,
    time,
    category,
    emoji,
    notes: '',
    repeatYearly,
  };
}
