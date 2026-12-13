'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '@/lib/prisma';

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key';

interface LoginResult {
  success: boolean;
  error?: string;
}

/**
 * Authenticates a user against the database using bcrypt.
 * On success, stores a JWT in an HTTP-only cookie.
 */
export async function login(
  identifier: string,
  password: string
): Promise<LoginResult> {
  try {
    const normalized = identifier.trim();
    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { email: { equals: normalized, mode: 'insensitive' } },
          { username: { equals: normalized, mode: 'insensitive' } },
        ],
      },
    });

    if (!user) {
      return { success: false, error: 'Invalid email or password' };
    }

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      return { success: false, error: 'Invalid email or password' };
    }

    const token = jwt.sign({ userId: user.id }, JWT_SECRET, {
      expiresIn: '30d',
    });

    const cookieStore = cookies();
    cookieStore.set('jwt', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      maxAge: 60 * 60 * 24 * 30, // 30 days
      path: '/',
    });

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: 'Unable to process login. Please try again.',
    };
  }
}

/**
 * Clears the JWT cookie and redirects the user to the login page.
 */
export async function logout(): Promise<void> {
  const cookieStore = cookies();
  cookieStore.delete('jwt');
  redirect('/login');
}

export async function getProfile() {
  const { getCurrentUser } = await import('@/lib/auth');
  const user = await getCurrentUser();
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    username: user.username,
  };
}

export async function getSecurityStatus(): Promise<{
  success: boolean;
  hasJwtSecret: boolean;
}> {
  const { getCurrentUser } = await import('@/lib/auth');
  const user = await getCurrentUser();
  if (!user) return { success: false, hasJwtSecret: false };

  const secret = process.env.JWT_SECRET?.trim();
  return {
    success: true,
    hasJwtSecret: Boolean(secret && secret !== 'your-secret-key'),
  };
}

export async function updateAccountSecurity(input: {
  currentPassword: string;
  newEmail?: string;
  newPassword?: string;
}): Promise<{ success: boolean; error?: string; email?: string }> {
  try {
    const { getCurrentUser } = await import('@/lib/auth');
    const user = await getCurrentUser();
    if (!user) {
      return { success: false, error: 'Not authenticated' };
    }

    if (!input.currentPassword) {
      return { success: false, error: 'Please enter your current password to confirm.' };
    }

    const valid = await bcrypt.compare(input.currentPassword, user.password);
    if (!valid) {
      return { success: false, error: 'Current password is incorrect.' };
    }

    const trimmedEmail = input.newEmail?.trim().toLowerCase();
    const trimmedNewPassword = input.newPassword?.trim();

    if (!trimmedEmail && !trimmedNewPassword) {
      return { success: false, error: 'Enter a new email or a new password to update.' };
    }

    const updateData: { email?: string; password?: string } = {};

    if (trimmedEmail && trimmedEmail !== user.email.toLowerCase()) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(trimmedEmail)) {
        return { success: false, error: 'Please enter a valid email address.' };
      }
      const existing = await prisma.user.findFirst({
        where: {
          email: { equals: trimmedEmail, mode: 'insensitive' },
          NOT: { id: user.id },
        },
      });
      if (existing) {
        return { success: false, error: 'That email is already used by another account.' };
      }
      updateData.email = trimmedEmail;
    }

    if (trimmedNewPassword) {
      if (trimmedNewPassword.length < 8) {
        return { success: false, error: 'New password must be at least 8 characters long.' };
      }
      updateData.password = await bcrypt.hash(trimmedNewPassword, 12);
    }

    if (Object.keys(updateData).length === 0) {
      return { success: false, error: 'No changes detected.' };
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: updateData,
    });

    revalidatePath('/settings');
    return { success: true, email: updated.email };
  } catch (error) {
    console.error('Failed to update account security:', error);
    return { success: false, error: 'Unable to update account settings. Please try again.' };
  }
}
