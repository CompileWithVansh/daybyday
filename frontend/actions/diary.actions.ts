'use server';

import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { uploadToCloudinary } from '@/lib/cloudinary';
import { ensureDiaryExtensionTables } from '@/lib/app-setting';
import { getIstDateInfo } from '@/lib/calendar-events';

interface DiaryEntryResponse {
  id: number;
  date: string;
  title: string;
  content: string;
  mood: string;
  weather: string;
  images: Array<{ id: number; url: string; name: string }>;
  voiceNote: { id: number; url: string; name: string } | null;
  user: { id: number };
  createdAt: string;
  updatedAt: string;
  unlockDate?: string | null;
  lockedUntil?: string | null;
  readReceipt?: { seenByName: string; seenAt: string } | null;
}

interface GetEntriesResult {
  success: boolean;
  error?: string;
  data?: DiaryEntryResponse[];
}

interface GetEntryResult {
  success: boolean;
  error?: string;
  data?: DiaryEntryResponse;
}

interface CreateEntryResult {
  success: boolean;
  error?: string;
  data?: DiaryEntryResponse;
}

interface UpdateEntryResult {
  success: boolean;
  error?: string;
  data?: DiaryEntryResponse;
}

interface SearchEntriesResult {
  success: boolean;
  error?: string;
  data?: DiaryEntryResponse[];
}

type RawDiaryEntryWithExt = {
  id: number;
  date: Date;
  title: string;
  content: string;
  mood: string;
  weather: string;
  images: string;
  voiceNote: string | null;
  userId: number;
  createdAt: Date;
  updatedAt: Date;
  timeCapsule?: { unlockDate: string } | null;
  readReceipt?: { seenByName: string; seenAt: Date } | null;
};

/**
 * Converts a Prisma diary entry to the response format, redacting sealed Time Capsules for the partner.
 */
function formatEntryForViewer(
  entry: RawDiaryEntryWithExt,
  viewerUserId: number,
  todayIstDate: string
): DiaryEntryResponse {
  const unlockDate = entry.timeCapsule?.unlockDate || null;
  const isOwner = entry.userId === viewerUserId;
  const isLockedForViewer = Boolean(!isOwner && unlockDate && todayIstDate < unlockDate);

  if (isLockedForViewer) {
    return {
      id: entry.id,
      date: entry.date.toISOString().split('T')[0],
      title: 'Sealed Letter 💌',
      content: '',
      mood: entry.mood,
      weather: entry.weather,
      images: [],
      voiceNote: null,
      user: { id: entry.userId },
      createdAt: entry.createdAt.toISOString(),
      updatedAt: entry.updatedAt.toISOString(),
      unlockDate,
      lockedUntil: unlockDate,
      readReceipt: null,
    };
  }

  let parsedImages: Array<{ id: number; url: string; name: string }> = [];
  try {
    parsedImages = JSON.parse(entry.images);
  } catch {
    parsedImages = [];
  }

  let parsedVoiceNote: { id: number; url: string; name: string } | null = null;
  if (entry.voiceNote) {
    try {
      parsedVoiceNote = JSON.parse(entry.voiceNote);
    } catch {
      parsedVoiceNote = null;
    }
  }

  const readReceipt =
    isOwner && entry.readReceipt
      ? {
          seenByName: entry.readReceipt.seenByName,
          seenAt: entry.readReceipt.seenAt.toISOString(),
        }
      : null;

  return {
    id: entry.id,
    date: entry.date.toISOString().split('T')[0],
    title: entry.title,
    content: entry.content,
    mood: entry.mood,
    weather: entry.weather,
    images: parsedImages,
    voiceNote: parsedVoiceNote,
    user: { id: entry.userId },
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
    unlockDate,
    lockedUntil: null,
    readReceipt,
  };
}

/**
 * Fetches all diary entries for the current user in reverse chronological order.
 */
export async function getEntries(): Promise<GetEntriesResult> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    const todayIst = getIstDateInfo().dateStr;

    const entries = await prisma.diaryEntry.findMany({
      where: { userId: user.id },
      include: { timeCapsule: true, readReceipt: true },
      orderBy: { date: 'desc' },
    });

    return {
      success: true,
      data: entries.map((e) => formatEntryForViewer(e, user.id, todayIst)),
    };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to fetch diary entries. Please try again.',
    };
  }
}

/**
 * Fetches a single diary entry by ID.
 * Redacts sealed time capsules before unlock date; records read receipt when unlocked partner views it.
 */
export async function getEntryById(id: number): Promise<GetEntryResult> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    const todayIst = getIstDateInfo().dateStr;

    const entry = await prisma.diaryEntry.findUnique({
      where: { id },
      include: { timeCapsule: true, readReceipt: true },
    });

    if (!entry) {
      return { success: false, error: 'Entry not found' };
    }

    const unlockDate = entry.timeCapsule?.unlockDate || null;
    const isLockedForViewer = Boolean(entry.userId !== user.id && unlockDate && todayIst < unlockDate);

    // Record seen stamp when partner opens an unlocked entry for the first time
    if (entry.userId !== user.id && !isLockedForViewer && !entry.readReceipt) {
      await prisma.diaryReadReceipt
        .create({
          data: {
            entryId: entry.id,
            seenById: user.id,
            seenByName: user.displayName,
          },
        })
        .catch(() => {});
    }

    return { success: true, data: formatEntryForViewer(entry, user.id, todayIst) };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to fetch diary entry. Please try again.',
    };
  }
}

/**
 * Creates a new diary entry (optionally sealed as a Time Capsule until `unlockDate`).
 */
export async function createEntry(data: {
  date: string;
  title?: string;
  content: string;
  mood: string;
  weather: string;
  images?: Array<{ id: number; url: string; name: string }>;
  voiceNote?: { id: number; url: string; name: string } | null;
  unlockDate?: string | null;
  user?: number;
}): Promise<CreateEntryResult> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    const todayIst = getIstDateInfo().dateStr;
    const cleanUnlock = data.unlockDate && /^\d{4}-\d{2}-\d{2}$/.test(data.unlockDate) ? data.unlockDate : null;

    const entry = await prisma.diaryEntry.create({
      data: {
        date: new Date(data.date),
        title: data.title || '',
        content: data.content,
        mood: data.mood,
        weather: data.weather,
        images: data.images && data.images.length > 0 ? JSON.stringify(data.images) : '[]',
        voiceNote: data.voiceNote ? JSON.stringify(data.voiceNote) : null,
        userId: user.id,
        ...(cleanUnlock
          ? {
              timeCapsule: {
                create: { unlockDate: cleanUnlock },
              },
            }
          : {}),
      },
      include: { timeCapsule: true, readReceipt: true },
    });

    return { success: true, data: formatEntryForViewer(entry, user.id, todayIst) };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to create diary entry. Please try again.',
    };
  }
}

/**
 * Updates an existing diary entry (and optional Time Capsule unlockDate).
 */
export async function updateEntry(
  id: number,
  data: Partial<{
    title: string;
    content: string;
    mood: string;
    weather: string;
    images: number[] | Array<{ id: number; url: string; name: string }>;
    voiceNote: number | { id: number; url: string; name: string } | null;
    unlockDate: string | null;
  }>
): Promise<UpdateEntryResult> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    const todayIst = getIstDateInfo().dateStr;

    const existing = await prisma.diaryEntry.findFirst({
      where: { id, userId: user.id },
    });

    if (!existing) {
      return { success: false, error: 'Entry not found or access denied' };
    }

    const updateData: Record<string, unknown> = {};
    if (data.title !== undefined) updateData.title = data.title;
    if (data.content !== undefined) updateData.content = data.content;
    if (data.mood !== undefined) updateData.mood = data.mood;
    if (data.weather !== undefined) updateData.weather = data.weather;

    if (data.images !== undefined) {
      if (data.images.length === 0) {
        updateData.images = '[]';
      } else if (typeof data.images[0] === 'object') {
        updateData.images = JSON.stringify(data.images);
      } else {
        let existingImages: Array<{ id: number; url: string; name: string }> = [];
        try {
          existingImages = JSON.parse(existing.images);
        } catch {
          existingImages = [];
        }
        const ids = data.images as number[];
        const keptImages = existingImages.filter((img) => ids.includes(img.id));
        updateData.images = JSON.stringify(keptImages);
      }
    }

    if (data.voiceNote === null) {
      updateData.voiceNote = null;
    } else if (data.voiceNote && typeof data.voiceNote === 'object') {
      updateData.voiceNote = JSON.stringify(data.voiceNote);
    }

    if (data.unlockDate !== undefined) {
      const cleanUnlock =
        data.unlockDate && /^\d{4}-\d{2}-\d{2}$/.test(data.unlockDate) ? data.unlockDate : null;
      if (cleanUnlock) {
        await prisma.diaryTimeCapsule.upsert({
          where: { entryId: id },
          update: { unlockDate: cleanUnlock, notifiedDate: null },
          create: { entryId: id, unlockDate: cleanUnlock },
        });
      } else {
        await prisma.diaryTimeCapsule.deleteMany({ where: { entryId: id } });
      }
    }

    const entry = await prisma.diaryEntry.update({
      where: { id },
      data: updateData,
      include: { timeCapsule: true, readReceipt: true },
    });

    return { success: true, data: formatEntryForViewer(entry, user.id, todayIst) };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to update diary entry. Please try again.',
    };
  }
}

/**
 * Searches diary entries by keyword (case-insensitive content and title match).
 */
export async function searchEntries(keyword: string): Promise<SearchEntriesResult> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    const todayIst = getIstDateInfo().dateStr;

    const entries = await prisma.diaryEntry.findMany({
      where: {
        userId: user.id,
        OR: [
          { content: { contains: keyword, mode: 'insensitive' } },
          { title: { contains: keyword, mode: 'insensitive' } },
        ],
      },
      include: { timeCapsule: true, readReceipt: true },
      orderBy: { date: 'desc' },
    });

    return {
      success: true,
      data: entries.map((e) => formatEntryForViewer(e, user.id, todayIst)),
    };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to search diary entries. Please try again.',
    };
  }
}

/**
 * Searches partner's diary entries by keyword (excludes sealed future time capsules).
 */
export async function searchPartnerEntries(keyword: string): Promise<SearchEntriesResult> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    const todayIst = getIstDateInfo().dateStr;

    const entries = await prisma.diaryEntry.findMany({
      where: {
        userId: { not: user.id },
        OR: [
          { content: { contains: keyword, mode: 'insensitive' } },
          { title: { contains: keyword, mode: 'insensitive' } },
        ],
      },
      include: { timeCapsule: true, readReceipt: true },
      orderBy: { date: 'desc' },
    });

    const visible = entries
      .filter((e) => !e.timeCapsule || todayIst >= e.timeCapsule.unlockDate)
      .map((e) => formatEntryForViewer(e, user.id, todayIst));

    return { success: true, data: visible };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to search partner entries. Please try again.',
    };
  }
}

/**
 * Fetches the partner's diary entries (redacts sealed time capsules before unlockDate).
 */
export async function getPartnerEntries(): Promise<GetEntriesResult> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    const todayIst = getIstDateInfo().dateStr;

    const partnerEntries = await prisma.diaryEntry.findMany({
      where: { userId: { not: user.id } },
      include: { timeCapsule: true, readReceipt: true },
      orderBy: { date: 'desc' },
    });

    return {
      success: true,
      data: partnerEntries.map((e) => formatEntryForViewer(e, user.id, todayIst)),
    };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to fetch partner entries. Please try again.',
    };
  }
}

/**
 * Uploads a file (image or audio) to Cloudinary.
 */
export async function uploadMedia(formData: FormData): Promise<{
  success: boolean;
  error?: string;
  data?: { id: number; url: string; name: string };
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const file = formData.get('files') as File | null;
    if (!file) {
      return { success: false, error: 'No file provided' };
    }

    if (file.size > 10 * 1024 * 1024) {
      return { success: false, error: 'File must be under 10 MB.' };
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    const result = await uploadToCloudinary(buffer, 'daybyday/diary');

    return {
      success: true,
      data: {
        id: Date.now(),
        url: result.url,
        name: file.name || 'media',
      },
    };
  } catch (error) {
    console.error('uploadMedia error:', error);
    return {
      success: false,
      error: 'Unable to upload file. Please try again.',
    };
  }
}
