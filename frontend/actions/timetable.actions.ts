'use server';

import { revalidatePath } from 'next/cache';
import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ensureAppSettingTable } from '@/lib/app-setting';
import { parseTimetableJson, type NormalizedTimetableSlot } from '@/lib/timetable-import';

const TIMETABLE_VERSION_KEY = 'timetable_version';
const CURRENT_TIMETABLE_VERSION = '2026_sem2_v1';

interface TimetableSlotResponse {
  id: number;
  day: string;
  time: string;
  period: string;
  courseCode: string | null;
  title: string | null;
  faculty: string | null;
  room: string | null;
  notes: string | null;
  details: string | null;
  type: string | null;
}

interface GetTimetableResult {
  success: boolean;
  error?: string;
  data?: TimetableSlotResponse[];
}

interface UpdateTimetableResult {
  success: boolean;
  error?: string;
}

interface DefaultSlotInput {
  time: string;
  period: string;
  type?: string;
  details?: string;
  courseCode?: string;
  title?: string;
  faculty?: string;
  room?: string;
  notes?: string;
}

const DEFAULT_TIMETABLE: Array<{ day: string; slots: DefaultSlotInput[] }> = [
  {
    day: 'Wednesday',
    slots: [
      { time: '09:00 - 10:00', period: '1', type: 'Class', courseCode: 'BIN 409', title: 'Biophysics and Structural Bioinformatics', faculty: 'MR', room: 'JM 103' },
      { time: '10:05 - 11:00', period: '2', type: 'Class', courseCode: 'MATH 424', faculty: 'Dr. Manoj Kumar', room: 'JM 103' },
      { time: '11:05 - 12:00', period: '3', type: 'Class', courseCode: 'BIN 407', title: 'Sequence analysis and Phylogenetics', faculty: 'MR', room: 'JM-103' },
      { time: '12:05 - 01:00', period: '4', type: 'Class', courseCode: 'CS 452', title: 'Programming with Perl and R', faculty: 'RB', room: 'JM 103' },
      { time: '01:05 - 02:00', period: '5', type: 'Break', details: 'Lunch / Break' },
      { time: '02:05 - 03:00', period: '6', type: 'Free', details: 'Free / No Class' },
      { time: '03:05 - 04:00', period: '7', type: 'Free', details: 'Free / No Class' },
      { time: '04:05 - 05:00', period: '8', type: 'Free', details: 'Free / No Class' },
      { time: '05:05 - 06:00', period: '9', type: 'Free', details: 'Free / No Class' },
    ],
  },
  {
    day: 'Thursday',
    slots: [
      { time: '09:00 - 10:00', period: '1', type: 'Class', courseCode: 'BIN 409', title: 'Biophysics and Structural Bioinformatics', faculty: 'MR', room: 'JM 103' },
      { time: '10:05 - 11:00', period: '2', type: 'Class', courseCode: 'MATH 424', faculty: 'Dr. Manoj Kumar', room: 'JM 103' },
      { time: '11:05 - 12:00', period: '3', type: 'Class', courseCode: 'BIN 407', title: 'Sequence analysis and Phylogenetics', faculty: 'MR', room: 'JM-103' },
      { time: '12:05 - 01:00', period: '4', type: 'Class', courseCode: 'CS 452', title: 'Programming with Perl and R', faculty: 'RB', room: 'JM 103' },
      { time: '01:05 - 02:00', period: '5', type: 'Break', details: 'Lunch / Break' },
      { time: '02:05 - 06:00', period: '6-9', type: 'Class', courseCode: 'BIN 411L', title: 'In Silico Lab-II', faculty: 'MR', room: 'JM L-103', notes: 'Lab Session (4 Periods)' },
    ],
  },
  {
    day: 'Friday',
    slots: [
      { time: '09:00 - 10:00', period: '1', type: 'Class', courseCode: 'BIN 412', title: 'Omics Bioinformatics', faculty: 'RB', room: 'JM 103' },
      { time: '10:05 - 11:00', period: '2', type: 'Class', courseCode: 'BIN 409', title: 'Biophysics and Structural Bioinformatics', faculty: 'MR', room: 'JM 103' },
      { time: '11:05 - 12:00', period: '3', type: 'Class', courseCode: 'BIN 404', title: 'Algorithms in Computational Biology', faculty: 'RB', room: 'JM 103' },
      { time: '12:05 - 01:00', period: '4', type: 'Free', details: 'Free / No Class' },
      { time: '01:05 - 02:00', period: '5', type: 'Break', details: 'Lunch / Break' },
      { time: '02:05 - 06:00', period: '6-9', type: 'Class', courseCode: 'BIN 411L', title: 'In Silico Lab-II', faculty: 'RB', room: 'JM L-103', notes: 'Lab Session (4 Periods)' },
    ],
  },
  {
    day: 'Saturday',
    slots: [
      { time: '09:00 - 10:00', period: '1', type: 'Class', courseCode: 'BIN 412', title: 'Omics Bioinformatics', faculty: 'RB', room: 'JM 103' },
      { time: '10:05 - 11:00', period: '2', type: 'Class', courseCode: 'BIN 409', title: 'Biophysics and Structural Bioinformatics', faculty: 'MR', room: 'JM 103' },
      { time: '11:05 - 12:00', period: '3', type: 'Class', courseCode: 'BIN 404', title: 'Algorithms in Computational Biology', faculty: 'RB', room: 'JM 103' },
      { time: '12:05 - 01:00', period: '4', type: 'Free', details: 'Free / No Class' },
      { time: '01:05 - 02:00', period: '5', type: 'Break', details: 'Lunch / Break' },
      { time: '02:05 - 06:00', period: '6-9', type: 'Class', courseCode: 'BIN 411L', title: 'In Silico Lab-II', faculty: 'RB', room: 'JM L-103', notes: 'Lab Session (4 Periods)' },
    ],
  },
  {
    day: 'Sunday',
    slots: [
      { time: '09:00 - 10:00', period: '1', type: 'Class', courseCode: 'BIN 412', title: 'Omics Bioinformatics', faculty: 'RB', room: 'JM 103' },
      { time: '10:05 - 11:00', period: '2', type: 'Class', courseCode: 'BIN 407', title: 'Sequence analysis and Phylogenetics', faculty: 'MR', room: 'JM-103' },
      { time: '11:05 - 12:00', period: '3', type: 'Class', courseCode: 'BIN 404', title: 'Algorithms in Computational Biology', faculty: 'RB', room: 'JM 103' },
      { time: '12:05 - 01:00', period: '4', type: 'Free', details: 'Free / No Class' },
      { time: '01:05 - 02:00', period: '5', type: 'Break', details: 'Lunch / Break' },
      { time: '02:05 - 03:00', period: '6', type: 'Free', details: 'Free / No Class' },
      { time: '03:05 - 04:00', period: '7', type: 'Free', details: 'Free / No Class' },
      { time: '04:05 - 05:00', period: '8', type: 'Free', details: 'Free / No Class' },
      { time: '05:05 - 06:00', period: '9', type: 'Free', details: 'Free / No Class' },
    ],
  },
  {
    day: 'Monday',
    slots: [
      { time: '09:00 - 10:00', period: '1', type: 'Class', courseCode: 'BIN 412', title: 'Omics Bioinformatics', faculty: 'RB', room: 'JM 103' },
      { time: '10:05 - 11:00', period: '2', type: 'Class', courseCode: 'BIN 407', title: 'Sequence analysis and Phylogenetics', faculty: 'MR', room: 'JM-103' },
      { time: '11:05 - 12:00', period: '3', type: 'Class', courseCode: 'BIN 404', title: 'Algorithms in Computational Biology', faculty: 'RB', room: 'JM 103' },
      { time: '12:05 - 01:00', period: '4', type: 'Free', details: 'Free / No Class' },
      { time: '01:05 - 02:00', period: '5', type: 'Break', details: 'Lunch / Break' },
      { time: '02:05 - 03:00', period: '6', type: 'Free', details: 'Free / No Class' },
      { time: '03:05 - 04:00', period: '7', type: 'Free', details: 'Free / No Class' },
      { time: '04:05 - 05:00', period: '8', type: 'Free', details: 'Free / No Class' },
      { time: '05:05 - 06:00', period: '9', type: 'Free', details: 'Free / No Class' },
    ],
  },
];

export async function getTimetable(): Promise<GetTimetableResult> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureAppSettingTable();
    const versionSetting = await prisma.appSetting.findUnique({
      where: { key: TIMETABLE_VERSION_KEY },
    });

    let slots = await prisma.timetableSlot.findMany({
      orderBy: [{ id: 'asc' }],
    });

    // Seed automatically if empty or if a newer default timetable version was deployed
    if (slots.length === 0 || versionSetting?.value !== CURRENT_TIMETABLE_VERSION) {
      await seedDefaultTimetable();
      slots = await prisma.timetableSlot.findMany({
        orderBy: [{ id: 'asc' }],
      });
    }

    return {
      success: true,
      data: slots.map((slot) => ({
        id: slot.id,
        day: slot.day,
        time: slot.time,
        period: slot.period,
        courseCode: slot.courseCode,
        title: slot.title,
        faculty: slot.faculty,
        room: slot.room,
        notes: slot.notes,
        details: slot.details,
        type: slot.type,
      })),
    };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to fetch timetable. Please try again.',
    };
  }
}

export async function updateTimetableSlot(
  id: number,
  data: {
    courseCode?: string | null;
    title?: string | null;
    faculty?: string | null;
    room?: string | null;
    notes?: string | null;
    details?: string | null;
    type?: string | null;
  }
): Promise<UpdateTimetableResult> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await prisma.timetableSlot.update({
      where: { id },
      data: {
        courseCode: data.courseCode,
        title: data.title,
        faculty: data.faculty,
        room: data.room,
        notes: data.notes,
        details: data.details,
        type: data.type || (data.courseCode ? 'Class' : 'Free'),
      },
    });

    revalidatePath('/timetable');
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to update timetable slot. Please try again.',
    };
  }
}

async function replaceTimetableSlots(insertData: NormalizedTimetableSlot[]): Promise<void> {
  await ensureAppSettingTable();
  await prisma.timetableSlot.deleteMany({});
  await prisma.timetableSlot.createMany({ data: insertData });
  await prisma.appSetting.upsert({
    where: { key: TIMETABLE_VERSION_KEY },
    update: { value: CURRENT_TIMETABLE_VERSION },
    create: { key: TIMETABLE_VERSION_KEY, value: CURRENT_TIMETABLE_VERSION },
  });
  revalidatePath('/timetable');
}

export async function seedDefaultTimetable(): Promise<UpdateTimetableResult> {
  try {
    const insertData: NormalizedTimetableSlot[] = [];
    for (const daySchedule of DEFAULT_TIMETABLE) {
      for (const slot of daySchedule.slots) {
        const type = (slot.type || (slot.courseCode ? 'Class' : 'Free')) as 'Class' | 'Break' | 'Free';
        insertData.push({
          day: daySchedule.day,
          time: slot.time,
          period: String(slot.period),
          courseCode: slot.courseCode || null,
          title: slot.title || null,
          faculty: slot.faculty || null,
          room: slot.room || null,
          notes: slot.notes || null,
          details: slot.details || null,
          type,
        });
      }
    }

    await replaceTimetableSlots(insertData);
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to seed default timetable.',
    };
  }
}

export async function importTimetableJson(rawJson: string): Promise<UpdateTimetableResult & { count?: number }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const parsed = parseTimetableJson(rawJson);
    if (!parsed.success || !parsed.slots) {
      return { success: false, error: parsed.error || 'Invalid timetable JSON.' };
    }

    await replaceTimetableSlots(parsed.slots);
    return { success: true, count: parsed.slots.length };
  } catch (error) {
    console.error('Failed to import timetable JSON:', error);
    return {
      success: false,
      error: 'Unable to save imported timetable. Please try again.',
    };
  }
}
