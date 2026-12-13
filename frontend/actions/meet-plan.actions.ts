'use server';

import { revalidatePath } from 'next/cache';
import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ensureDiaryExtensionTables } from '@/lib/app-setting';

export type MeetPlanCategory = 'Place' | 'Food' | 'Movie' | 'Bring' | 'Idea';

export interface MeetPlanData {
  id: number;
  text: string;
  category: MeetPlanCategory;
  completed: boolean;
  createdByName: string;
  createdAt: string;
}

export async function getMeetPlans(): Promise<{
  success: boolean;
  data?: MeetPlanData[];
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    const rows = await prisma.meetPlanItem.findMany({
      include: { createdBy: { select: { displayName: true } } },
      orderBy: [{ completed: 'asc' }, { id: 'desc' }],
    });

    return {
      success: true,
      data: rows.map((r) => ({
        id: r.id,
        text: r.text,
        category: (r.category as MeetPlanCategory) || 'Idea',
        completed: r.completed,
        createdByName: r.createdBy?.displayName || 'Us',
        createdAt: r.createdAt.toISOString(),
      })),
    };
  } catch (error) {
    console.error('Failed to load meet plans:', error);
    return { success: false, error: 'Unable to load Next Meet plans.' };
  }
}

export async function addMeetPlan(
  text: string,
  category: MeetPlanCategory = 'Idea'
): Promise<{ success: boolean; data?: MeetPlanData; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const clean = text.trim();
    if (!clean) return { success: false, error: 'Please write a plan first.' };

    await ensureDiaryExtensionTables();
    const row = await prisma.meetPlanItem.create({
      data: {
        text: clean.slice(0, 180),
        category,
        createdById: user.id,
      },
      include: { createdBy: { select: { displayName: true } } },
    });

    revalidatePath('/diary');
    return {
      success: true,
      data: {
        id: row.id,
        text: row.text,
        category: row.category as MeetPlanCategory,
        completed: row.completed,
        createdByName: row.createdBy.displayName,
        createdAt: row.createdAt.toISOString(),
      },
    };
  } catch (error) {
    console.error('Failed to add meet plan:', error);
    return { success: false, error: 'Unable to add plan.' };
  }
}

export async function toggleMeetPlan(
  id: number,
  completed: boolean
): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    await prisma.meetPlanItem.update({
      where: { id },
      data: { completed },
    });

    revalidatePath('/diary');
    return { success: true };
  } catch (error) {
    console.error('Failed to toggle meet plan:', error);
    return { success: false, error: 'Unable to update plan.' };
  }
}

export async function deleteMeetPlan(id: number): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureDiaryExtensionTables();
    await prisma.meetPlanItem.delete({ where: { id } });

    revalidatePath('/diary');
    return { success: true };
  } catch (error) {
    console.error('Failed to delete meet plan:', error);
    return { success: false, error: 'Unable to delete plan.' };
  }
}
