'use server';

import { revalidatePath } from 'next/cache';
import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ensureDiaryExtensionTables } from '@/lib/app-setting';
import { sendWebPush } from '@/lib/web-push';

export interface DiaryReactionSummary {
  emoji: string;
  count: number;
  byMe: boolean;
  names: string[];
}

export interface DiaryReplyItem {
  id: number;
  message: string;
  authorName: string;
  isMine: boolean;
  createdAt: string;
}

export async function getDiaryInteractions(entryId: number): Promise<{
  success: boolean;
  reactions?: DiaryReactionSummary[];
  replies?: DiaryReplyItem[];
  readReceipt?: { seenByName: string; seenAt: string } | null;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false };

    await ensureDiaryExtensionTables();

    const [reactionRows, replyRows, receiptRow, entry] = await Promise.all([
      prisma.diaryReaction.findMany({
        where: { entryId },
        include: { user: { select: { id: true, displayName: true } } },
        orderBy: { id: 'asc' },
      }),
      prisma.diaryReply.findMany({
        where: { entryId },
        include: { user: { select: { id: true, displayName: true } } },
        orderBy: { id: 'asc' },
      }),
      prisma.diaryReadReceipt.findUnique({ where: { entryId } }),
      prisma.diaryEntry.findUnique({ where: { id: entryId }, select: { userId: true } }),
    ]);

    const grouped = new Map<string, DiaryReactionSummary>();
    for (const r of reactionRows) {
      const existing = grouped.get(r.emoji) || {
        emoji: r.emoji,
        count: 0,
        byMe: false,
        names: [],
      };
      existing.count += 1;
      if (r.userId === user.id) existing.byMe = true;
      if (!existing.names.includes(r.user.displayName)) {
        existing.names.push(r.user.displayName);
      }
      grouped.set(r.emoji, existing);
    }

    const showReceipt = entry && entry.userId === user.id && receiptRow;

    return {
      success: true,
      reactions: Array.from(grouped.values()),
      replies: replyRows.map((rep) => ({
        id: rep.id,
        message: rep.message,
        authorName: rep.user.displayName,
        isMine: rep.userId === user.id,
        createdAt: rep.createdAt.toISOString(),
      })),
      readReceipt: showReceipt
        ? { seenByName: receiptRow.seenByName, seenAt: receiptRow.seenAt.toISOString() }
        : null,
    };
  } catch (error) {
    console.error('Failed to load diary interactions:', error);
    return { success: false };
  }
}

export async function toggleDiaryReaction(
  entryId: number,
  emoji: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();

    const existing = await prisma.diaryReaction.findUnique({
      where: {
        entryId_userId_emoji: { entryId, userId: user.id, emoji },
      },
    });

    if (existing) {
      await prisma.diaryReaction.delete({ where: { id: existing.id } });
    } else {
      await prisma.diaryReaction.create({
        data: { entryId, userId: user.id, emoji },
      });

      const entry = await prisma.diaryEntry.findUnique({
        where: { id: entryId },
        select: { userId: true, title: true },
      });
      if (entry && entry.userId !== user.id) {
        await sendWebPush({
          targetUserId: entry.userId,
          respectPaused: true,
          timeoutMs: 2500,
          payload: {
            title: `${emoji} ${user.displayName} reacted to your diary`,
            body: entry.title ? `"${entry.title}"` : 'Tap to see their reaction 💕',
            url: `/diary/${entryId}`,
            tag: `diary-react-${entryId}`,
          },
        }).catch(() => {});
      }
    }

    revalidatePath(`/diary/${entryId}`);
    return { success: true };
  } catch (error) {
    console.error('Failed to toggle diary reaction:', error);
    return { success: false, error: 'Unable to update reaction.' };
  }
}

export async function addDiaryReply(
  entryId: number,
  message: string
): Promise<{ success: boolean; reply?: DiaryReplyItem; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const clean = message.trim();
    if (!clean) return { success: false, error: 'Reply cannot be empty.' };

    await ensureDiaryExtensionTables();
    const created = await prisma.diaryReply.create({
      data: {
        entryId,
        userId: user.id,
        message: clean.slice(0, 280),
      },
    });

    const entry = await prisma.diaryEntry.findUnique({
      where: { id: entryId },
      select: { userId: true },
    });
    if (entry) {
      await sendWebPush({
        excludeUserId: user.id,
        respectPaused: true,
        timeoutMs: 2500,
        payload: {
          title: `💌 P.S. from ${user.displayName}`,
          body: clean.slice(0, 120),
          url: `/diary/${entryId}${entry.userId === user.id ? '?readonly=true' : ''}`,
          tag: `diary-reply-${entryId}`,
        },
      }).catch(() => {});
    }

    revalidatePath(`/diary/${entryId}`);
    return {
      success: true,
      reply: {
        id: created.id,
        message: created.message,
        authorName: user.displayName,
        isMine: true,
        createdAt: created.createdAt.toISOString(),
      },
    };
  } catch (error) {
    console.error('Failed to add diary reply:', error);
    return { success: false, error: 'Unable to send reply.' };
  }
}
