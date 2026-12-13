import { describe, it, expect } from 'vitest';
import { parseTimetableJson } from './timetable-import';

describe('parseTimetableJson', () => {
  it('parses valid JSON array wrapped in markdown code fences', () => {
    const input = `\`\`\`json
[
  {
    "day": "wednesday",
    "slots": [
      { "time": "09:00 - 10:00", "period": 1, "type": "Class", "courseCode": "BIN 409", "room": "JM 103" },
      { "time": "01:05 - 02:00", "period": "5", "type": "Break" }
    ]
  }
]
\`\`\``;

    const result = parseTimetableJson(input);
    expect(result.success).toBe(true);
    expect(result.slots).toHaveLength(2);
    expect(result.slots?.[0]).toMatchObject({
      day: 'Wednesday',
      period: '1',
      type: 'Class',
      courseCode: 'BIN 409',
      room: 'JM 103',
    });
    expect(result.slots?.[1]).toMatchObject({
      day: 'Wednesday',
      period: '5',
      type: 'Break',
      details: 'Lunch / Break',
    });
  });

  it('rejects invalid weekday names and malformed JSON', () => {
    expect(parseTimetableJson('not json').success).toBe(false);
    expect(
      parseTimetableJson(JSON.stringify([{ day: 'Funday', slots: [{ time: '9-10', period: '1' }] }])).success
    ).toBe(false);
  });
});
