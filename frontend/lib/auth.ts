import * as React from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import jwt from 'jsonwebtoken';
import prisma from './prisma';

const withRequestCache =
  typeof (React as unknown as { cache?: unknown }).cache === 'function'
    ? (React as unknown as { cache: <T>(fn: T) => T }).cache
    : <T>(fn: T): T => fn;

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret || secret === 'your-secret-key') {
    throw new Error('JWT_SECRET environment variable is not configured.');
  }
  return secret;
}

/**
 * Retrieves the JWT auth token from cookies.
 * Returns null if no token is present.
 */
export async function getAuthToken(): Promise<string | null> {
  const cookieStore = cookies();
  return cookieStore.get('jwt')?.value ?? null;
}

/**
 * Decodes the JWT and fetches the current user from the database.
 * Returns null if no valid token or user not found.
 */
export const getCurrentUser = withRequestCache(async () => {
  const token = await getAuthToken();
  if (!token) return null;

  try {
    const decoded = jwt.verify(token, getJwtSecret()) as { userId: number };
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
    });
    return user;
  } catch {
    return null;
  }
});

/**
 * Requires authentication for a route.
 * Redirects to /login if no valid user session.
 * Returns the user object if authenticated.
 */
export async function requireAuth() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  return user;
}
