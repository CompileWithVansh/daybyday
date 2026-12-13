'use server';

import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { ensureMusicRoomTables } from '@/lib/app-setting';
import {
  extractSpotifyPlaylistId,
  extractYouTubeVideoId,
  parseSpotifyEmbedHtml,
  normalizeTrackKey,
  type ParsedSpotifyPlaylistPayload,
} from '@/lib/music-helpers';
import { broadcastMusicEvent, getPusherPublicConfig } from '@/lib/realtime';
import { sendWebPush } from '@/lib/web-push';

const CHAT_ROLLING_LIMIT = 400;

export interface MusicTrackDTO {
  id: number;
  playlistId: number;
  position: number;
  title: string;
  artist: string;
  coverUrl: string | null;
  durationSec: number | null;
  youtubeVideoId: string | null;
}

export interface MusicPlaylistDTO {
  id: number;
  name: string;
  sourceType: string;
  coverUrl: string | null;
  tracks: MusicTrackDTO[];
}

export interface MusicRoomStateDTO {
  activePlaylistId: number | null;
  activeTrackId: number | null;
  youtubeVideoId: string | null;
  trackTitle: string;
  trackArtist: string;
  coverUrl: string | null;
  durationSec: number;
  isPlaying: boolean;
  positionSec: number;
  playbackUpdatedAtMs: number;
  updatedByName: string;
  partnerConnected?: boolean;
  lastInvite?: {
    byId: number;
    byName: string;
    sentAtMs: number;
  } | null;
  clientId?: string;
}

export interface MusicChatDTO {
  id: number;
  senderId: number;
  senderName: string;
  message: string;
  createdAt: string;
  clientId?: string;
}

const PRESENCE_TTL_MS = 16_000;

function parsePresenceMap(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
    }
    return clean;
  } catch {
    return {};
  }
}

function isPartnerPresent(presenceJson: string | null | undefined, viewerUserId: number, nowMs = Date.now()): boolean {
  const map = parsePresenceMap(presenceJson);
  return Object.entries(map).some(
    ([uid, ts]) => Number(uid) !== viewerUserId && nowMs - ts < PRESENCE_TTL_MS
  );
}

function serializeRoomState(
  row: {
    activePlaylistId: number | null;
    activeTrackId: number | null;
    youtubeVideoId: string | null;
    trackTitle: string;
    trackArtist: string;
    coverUrl: string | null;
    durationSec: number;
    isPlaying: boolean;
    positionSec: number;
    playbackUpdatedAt: bigint;
    updatedByName: string;
    presenceJson?: string;
    lastInviteById?: number | null;
    lastInviteByName?: string;
    lastInviteAt?: bigint;
  },
  viewerUserId?: number,
  clientId?: string
): MusicRoomStateDTO {
  const sentAtMs = Number(row.lastInviteAt || BigInt(0));
  return {
    activePlaylistId: row.activePlaylistId,
    activeTrackId: row.activeTrackId,
    youtubeVideoId: row.youtubeVideoId,
    trackTitle: row.trackTitle,
    trackArtist: row.trackArtist,
    coverUrl: row.coverUrl,
    durationSec: row.durationSec,
    isPlaying: row.isPlaying,
    positionSec: row.positionSec,
    playbackUpdatedAtMs: Number(row.playbackUpdatedAt || BigInt(0)),
    updatedByName: row.updatedByName,
    ...(viewerUserId !== undefined
      ? { partnerConnected: isPartnerPresent(row.presenceJson, viewerUserId) }
      : {}),
    lastInvite:
      row.lastInviteById && sentAtMs > 0
        ? {
            byId: row.lastInviteById,
            byName: row.lastInviteByName || 'Partner',
            sentAtMs,
          }
        : null,
    ...(clientId ? { clientId } : {}),
  };
}

async function touchUserPresence(userId: number, active: boolean) {
  const row = await getOrInitRoomRow();
  const map = parsePresenceMap(row.presenceJson);
  const now = Date.now();
  if (active) {
    map[String(userId)] = now;
  } else {
    delete map[String(userId)];
  }
  const updated = await prisma.musicRoomState.update({
    where: { id: 1 },
    data: { presenceJson: JSON.stringify(map) },
  });
  return updated;
}

async function getOrInitRoomRow() {
  await ensureMusicRoomTables();
  return prisma.musicRoomState.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1 },
  });
}

async function getOrCreateSearchedPlaylist(userId: number, fallbackCover?: string | null) {
  await ensureMusicRoomTables();
  let pl = await prisma.musicPlaylist.findFirst({
    where: { sourceType: 'searched' },
    orderBy: { id: 'asc' },
  });
  if (pl) return pl;

  const legacyCustom = await prisma.musicPlaylist.findFirst({
    where: { sourceType: 'custom' },
    orderBy: { id: 'asc' },
  });
  if (legacyCustom) {
    pl = await prisma.musicPlaylist.update({
      where: { id: legacyCustom.id },
      data: { name: 'Searched Songs 🔍', sourceType: 'searched' },
    });
    return pl;
  }

  return prisma.musicPlaylist.create({
    data: {
      name: 'Searched Songs 🔍',
      sourceType: 'searched',
      coverUrl: fallbackCover || null,
      createdById: userId,
    },
  });
}

async function upsertTrackInSearchedPlaylist(
  userId: number,
  input: { title: string; artist: string; coverUrl: string | null; youtubeVideoId: string }
) {
  const searchedPl = await getOrCreateSearchedPlaylist(userId, input.coverUrl);
  const existingTracks = await prisma.musicTrack.findMany({
    where: { playlistId: searchedPl.id },
    orderBy: { position: 'desc' },
  });

  const targetKey = normalizeTrackKey(input.title, input.artist);
  const duplicate = existingTracks.find(
    (t) =>
      t.youtubeVideoId === input.youtubeVideoId ||
      normalizeTrackKey(t.title, t.artist) === targetKey
  );
  if (duplicate) {
    if (duplicate.youtubeVideoId !== input.youtubeVideoId) {
      await prisma.musicTrack.update({
        where: { id: duplicate.id },
        data: { youtubeVideoId: input.youtubeVideoId },
      });
    }
    return { playlistId: searchedPl.id, track: duplicate, created: false };
  }

  const nextPos = (existingTracks[0]?.position ?? -1) + 1;
  const created = await prisma.musicTrack.create({
    data: {
      playlistId: searchedPl.id,
      position: nextPos,
      title: input.title.slice(0, 200),
      artist: input.artist.slice(0, 120),
      coverUrl: input.coverUrl,
      youtubeVideoId: input.youtubeVideoId,
    },
  });
  return { playlistId: searchedPl.id, track: created, created: true };
}

async function findCachedYouTubeMatchInDb(title: string, artist: string): Promise<string | null> {
  const allLinked = await prisma.musicTrack.findMany({
    where: { youtubeVideoId: { not: null } },
    select: { title: true, artist: true, youtubeVideoId: true },
  });
  const fullKey = normalizeTrackKey(title, artist);
  const titleOnly = normalizeTrackKey(title, '');
  for (const row of allLinked) {
    if (!row.youtubeVideoId) continue;
    if (normalizeTrackKey(row.title, row.artist) === fullKey) {
      return row.youtubeVideoId;
    }
  }
  for (const row of allLinked) {
    if (!row.youtubeVideoId) continue;
    if (normalizeTrackKey(row.title, '') === titleOnly && titleOnly.length > 2) {
      return row.youtubeVideoId;
    }
  }
  return null;
}

async function resolveYouTubeVideoId(title: string, artist: string): Promise<string | null> {
  const dbMatch = await findCachedYouTubeMatchInDb(title, artist);
  if (dbMatch) return dbMatch;

  const apiKey = (process.env.YOUTUBE_API_KEY || '').trim();
  if (!apiKey) return null;

  const query = `${title} ${artist} official audio`.trim();
  const endpoint = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&videoCategoryId=10&maxResults=1&q=${encodeURIComponent(
    query
  )}&key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(endpoint, { signal: controller.signal });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      items?: Array<{ id?: { videoId?: string } }>;
    };
    return data.items?.[0]?.id?.videoId || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSpotifyViaOfficialApi(
  playlistId: string
): Promise<ParsedSpotifyPlaylistPayload | null> {
  const clientId = (process.env.SPOTIFY_CLIENT_ID || '').trim();
  const clientSecret = (process.env.SPOTIFY_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) return null;

  const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${authHeader}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!tokenRes.ok) return null;

  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) return null;

  const plRes = await fetch(
    `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}?fields=name,images(url),tracks.items(track(id,name,duration_ms,artists(name),album(images(url))))`,
    {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    }
  );
  if (!plRes.ok) return null;

  const pl = (await plRes.json()) as {
    name?: string;
    images?: Array<{ url?: string }>;
    tracks?: {
      items?: Array<{
        track?: {
          id?: string;
          name?: string;
          duration_ms?: number;
          artists?: Array<{ name?: string }>;
          album?: { images?: Array<{ url?: string }> };
        };
      }>;
    };
  };

  const items = pl.tracks?.items || [];
  const tracks = items
    .map((item) => item.track)
    .filter((t): t is NonNullable<typeof t> => Boolean(t && t.name))
    .map((t) => ({
      title: t.name!.trim(),
      artist: (t.artists || []).map((a) => a.name).filter(Boolean).join(', '),
      coverUrl: t.album?.images?.[0]?.url || pl.images?.[0]?.url || null,
      durationSec: typeof t.duration_ms === 'number' ? Math.round(t.duration_ms / 1000) : null,
      spotifyTrackId: t.id || null,
    }));

  if (tracks.length === 0) return null;
  return {
    name: (pl.name || 'Imported Spotify Playlist').trim(),
    coverUrl: pl.images?.[0]?.url || null,
    tracks,
  };
}

export async function getMusicRoomSnapshot(): Promise<{
  success: boolean;
  error?: string;
  currentUserId?: number;
  currentUserName?: string;
  roomState?: MusicRoomStateDTO;
  playlists?: MusicPlaylistDTO[];
  messages?: MusicChatDTO[];
  pusherConfig?: { key: string; cluster: string } | null;
  youtubeSearchConfigured?: boolean;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const roomRow = await touchUserPresence(user.id, true);
    await broadcastMusicEvent('room-presence', { userId: user.id, active: true, ts: Date.now() });

    const [playlistRows, chatRows] = await Promise.all([
      prisma.musicPlaylist.findMany({
        orderBy: { updatedAt: 'desc' },
        include: {
          tracks: {
            orderBy: { position: 'asc' },
          },
        },
      }),
      prisma.musicChatMessage.findMany({
        orderBy: { id: 'desc' },
        take: CHAT_ROLLING_LIMIT,
      }),
    ]);

    return {
      success: true,
      currentUserId: user.id,
      currentUserName: user.displayName,
      roomState: serializeRoomState(roomRow, user.id),
      playlists: playlistRows.map((pl) => ({
        id: pl.id,
        name: pl.name,
        sourceType: pl.sourceType,
        coverUrl: pl.coverUrl,
        tracks: pl.tracks.map((t) => ({
          id: t.id,
          playlistId: t.playlistId,
          position: t.position,
          title: t.title,
          artist: t.artist,
          coverUrl: t.coverUrl,
          durationSec: t.durationSec,
          youtubeVideoId: t.youtubeVideoId,
        })),
      })),
      messages: chatRows.reverse().map((m) => ({
        id: m.id,
        senderId: m.senderId,
        senderName: m.senderName,
        message: m.message,
        createdAt: m.createdAt.toISOString(),
      })),
      pusherConfig: getPusherPublicConfig(),
      youtubeSearchConfigured: Boolean((process.env.YOUTUBE_API_KEY || '').trim()),
    };
  } catch (error) {
    console.error('getMusicRoomSnapshot error:', error);
    return { success: false, error: 'Unable to load Music Room.' };
  }
}

export async function pollMusicRoomDelta(sinceChatId: number): Promise<{
  success: boolean;
  roomState?: MusicRoomStateDTO;
  newMessages?: MusicChatDTO[];
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false };

    const [roomRow, newChatRows] = await Promise.all([
      touchUserPresence(user.id, true),
      prisma.musicChatMessage.findMany({
        where: { id: { gt: sinceChatId } },
        orderBy: { id: 'asc' },
        take: 50,
      }),
    ]);

    return {
      success: true,
      roomState: serializeRoomState(roomRow, user.id),
      newMessages: newChatRows.map((m) => ({
        id: m.id,
        senderId: m.senderId,
        senderName: m.senderName,
        message: m.message,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  } catch {
    return { success: false };
  }
}

export async function importSpotifyPlaylist(playlistInput: string): Promise<{
  success: boolean;
  playlist?: MusicPlaylistDTO;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const spotifyId = extractSpotifyPlaylistId(playlistInput);
    if (!spotifyId) {
      return { success: false, error: 'Paste a valid public Spotify playlist URL (open.spotify.com/playlist/...).' };
    }

    await ensureMusicRoomTables();

    // 1. Try official Spotify API if configured, else fallback to Spotify public embed page metadata
    let parsed = await fetchSpotifyViaOfficialApi(spotifyId);
    if (!parsed) {
      const embedRes = await fetch(
        `https://open.spotify.com/embed/playlist/${encodeURIComponent(spotifyId)}`,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; DayByDayApp/1.0)',
          },
        }
      );
      if (embedRes.ok) {
        const html = await embedRes.text();
        parsed = parseSpotifyEmbedHtml(html);
      }
    }

    if (!parsed || parsed.tracks.length === 0) {
      return {
        success: false,
        error: 'Could not read tracks from that Spotify playlist. Make sure the playlist is set to Public on Spotify.',
      };
    }

    // Deduplicate tracks inside Spotify playlist and reuse any cached YouTube matches from DB
    const existingPl = await prisma.musicPlaylist.findUnique({
      where: { spotifyPlaylistId: spotifyId },
      include: { tracks: true },
    });

    const allLinkedTracks = await prisma.musicTrack.findMany({
      where: { youtubeVideoId: { not: null } },
      select: { spotifyTrackId: true, title: true, artist: true, youtubeVideoId: true },
    });

    const cachedBySpotifyId = new Map<string, string>();
    const cachedByKey = new Map<string, string>();
    if (existingPl) {
      for (const t of existingPl.tracks) {
        if (t.spotifyTrackId && t.youtubeVideoId) {
          cachedBySpotifyId.set(t.spotifyTrackId, t.youtubeVideoId);
        }
      }
    }
    for (const t of allLinkedTracks) {
      if (!t.youtubeVideoId) continue;
      if (t.spotifyTrackId) cachedBySpotifyId.set(t.spotifyTrackId, t.youtubeVideoId);
      cachedByKey.set(normalizeTrackKey(t.title, t.artist), t.youtubeVideoId);
    }

    const seenSpotifyIds = new Set<string>();
    const seenTrackKeys = new Set<string>();
    const dedupedTracks = parsed.tracks.filter((t) => {
      if (t.spotifyTrackId) {
        if (seenSpotifyIds.has(t.spotifyTrackId)) return false;
        seenSpotifyIds.add(t.spotifyTrackId);
      }
      const k = normalizeTrackKey(t.title, t.artist);
      if (seenTrackKeys.has(k)) return false;
      seenTrackKeys.add(k);
      return true;
    });

    const playlist = await prisma.musicPlaylist.upsert({
      where: { spotifyPlaylistId: spotifyId },
      update: {
        name: parsed.name,
        coverUrl: parsed.coverUrl,
      },
      create: {
        name: parsed.name,
        sourceType: 'spotify',
        spotifyPlaylistId: spotifyId,
        coverUrl: parsed.coverUrl,
        createdById: user.id,
      },
    });

    await prisma.musicTrack.deleteMany({ where: { playlistId: playlist.id } });
    await prisma.musicTrack.createMany({
      data: dedupedTracks.map((t, index) => {
        const key = normalizeTrackKey(t.title, t.artist);
        const matchedYt =
          (t.spotifyTrackId ? cachedBySpotifyId.get(t.spotifyTrackId) : undefined) ||
          cachedByKey.get(key) ||
          null;
        return {
          playlistId: playlist.id,
          position: index,
          title: t.title.slice(0, 200),
          artist: t.artist.slice(0, 200),
          coverUrl: t.coverUrl,
          durationSec: t.durationSec,
          spotifyTrackId: t.spotifyTrackId,
          youtubeVideoId: matchedYt,
        };
      }),
    });

    const fullPlaylist = await prisma.musicPlaylist.findUnique({
      where: { id: playlist.id },
      include: { tracks: { orderBy: { position: 'asc' } } },
    });

    await broadcastMusicEvent('playlist-updated', { playlistId: playlist.id });

    return {
      success: true,
      playlist: fullPlaylist
        ? {
            id: fullPlaylist.id,
            name: fullPlaylist.name,
            sourceType: fullPlaylist.sourceType,
            coverUrl: fullPlaylist.coverUrl,
            tracks: fullPlaylist.tracks.map((t) => ({
              id: t.id,
              playlistId: t.playlistId,
              position: t.position,
              title: t.title,
              artist: t.artist,
              coverUrl: t.coverUrl,
              durationSec: t.durationSec,
              youtubeVideoId: t.youtubeVideoId,
            })),
          }
        : undefined,
    };
  } catch (error) {
    console.error('importSpotifyPlaylist error:', error);
    return { success: false, error: 'Failed to import Spotify playlist.' };
  }
}

export async function createCustomPlaylist(name: string): Promise<{
  success: boolean;
  playlist?: MusicPlaylistDTO;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const clean = (name || '').trim().slice(0, 80);
    if (!clean) return { success: false, error: 'Enter a playlist name.' };

    await ensureMusicRoomTables();
    const created = await prisma.musicPlaylist.create({
      data: {
        name: clean,
        sourceType: 'custom',
        createdById: user.id,
      },
    });

    await broadcastMusicEvent('playlist-updated', { playlistId: created.id });
    return {
      success: true,
      playlist: {
        id: created.id,
        name: created.name,
        sourceType: created.sourceType,
        coverUrl: created.coverUrl,
        tracks: [],
      },
    };
  } catch {
    return { success: false, error: 'Could not create playlist.' };
  }
}

export async function addTrackToCustomPlaylist(input: {
  playlistId: number;
  title: string;
  artist: string;
  coverUrl?: string | null;
  youtubeVideoId?: string | null;
  durationSec?: number | null;
}): Promise<{
  success: boolean;
  alreadyExists?: boolean;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureMusicRoomTables();
    const pl = await prisma.musicPlaylist.findUnique({
      where: { id: input.playlistId },
      include: { tracks: { orderBy: { position: 'desc' } } },
    });
    if (!pl) return { success: false, error: 'Playlist not found.' };
    if (pl.sourceType === 'spotify') {
      return { success: false, error: 'Imported Spotify playlists cannot be modified directly.' };
    }

    const key = normalizeTrackKey(input.title, input.artist);
    const exists = pl.tracks.some(
      (t) =>
        (input.youtubeVideoId && t.youtubeVideoId === input.youtubeVideoId) ||
        normalizeTrackKey(t.title, t.artist) === key
    );
    if (exists) {
      return { success: true, alreadyExists: true };
    }

    const nextPos = (pl.tracks[0]?.position ?? -1) + 1;
    let vid = input.youtubeVideoId || null;
    if (!vid) {
      vid = await findCachedYouTubeMatchInDb(input.title, input.artist);
    }

    await prisma.musicTrack.create({
      data: {
        playlistId: pl.id,
        position: nextPos,
        title: input.title.slice(0, 200),
        artist: input.artist.slice(0, 120),
        coverUrl: input.coverUrl || null,
        durationSec: input.durationSec ?? null,
        youtubeVideoId: vid,
      },
    });

    if (!pl.coverUrl && input.coverUrl) {
      await prisma.musicPlaylist.update({
        where: { id: pl.id },
        data: { coverUrl: input.coverUrl },
      });
    }

    await broadcastMusicEvent('playlist-updated', { playlistId: pl.id });
    return { success: true, alreadyExists: false };
  } catch {
    return { success: false, error: 'Could not add song to playlist.' };
  }
}

export async function deleteMusicPlaylist(playlistId: number): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureMusicRoomTables();
    await prisma.musicPlaylist.delete({ where: { id: playlistId } });
    await broadcastMusicEvent('playlist-updated', { deletedPlaylistId: playlistId });
    return { success: true };
  } catch {
    return { success: false, error: 'Could not delete playlist.' };
  }
}

export async function deleteMusicTrack(trackId: number): Promise<{
  success: boolean;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureMusicRoomTables();
    const track = await prisma.musicTrack.findUnique({
      where: { id: trackId },
      include: { playlist: { select: { sourceType: true } } },
    });
    if (!track) return { success: false, error: 'Song not found.' };
    if (track.playlist.sourceType === 'spotify') {
      return { success: false, error: 'Songs inside imported Spotify playlists are protected.' };
    }

    await prisma.musicTrack.delete({ where: { id: trackId } });
    await prisma.musicRoomState.updateMany({
      where: { id: 1, activeTrackId: trackId },
      data: { activeTrackId: null },
    });
    await broadcastMusicEvent('playlist-updated', { deletedTrackId: trackId });
    return { success: true };
  } catch {
    return { success: false, error: 'Could not delete song.' };
  }
}

export async function addYouTubeTrackToRoom(input: {
  youtubeUrl: string;
  playImmediately?: boolean;
  clientId?: string;
}): Promise<{
  success: boolean;
  track?: MusicTrackDTO;
  roomState?: MusicRoomStateDTO;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const videoId = extractYouTubeVideoId(input.youtubeUrl);
    if (!videoId) {
      return { success: false, error: 'Paste a valid YouTube or YouTube Music link.' };
    }

    await ensureMusicRoomTables();

    // Fetch clean title & artist via YouTube oEmbed (no API key needed)
    let title = 'YouTube Track';
    let artist = 'YouTube';
    let coverUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    try {
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(
          `https://www.youtube.com/watch?v=${videoId}`
        )}&format=json`
      );
      if (oembedRes.ok) {
        const meta = (await oembedRes.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        if (meta.title) title = meta.title.trim().slice(0, 200);
        if (meta.author_name) artist = meta.author_name.trim().slice(0, 120);
        if (meta.thumbnail_url) coverUrl = meta.thumbnail_url;
      }
    } catch {
      // Fallback defaults are fine
    }

    const { playlistId: targetPlaylistId, track } = await upsertTrackInSearchedPlaylist(user.id, {
      title,
      artist,
      coverUrl,
      youtubeVideoId: videoId,
    });

    await broadcastMusicEvent('playlist-updated', { playlistId: targetPlaylistId });

    let roomState: MusicRoomStateDTO | undefined;
    if (input.playImmediately !== false) {
      const nowMs = BigInt(Date.now());
      const updatedRoom = await prisma.musicRoomState.upsert({
        where: { id: 1 },
        update: {
          activePlaylistId: targetPlaylistId,
          activeTrackId: track.id,
          youtubeVideoId: videoId,
          trackTitle: track.title,
          trackArtist: track.artist,
          coverUrl: track.coverUrl,
          durationSec: track.durationSec || 0,
          isPlaying: true,
          positionSec: 0,
          playbackUpdatedAt: nowMs,
          updatedByName: user.displayName,
        },
        create: {
          id: 1,
          activePlaylistId: targetPlaylistId,
          activeTrackId: track.id,
          youtubeVideoId: videoId,
          trackTitle: track.title,
          trackArtist: track.artist,
          coverUrl: track.coverUrl,
          durationSec: track.durationSec || 0,
          isPlaying: true,
          positionSec: 0,
          playbackUpdatedAt: nowMs,
          updatedByName: user.displayName,
        },
      });
      roomState = serializeRoomState(updatedRoom, user.id, input.clientId);
      await broadcastMusicEvent('playback-sync', roomState as unknown as Record<string, unknown>);
    }

    return {
      success: true,
      track: {
        id: track.id,
        playlistId: track.playlistId,
        position: track.position,
        title: track.title,
        artist: track.artist,
        coverUrl: track.coverUrl,
        durationSec: track.durationSec,
        youtubeVideoId: track.youtubeVideoId,
      },
      roomState,
    };
  } catch (error) {
    console.error('addYouTubeTrackToRoom error:', error);
    return { success: false, error: 'Failed to add YouTube track.' };
  }
}

export async function attachYouTubeToTrack(
  trackId: number,
  youtubeUrl: string
): Promise<{ success: boolean; youtubeVideoId?: string; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const videoId = extractYouTubeVideoId(youtubeUrl);
    if (!videoId) {
      return { success: false, error: 'Invalid YouTube link.' };
    }

    await ensureMusicRoomTables();
    await prisma.musicTrack.update({
      where: { id: trackId },
      data: { youtubeVideoId: videoId },
    });

    await broadcastMusicEvent('playlist-updated', { trackId });
    return { success: true, youtubeVideoId: videoId };
  } catch {
    return { success: false, error: 'Could not link YouTube URL.' };
  }
}

export interface YouTubeSearchResultDTO {
  videoId: string;
  title: string;
  artist: string;
  coverUrl: string;
}

export async function searchYouTubeTracks(query: string): Promise<{
  success: boolean;
  results?: YouTubeSearchResultDTO[];
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const trimmed = query.trim();
    if (!trimmed) return { success: false, error: 'Type a song name to search.' };

    const apiKey = (process.env.YOUTUBE_API_KEY || '').trim();
    if (!apiKey) {
      return {
        success: false,
        error: 'Add YOUTUBE_API_KEY in Vercel to search songs by name (or paste a YouTube link).',
      };
    }

    const endpoint = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&videoCategoryId=10&maxResults=6&q=${encodeURIComponent(
      trimmed
    )}&key=${encodeURIComponent(apiKey)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(endpoint, { signal: controller.signal }).finally(() => clearTimeout(timer));

    if (!res.ok) {
      return { success: false, error: 'YouTube search quota/API error. Try again or paste a link.' };
    }

    const data = (await res.json()) as {
      items?: Array<{
        id?: { videoId?: string };
        snippet?: { title?: string; channelTitle?: string; thumbnails?: { high?: { url?: string }; medium?: { url?: string } } };
      }>;
    };

    const results: YouTubeSearchResultDTO[] = (data.items || [])
      .filter((item) => Boolean(item.id?.videoId))
      .map((item) => {
        const vid = item.id!.videoId!;
        return {
          videoId: vid,
          title: (item.snippet?.title || 'Track').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'),
          artist: (item.snippet?.channelTitle || 'YouTube').replace(/ - Topic$/i, ''),
          coverUrl:
            item.snippet?.thumbnails?.medium?.url ||
            item.snippet?.thumbnails?.high?.url ||
            `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
        };
      });

    return { success: true, results };
  } catch (error) {
    console.error('searchYouTubeTracks error:', error);
    return { success: false, error: 'Could not search songs right now.' };
  }
}

export async function playYouTubeVideoInRoom(input: {
  videoId: string;
  title: string;
  artist: string;
  coverUrl: string;
  clientId?: string;
}): Promise<{
  success: boolean;
  roomState?: MusicRoomStateDTO;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureMusicRoomTables();

    const { playlistId: activePlaylistId, track: savedTrack } = await upsertTrackInSearchedPlaylist(
      user.id,
      {
        title: input.title,
        artist: input.artist,
        coverUrl: input.coverUrl,
        youtubeVideoId: input.videoId,
      }
    );
    const activeTrackId = savedTrack.id;
    await broadcastMusicEvent('playlist-updated', { playlistId: activePlaylistId });

    const nowMs = BigInt(Date.now());
    const updatedRoom = await prisma.musicRoomState.upsert({
      where: { id: 1 },
      update: {
        activePlaylistId,
        activeTrackId,
        youtubeVideoId: input.videoId,
        trackTitle: input.title.slice(0, 200),
        trackArtist: input.artist.slice(0, 120),
        coverUrl: input.coverUrl,
        durationSec: 0,
        isPlaying: true,
        positionSec: 0,
        playbackUpdatedAt: nowMs,
        updatedByName: user.displayName,
      },
      create: {
        id: 1,
        activePlaylistId,
        activeTrackId,
        youtubeVideoId: input.videoId,
        trackTitle: input.title.slice(0, 200),
        trackArtist: input.artist.slice(0, 120),
        coverUrl: input.coverUrl,
        isPlaying: true,
        positionSec: 0,
        playbackUpdatedAt: nowMs,
        updatedByName: user.displayName,
      },
    });

    const dto = serializeRoomState(updatedRoom, user.id, input.clientId);
    await broadcastMusicEvent('playback-sync', dto as unknown as Record<string, unknown>);
    return { success: true, roomState: dto };
  } catch (error) {
    console.error('playYouTubeVideoInRoom error:', error);
    return { success: false, error: 'Could not play selected song.' };
  }
}

export async function searchYouTubeAndPlay(
  query: string,
  clientId?: string
): Promise<{
  success: boolean;
  roomState?: MusicRoomStateDTO;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const trimmed = query.trim();
    if (!trimmed) return { success: false, error: 'Enter a song name or YouTube link.' };

    // Direct URL shortcut works without any API key
    const directId = extractYouTubeVideoId(trimmed);
    if (directId) {
      return addYouTubeTrackToRoom({ youtubeUrl: trimmed, playImmediately: true, clientId });
    }

    const apiKey = (process.env.YOUTUBE_API_KEY || '').trim();
    if (!apiKey) {
      return {
        success: false,
        error: 'No YOUTUBE_API_KEY configured yet—paste a YouTube link directly or add YOUTUBE_API_KEY in Vercel.',
      };
    }

    const endpoint = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&videoCategoryId=10&maxResults=1&q=${encodeURIComponent(
      trimmed
    )}&key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint);
    if (!res.ok) {
      return { success: false, error: 'YouTube search is temporarily unavailable. You can paste a YouTube link directly!' };
    }

    const data = (await res.json()) as {
      items?: Array<{
        id?: { videoId?: string };
        snippet?: { title?: string; channelTitle?: string; thumbnails?: { high?: { url?: string } } };
      }>;
    };
    const item = data.items?.[0];
    const videoId = item?.id?.videoId;
    if (!videoId) {
      return { success: false, error: 'No matching song found on YouTube.' };
    }

    await ensureMusicRoomTables();
    const nowMs = BigInt(Date.now());
    const updatedRoom = await prisma.musicRoomState.upsert({
      where: { id: 1 },
      update: {
        activeTrackId: null,
        youtubeVideoId: videoId,
        trackTitle: (item.snippet?.title || trimmed).slice(0, 200),
        trackArtist: (item.snippet?.channelTitle || 'YouTube').slice(0, 120),
        coverUrl: item.snippet?.thumbnails?.high?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        durationSec: 0,
        isPlaying: true,
        positionSec: 0,
        playbackUpdatedAt: nowMs,
        updatedByName: user.displayName,
      },
      create: {
        id: 1,
        youtubeVideoId: videoId,
        trackTitle: (item.snippet?.title || trimmed).slice(0, 200),
        trackArtist: (item.snippet?.channelTitle || 'YouTube').slice(0, 120),
        coverUrl: item.snippet?.thumbnails?.high?.url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        isPlaying: true,
        positionSec: 0,
        playbackUpdatedAt: nowMs,
        updatedByName: user.displayName,
      },
    });

    const dto = serializeRoomState(updatedRoom, user.id, clientId);
    await broadcastMusicEvent('playback-sync', dto as unknown as Record<string, unknown>);
    return { success: true, roomState: dto };
  } catch (error) {
    console.error('searchYouTubeAndPlay error:', error);
    return { success: false, error: 'Could not search song right now.' };
  }
}

export async function playTrackInRoom(
  trackId: number,
  clientId?: string
): Promise<{
  success: boolean;
  roomState?: MusicRoomStateDTO;
  youtubeVideoId?: string;
  needsYoutubeLink?: boolean;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureMusicRoomTables();
    const track = await prisma.musicTrack.findUnique({ where: { id: trackId } });
    if (!track) return { success: false, error: 'Track not found.' };

    let videoId = track.youtubeVideoId;
    if (!videoId) {
      videoId = await resolveYouTubeVideoId(track.title, track.artist);
      if (videoId) {
        await prisma.musicTrack.update({
          where: { id: track.id },
          data: { youtubeVideoId: videoId },
        });
      }
    }

    if (!videoId) {
      return {
        success: false,
        needsYoutubeLink: true,
        error: 'Add YOUTUBE_API_KEY in Vercel to auto-play Spotify tracks, or paste a YouTube link for this song.',
      };
    }

    const nowMs = BigInt(Date.now());
    const updatedRoom = await prisma.musicRoomState.upsert({
      where: { id: 1 },
      update: {
        activePlaylistId: track.playlistId,
        activeTrackId: track.id,
        youtubeVideoId: videoId,
        trackTitle: track.title,
        trackArtist: track.artist,
        coverUrl: track.coverUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        durationSec: track.durationSec || 0,
        isPlaying: true,
        positionSec: 0,
        playbackUpdatedAt: nowMs,
        updatedByName: user.displayName,
      },
      create: {
        id: 1,
        activePlaylistId: track.playlistId,
        activeTrackId: track.id,
        youtubeVideoId: videoId,
        trackTitle: track.title,
        trackArtist: track.artist,
        coverUrl: track.coverUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        durationSec: track.durationSec || 0,
        isPlaying: true,
        positionSec: 0,
        playbackUpdatedAt: nowMs,
        updatedByName: user.displayName,
      },
    });

    const dto = serializeRoomState(updatedRoom, user.id, clientId);
    await broadcastMusicEvent('playback-sync', dto as unknown as Record<string, unknown>);
    return { success: true, roomState: dto, youtubeVideoId: videoId };
  } catch (error) {
    console.error('playTrackInRoom error:', error);
    return { success: false, error: 'Could not start track.' };
  }
}

export async function syncRoomPlayback(input: {
  action: 'play' | 'pause' | 'seek' | 'next' | 'prev';
  positionSec: number;
  durationSec?: number;
  clientId?: string;
}): Promise<{
  success: boolean;
  roomState?: MusicRoomStateDTO;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const current = await getOrInitRoomRow();

    if (input.action === 'next' || input.action === 'prev') {
      if (current.activePlaylistId && current.activeTrackId) {
        const tracks = await prisma.musicTrack.findMany({
          where: { playlistId: current.activePlaylistId },
          orderBy: { position: 'asc' },
        });
        const idx = tracks.findIndex((t) => t.id === current.activeTrackId);
        if (tracks.length > 0 && idx >= 0) {
          const nextIdx =
            input.action === 'next'
              ? (idx + 1) % tracks.length
              : (idx - 1 + tracks.length) % tracks.length;
          const res = await playTrackInRoom(tracks[nextIdx].id, input.clientId);
          return { success: res.success, roomState: res.roomState, error: res.error };
        }
      }
      return { success: false, error: 'No playlist queue active to skip.' };
    }

    const nowMs = BigInt(Date.now());
    const cleanPos = Math.max(0, Number(input.positionSec) || 0);
    const nextIsPlaying =
      input.action === 'play'
        ? true
        : input.action === 'pause'
        ? false
        : current.isPlaying;

    const updated = await prisma.musicRoomState.update({
      where: { id: 1 },
      data: {
        isPlaying: nextIsPlaying,
        positionSec: cleanPos,
        ...(input.durationSec && input.durationSec > 0
          ? { durationSec: Math.round(input.durationSec) }
          : {}),
        playbackUpdatedAt: nowMs,
        updatedByName: user.displayName,
      },
    });

    const dto = serializeRoomState(updated, user.id, input.clientId);
    await broadcastMusicEvent('playback-sync', dto as unknown as Record<string, unknown>);
    return { success: true, roomState: dto };
  } catch (error) {
    console.error('syncRoomPlayback error:', error);
    return { success: false, error: 'Sync failed.' };
  }
}

export async function sendMusicChatMessage(
  message: string,
  clientId?: string
): Promise<{
  success: boolean;
  item?: MusicChatDTO;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const clean = message.trim();
    if (!clean) return { success: false, error: 'Message cannot be empty.' };

    await ensureMusicRoomTables();

    const created = await prisma.musicChatMessage.create({
      data: {
        senderId: user.id,
        senderName: user.displayName,
        message: clean.slice(0, 300),
      },
    });

    // Enforce rolling 400-message cap (300-500 range) so old chat auto-rolls off DB cleanly
    const boundary = await prisma.musicChatMessage.findMany({
      orderBy: { id: 'desc' },
      skip: CHAT_ROLLING_LIMIT - 1,
      take: 1,
      select: { id: true },
    });
    if (boundary.length > 0) {
      await prisma.musicChatMessage.deleteMany({
        where: { id: { lt: boundary[0].id } },
      });
    }

    const dto: MusicChatDTO = {
      id: created.id,
      senderId: created.senderId,
      senderName: created.senderName,
      message: created.message,
      createdAt: created.createdAt.toISOString(),
      ...(clientId ? { clientId } : {}),
    };

    await broadcastMusicEvent('chat-message', dto as unknown as Record<string, unknown>);
    return { success: true, item: dto };
  } catch (error) {
    console.error('sendMusicChatMessage error:', error);
    return { success: false, error: 'Could not send message.' };
  }
}

export async function clearMusicChat(): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    await ensureMusicRoomTables();
    await prisma.musicChatMessage.deleteMany({});
    await broadcastMusicEvent('chat-cleared', { clearedBy: user.displayName });
    return { success: true };
  } catch {
    return { success: false, error: 'Could not clear chat.' };
  }
}

export async function pingMusicRoomPresence(active = true): Promise<{
  success: boolean;
  partnerConnected?: boolean;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false };

    const row = await touchUserPresence(user.id, active);
    await broadcastMusicEvent('room-presence', { userId: user.id, active, ts: Date.now() });
    return {
      success: true,
      partnerConnected: isPartnerPresent(row.presenceJson, user.id),
    };
  } catch {
    return { success: false };
  }
}

export async function invitePartnerToMusicRoom(): Promise<{
  success: boolean;
  sentCount?: number;
  error?: string;
}> {
  try {
    const user = await getCurrentUser();
    if (!user) return { success: false, error: 'Not authenticated' };

    const nowMs = Date.now();
    const room = await getOrInitRoomRow();
    await prisma.musicRoomState.update({
      where: { id: 1 },
      data: {
        lastInviteById: user.id,
        lastInviteByName: user.displayName,
        lastInviteAt: BigInt(nowMs),
      },
    });

    await broadcastMusicEvent('room-invite', {
      byId: user.id,
      byName: user.displayName,
      sentAtMs: nowMs,
      trackTitle: room.trackTitle || '',
    });

    const songNote = room.trackTitle ? `Playing "${room.trackTitle}"` : 'Come listen together & chat!';

    const r = await sendWebPush({
      excludeUserId: user.id,
      respectPaused: false,
      timeoutMs: 3000,
      payload: {
        title: `🎧 ${user.displayName} invited you to Two Beats`,
        body: songNote,
        url: '/music',
        tag: 'music-room-invite',
      },
    });

    return { success: true, sentCount: r.sent };
  } catch {
    return { success: false, error: 'Could not send invite.' };
  }
}
