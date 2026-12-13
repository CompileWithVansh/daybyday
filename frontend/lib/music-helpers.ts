/**
 * Pure helper utilities for Music Room URL parsing, time matching, and playlist metadata extraction.
 */

export const MUSIC_CHANNEL = 'daybyday-music-room';

export function extractSpotifyPlaylistId(input: string): string | null {
  const clean = (input || '').trim();
  if (!clean) return null;

  const uriMatch = clean.match(/^spotify:playlist:([a-zA-Z0-9]+)$/);
  if (uriMatch) return uriMatch[1];

  const urlMatch = clean.match(/open\.spotify\.com\/(?:embed\/)?playlist\/([a-zA-Z0-9]+)/i);
  if (urlMatch) return urlMatch[1];

  if (/^[a-zA-Z0-9]{16,32}$/.test(clean)) return clean;
  return null;
}

export function extractYouTubeVideoId(input: string): string | null {
  const clean = (input || '').trim();
  if (!clean) return null;

  if (/^[a-zA-Z0-9_-]{11}$/.test(clean)) return clean;

  try {
    const url = new URL(clean);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = url.pathname.replace(/^\//, '').split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.endsWith('youtube.com')) {
      const vParam = url.searchParams.get('v');
      if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) return vParam;
      const pathMatch = url.pathname.match(/\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})/);
      if (pathMatch) return pathMatch[1];
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Computes exact target playback time (in seconds) adjusted for elapsed wall-clock time since last room state update.
 */
export function computeSyncedPositionSec(
  params: {
    isPlaying: boolean;
    positionSec: number;
    playbackUpdatedAtMs: number;
    durationSec?: number | null;
  },
  nowMs: number = Date.now()
): number {
  const base = Math.max(0, Number(params.positionSec) || 0);
  if (!params.isPlaying || !params.playbackUpdatedAtMs) {
    return base;
  }
  const elapsedSec = Math.max(0, (nowMs - params.playbackUpdatedAtMs) / 1000);
  const rawPos = base + elapsedSec;
  if (params.durationSec && params.durationSec > 0) {
    return Math.min(params.durationSec, rawPos);
  }
  return rawPos;
}

export function formatMusicDuration(totalSeconds: number | null | undefined): string {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Normalizes a track title/artist for deduplication across playlists & YouTube matches.
 */
export function normalizeTrackKey(title: string, artist: string = ''): string {
  const cleanTitle = (title || '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\b(official|audio|video|lyrics?|full song|hd|4k|remix|from)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const cleanArtist = (artist || '')
    .toLowerCase()
    .split(',')[0]
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return `${cleanTitle}::${cleanArtist}`;
}

export interface ParsedSpotifyPlaylistPayload {
  name: string;
  coverUrl: string | null;
  tracks: Array<{
    title: string;
    artist: string;
    coverUrl: string | null;
    durationSec: number | null;
    spotifyTrackId: string | null;
  }>;
}

/**
 * Extracts tracklist & metadata from Spotify's public embed __NEXT_DATA__ HTML without requiring an API key.
 */
export function parseSpotifyEmbedHtml(html: string): ParsedSpotifyPlaylistPayload | null {
  const nextDataMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!nextDataMatch) return null;

  try {
    const json = JSON.parse(nextDataMatch[1]) as {
      props?: {
        pageProps?: {
          state?: {
            data?: {
              entity?: {
                name?: string;
                title?: string;
                coverArt?: { sources?: Array<{ url?: string }> };
                trackList?: Array<{
                  uri?: string;
                  title?: string;
                  subtitle?: string;
                  duration?: number;
                }>;
              };
            };
          };
        };
      };
    };

    const entity = json?.props?.pageProps?.state?.data?.entity;
    const rawTracks = entity?.trackList;
    if (!entity || !Array.isArray(rawTracks) || rawTracks.length === 0) {
      return null;
    }

    const coverUrl = entity.coverArt?.sources?.[0]?.url || null;
    const name = (entity.name || entity.title || 'Imported Playlist').trim();

    const tracks = rawTracks
      .map((t) => {
        const uriParts = (t.uri || '').split(':');
        const spotifyTrackId = uriParts.length === 3 ? uriParts[2] : null;
        return {
          title: (t.title || 'Unknown Track').trim(),
          artist: (t.subtitle || '').trim(),
          coverUrl,
          durationSec: typeof t.duration === 'number' ? Math.round(t.duration / 1000) : null,
          spotifyTrackId,
        };
      })
      .filter((t) => t.title.length > 0);

    if (tracks.length === 0) return null;
    return { name, coverUrl, tracks };
  } catch {
    return null;
  }
}
