export interface NormalizedTimetableSlot {
  day: string;
  time: string;
  period: string;
  courseCode: string | null;
  title: string | null;
  faculty: string | null;
  room: string | null;
  notes: string | null;
  details: string | null;
  type: 'Class' | 'Break' | 'Free';
}

const VALID_WEEKDAYS: Record<string, string> = {
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday',
  sunday: 'Sunday',
};

function asOptionalText(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeSlotType(rawType: unknown, courseCode: string | null): 'Class' | 'Break' | 'Free' {
  if (typeof rawType === 'string') {
    const lower = rawType.trim().toLowerCase();
    if (lower === 'break' || lower === 'lunch') return 'Break';
    if (lower === 'free') return 'Free';
    if (lower === 'class' || lower === 'lab' || lower === 'exam') return 'Class';
  }
  return courseCode ? 'Class' : 'Free';
}

/**
 * Parses and validates an AI-generated timetable JSON string (optionally wrapped in markdown code fences).
 */
export function parseTimetableJson(rawJson: string): {
  success: boolean;
  slots?: NormalizedTimetableSlot[];
  error?: string;
} {
  if (!rawJson || !rawJson.trim()) {
    return { success: false, error: 'Please paste the timetable JSON first.' };
  }

  // Strip optional ```json ... ``` fences from AI responses
  const cleaned = rawJson
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return { success: false, error: 'Invalid JSON syntax. Please copy only the JSON array from the AI response.' };
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { success: false, error: 'Timetable JSON must be a non-empty array of days.' };
  }

  const normalized: NormalizedTimetableSlot[] = [];

  for (let i = 0; i < parsed.length; i++) {
    const dayObj = parsed[i] as Record<string, unknown> | null;
    if (!dayObj || typeof dayObj !== 'object') {
      return { success: false, error: `Day entry #${i + 1} is invalid.` };
    }

    const rawDay = typeof dayObj.day === 'string' ? dayObj.day.trim().toLowerCase() : '';
    const canonicalDay = VALID_WEEKDAYS[rawDay];
    if (!canonicalDay) {
      return {
        success: false,
        error: `Day entry #${i + 1} has invalid day "${String(dayObj.day || '')}". Use full weekday names (e.g. Monday).`,
      };
    }

    if (!Array.isArray(dayObj.slots) || dayObj.slots.length === 0) {
      return { success: false, error: `${canonicalDay} must have at least one slot in "slots".` };
    }

    for (let j = 0; j < dayObj.slots.length; j++) {
      const slot = dayObj.slots[j] as Record<string, unknown> | null;
      if (!slot || typeof slot !== 'object') {
        return { success: false, error: `${canonicalDay} slot #${j + 1} is invalid.` };
      }

      const time = asOptionalText(slot.time);
      const period =
        typeof slot.period === 'number'
          ? String(slot.period)
          : asOptionalText(slot.period);

      if (!time || !period) {
        return {
          success: false,
          error: `${canonicalDay} slot #${j + 1} must include "time" and "period".`,
        };
      }

      const courseCode = asOptionalText(slot.courseCode);
      const type = normalizeSlotType(slot.type, courseCode);

      normalized.push({
        day: canonicalDay,
        time,
        period,
        courseCode: type === 'Class' ? courseCode : null,
        title: type === 'Class' ? asOptionalText(slot.title) : null,
        faculty: type === 'Class' ? asOptionalText(slot.faculty) : null,
        room: type === 'Class' ? asOptionalText(slot.room) : null,
        notes: type === 'Class' ? asOptionalText(slot.notes) : null,
        details:
          asOptionalText(slot.details) ||
          (type === 'Break' ? 'Lunch / Break' : type === 'Free' ? 'Free / No Class' : null),
        type,
      });
    }
  }

  return { success: true, slots: normalized };
}
