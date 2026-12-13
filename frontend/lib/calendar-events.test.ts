import { describe, it, expect } from 'vitest';
import {
  getIstDateInfo,
  computeEventOccurrence,
  formatEventTime,
  sanitizeParsedEvent,
  fallbackParseHinglishEvent,
} from './calendar-events';

describe('calendar-events helpers', () => {
  it('computes IST date and time deterministically from UTC', () => {
    // 2026-12-13T18:45:00Z = 2026-12-14 00:15 IST (Monday)
    const info = getIstDateInfo(new Date('2026-12-13T18:45:00.000Z'));
    expect(info).toEqual({
      dateStr: '2026-12-14',
      monthDay: '12-14',
      hours: 0,
      minutes: 15,
      weekday: 'Monday',
    });
  });

  it('computes yearly recurring event occurrences accurately', () => {
    expect(computeEventOccurrence('2024-12-25', true, '2026-12-13')).toEqual({
      nextDateStr: '2026-12-25',
      daysAway: 12,
    });
    expect(computeEventOccurrence('2024-02-14', true, '2026-12-13')).toEqual({
      nextDateStr: '2027-02-14',
      daysAway: 63,
    });
  });

  it('formats 24h time to 12h AM/PM', () => {
    expect(formatEventTime('09:00')).toBe('9:00 AM');
    expect(formatEventTime('14:30')).toBe('2:30 PM');
    expect(formatEventTime(null)).toBeNull();
  });

  it('sanitizes Gemini JSON wrapped in markdown fences', () => {
    const raw = `\`\`\`json
{
  "title": "BIN 409 Exam",
  "date": "2026-12-14",
  "time": "09:00",
  "category": "exam",
  "emoji": "📝",
  "notes": "Room JM 103",
  "repeatYearly": false
}
\`\`\``;
    const res = sanitizeParsedEvent(raw, '2026-12-13');
    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      title: 'BIN 409 Exam',
      date: '2026-12-14',
      time: '09:00',
      category: 'Exam',
      emoji: '📝',
      notes: 'Room JM 103',
      repeatYearly: false,
    });
  });

  it('parses Hinglish dates, times, and categories via built-in fallback', () => {
    expect(
      fallbackParseHinglishEvent('kal subah 9 baje BIN 409 exam hai', '2026-12-13')
    ).toEqual({
      title: 'BIN 409 exam',
      date: '2026-12-14',
      time: '09:00',
      category: 'Exam',
      emoji: '📝',
      notes: '',
      repeatYearly: false,
    });

    expect(
      fallbackParseHinglishEvent('25 Dec shaam 7:30 baje movie date', '2026-12-13')
    ).toMatchObject({
      date: '2026-12-25',
      time: '19:30',
      category: 'Date',
      emoji: '💕',
      repeatYearly: false,
    });
  });
});
