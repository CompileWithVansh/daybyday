import { describe, it, expect } from 'vitest';
import {
  extractSpotifyPlaylistId,
  extractYouTubeVideoId,
  computeSyncedPositionSec,
  formatMusicDuration,
  parseSpotifyEmbedHtml,
  normalizeTrackKey,
} from './music-helpers';

describe('music-helpers', () => {
  it('extracts Spotify playlist IDs from URLs and URIs', () => {
    expect(
      extractSpotifyPlaylistId('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc')
    ).toBe('37i9dQZF1DXcBWIGoYBM5M');
    expect(extractSpotifyPlaylistId('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M')).toBe(
      '37i9dQZF1DXcBWIGoYBM5M'
    );
    expect(extractSpotifyPlaylistId('invalid')).toBeNull();
  });

  it('extracts YouTube video IDs from watch, share, music, and shorts URLs', () => {
    expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=xyz')).toBe(
      'dQw4w9WgXcQ'
    );
    expect(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=30')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('not-a-url')).toBeNull();
  });

  it('computes exact synced playback position when playing or paused', () => {
    expect(
      computeSyncedPositionSec(
        {
          isPlaying: true,
          positionSec: 40,
          playbackUpdatedAtMs: 10_000,
          durationSec: 200,
        },
        15_500
      )
    ).toBe(45.5);

    expect(
      computeSyncedPositionSec(
        {
          isPlaying: false,
          positionSec: 40,
          playbackUpdatedAtMs: 10_000,
          durationSec: 200,
        },
        25_000
      )
    ).toBe(40);
  });

  it('formats track duration as m:ss', () => {
    expect(formatMusicDuration(0)).toBe('0:00');
    expect(formatMusicDuration(65)).toBe('1:05');
    expect(formatMusicDuration(245)).toBe('4:05');
  });

  it('parses tracks from Spotify embed __NEXT_DATA__ JSON', () => {
    const html = `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          state: {
            data: {
              entity: {
                name: 'Late Night Vibes',
                coverArt: { sources: [{ url: 'https://i.scdn.co/image/cover.jpg' }] },
                trackList: [
                  {
                    uri: 'spotify:track:track123',
                    title: 'Raabta',
                    subtitle: 'Arijit Singh',
                    duration: 243000,
                  },
                ],
              },
            },
          },
        },
      },
    })}</script></html>`;

    expect(parseSpotifyEmbedHtml(html)).toEqual({
      name: 'Late Night Vibes',
      coverUrl: 'https://i.scdn.co/image/cover.jpg',
      tracks: [
        {
          title: 'Raabta',
          artist: 'Arijit Singh',
          coverUrl: 'https://i.scdn.co/image/cover.jpg',
          durationSec: 243,
          spotifyTrackId: 'track123',
        },
      ],
    });
  });

  it('normalizes track titles & artists consistently for deduplication', () => {
    expect(normalizeTrackKey('Kesariya (From "Brahmastra")', 'Pritam, Arijit Singh')).toBe(
      normalizeTrackKey('Kesariya Official Audio', 'Pritam')
    );
  });
});
