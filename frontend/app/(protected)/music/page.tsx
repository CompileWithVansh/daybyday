'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { PageTransition } from '@/components/PageTransition';
import {
  getMusicRoomSnapshot,
  pollMusicRoomDelta,
  importSpotifyPlaylist,
  deleteMusicPlaylist,
  addYouTubeTrackToRoom,
  attachYouTubeToTrack,
  searchYouTubeAndPlay,
  playTrackInRoom,
  syncRoomPlayback,
  sendMusicChatMessage,
  clearMusicChat,
  invitePartnerToMusicRoom,
  type MusicPlaylistDTO,
  type MusicRoomStateDTO,
  type MusicChatDTO,
} from '@/actions/music.actions';
import { computeSyncedPositionSec, formatMusicDuration } from '@/lib/music-helpers';
import { MUSIC_CHANNEL } from '@/lib/realtime';

interface YTPlayerInstance {
  loadVideoById: (opts: { videoId: string; startSeconds?: number }) => void;
  cueVideoById: (opts: { videoId: string; startSeconds?: number }) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        elementId: string,
        options: {
          height?: string | number;
          width?: string | number;
          videoId?: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: () => void;
            onStateChange?: (e: { data: number }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
    Pusher?: new (key: string, opts: { cluster: string }) => {
      subscribe: (channelName: string) => {
        bind: (eventName: string, cb: (data: unknown) => void) => void;
      };
      disconnect: () => void;
    };
  }
}

export default function MusicRoomPage() {
  const [loading, setLoading] = useState(true);
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);
  const [roomState, setRoomState] = useState<MusicRoomStateDTO | null>(null);
  const [playlists, setPlaylists] = useState<MusicPlaylistDTO[]>([]);
  const [expandedPlaylistId, setExpandedPlaylistId] = useState<number | null>(null);
  const [messages, setMessages] = useState<MusicChatDTO[]>([]);
  const [pusherActive, setPusherActive] = useState(false);
  const [ytConfigured, setYtConfigured] = useState(false);

  // Sub-tabs: 'chat' | 'playlists'
  const [roomTab, setRoomTab] = useState<'chat' | 'playlists'>('chat');

  // Player UI state
  const [ytReady, setYtReady] = useState(false);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);
  const [displayPos, setDisplayPos] = useState(0);
  const [displayDuration, setDisplayDuration] = useState(0);
  const [driftSec, setDriftSec] = useState<number | null>(null);
  const [showVideoBox, setShowVideoBox] = useState(false);

  // Inputs
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [importingSpotify, setImportingSpotify] = useState(false);
  const [searchOrLinkInput, setSearchOrLinkInput] = useState('');
  const [searchingTrack, setSearchingTrack] = useState(false);
  const [linkingTrackId, setLinkingTrackId] = useState<number | null>(null);
  const [attachUrlInput, setAttachUrlInput] = useState('');
  const [inviting, setInviting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const playerRef = useRef<YTPlayerInstance | null>(null);
  const loadedVideoIdRef = useRef<string | null>(null);
  const roomStateRef = useRef<MusicRoomStateDTO | null>(null);
  const ytReadyRef = useRef(false);
  const clientIdRef = useRef<string>(
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2)}`
  );
  const lastChatIdRef = useRef<number>(0);
  const chatBottomRef = useRef<HTMLDivElement>(null);
  const suppressEndedRef = useRef<boolean>(false);

  const showStatus = useCallback((msg: string) => {
    setFeedback(msg);
    setTimeout(() => setFeedback(null), 4000);
  }, []);

  // Apply room state onto the YouTube player cleanly with drift threshold (> 1.5s)
  const applyRemoteRoomState = useCallback((next: MusicRoomStateDTO, forceSeek = false) => {
    roomStateRef.current = next;
    setRoomState(next);

    const player = playerRef.current;
    if (!player || !ytReadyRef.current || !next.youtubeVideoId) return;

    const targetPos = computeSyncedPositionSec(
      {
        isPlaying: next.isPlaying,
        positionSec: next.positionSec,
        playbackUpdatedAtMs: next.playbackUpdatedAtMs,
        durationSec: next.durationSec,
      },
      Date.now()
    );

    if (loadedVideoIdRef.current !== next.youtubeVideoId) {
      loadedVideoIdRef.current = next.youtubeVideoId;
      suppressEndedRef.current = true;
      setTimeout(() => {
        suppressEndedRef.current = false;
      }, 1500);

      if (next.isPlaying) {
        player.loadVideoById({ videoId: next.youtubeVideoId, startSeconds: targetPos });
      } else {
        player.cueVideoById({ videoId: next.youtubeVideoId, startSeconds: targetPos });
      }
      setDisplayPos(targetPos);
      setDriftSec(0);
      return;
    }

    try {
      const actual = player.getCurrentTime() || 0;
      const diff = Math.abs(actual - targetPos);
      setDriftSec(Number(diff.toFixed(1)));
      if (forceSeek || diff > 1.5) {
        player.seekTo(targetPos, true);
        setDisplayPos(targetPos);
      }
      const pState = player.getPlayerState();
      if (next.isPlaying && pState !== 1 && pState !== 3) {
        player.playVideo();
        setTimeout(() => {
          if (playerRef.current && roomStateRef.current?.isPlaying && playerRef.current.getPlayerState() !== 1) {
            setNeedsTapToPlay(true);
          }
        }, 900);
      } else if (!next.isPlaying && pState === 1) {
        player.pauseVideo();
        setNeedsTapToPlay(false);
      }
    } catch {
      // Ignore transient player state errors while cueing
    }
  }, []);

  const refreshPlaylists = useCallback(async () => {
    const snap = await getMusicRoomSnapshot();
    if (snap.success && snap.playlists) {
      setPlaylists(snap.playlists);
    }
  }, []);

  // Load initial snapshot + Pusher WebSocket OR 1.8s polling fallback
  useEffect(() => {
    let mounted = true;
    let pusherClient: { disconnect: () => void } | null = null;
    let pollInterval: ReturnType<typeof setInterval> | null = null;

    async function init() {
      const snap = await getMusicRoomSnapshot();
      if (!mounted) return;
      if (snap.success) {
        setCurrentUserId(snap.currentUserId ?? null);
        setYtConfigured(Boolean(snap.youtubeSearchConfigured));
        if (snap.playlists) {
          setPlaylists(snap.playlists);
          if (snap.playlists.length > 0) {
            setExpandedPlaylistId(snap.playlists[0].id);
          }
        }
        if (snap.messages) {
          setMessages(snap.messages);
          lastChatIdRef.current = snap.messages[snap.messages.length - 1]?.id || 0;
        }
        if (snap.roomState) {
          roomStateRef.current = snap.roomState;
          setRoomState(snap.roomState);
        }
        setLoading(false);

        if (snap.pusherConfig) {
          const loadPusher = () => {
            if (!window.Pusher || !mounted) return;
            const client = new window.Pusher(snap.pusherConfig!.key, {
              cluster: snap.pusherConfig!.cluster,
            });
            pusherClient = client;
            const channel = client.subscribe(MUSIC_CHANNEL);

            channel.bind('playback-sync', (raw: unknown) => {
              const payload = (typeof raw === 'string' ? JSON.parse(raw) : raw) as MusicRoomStateDTO;
              if (payload.clientId === clientIdRef.current) return;
              applyRemoteRoomState(payload);
            });

            channel.bind('chat-message', (raw: unknown) => {
              const item = (typeof raw === 'string' ? JSON.parse(raw) : raw) as MusicChatDTO;
              if (item.id > lastChatIdRef.current) {
                lastChatIdRef.current = item.id;
              }
              setMessages((prev) =>
                prev.some((m) => m.id === item.id) ? prev : [...prev, item].slice(-400)
              );
            });

            channel.bind('chat-cleared', () => {
              setMessages([]);
              lastChatIdRef.current = 0;
            });

            channel.bind('playlist-updated', () => {
              refreshPlaylists();
            });

            setPusherActive(true);
          };

          if (window.Pusher) {
            loadPusher();
          } else {
            const script = document.createElement('script');
            script.src = 'https://js.pusher.com/8.3.0/pusher.min.js';
            script.async = true;
            script.onload = loadPusher;
            document.body.appendChild(script);
          }
        } else {
          // Seamless 1.8s polling fallback inside Music Room when Pusher keys are not configured
          pollInterval = setInterval(async () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            const delta = await pollMusicRoomDelta(lastChatIdRef.current);
            if (!mounted || !delta.success) return;

            if (delta.newMessages && delta.newMessages.length > 0) {
              const latest = delta.newMessages[delta.newMessages.length - 1].id;
              lastChatIdRef.current = Math.max(lastChatIdRef.current, latest);
              setMessages((prev) => {
                const seen = new Set(prev.map((m) => m.id));
                const added = delta.newMessages!.filter((m) => !seen.has(m.id));
                return added.length > 0 ? [...prev, ...added].slice(-400) : prev;
              });
            }

            if (delta.roomState) {
              const cur = roomStateRef.current;
              const inc = delta.roomState;
              const changed =
                !cur ||
                cur.youtubeVideoId !== inc.youtubeVideoId ||
                cur.isPlaying !== inc.isPlaying ||
                cur.playbackUpdatedAtMs !== inc.playbackUpdatedAtMs;
              if (changed) {
                applyRemoteRoomState(inc);
              }
            }
          }, 1800);
        }
      } else {
        setLoading(false);
        showStatus(snap.error || 'Could not load Music Room');
      }
    }

    init();

    return () => {
      mounted = false;
      if (pusherClient) pusherClient.disconnect();
      if (pollInterval) clearInterval(pollInterval);
    };
  }, [applyRemoteRoomState, refreshPlaylists, showStatus]);

  // Load YouTube IFrame Player API once on /music mount
  useEffect(() => {
    if (loading) return;

    const createPlayer = () => {
      if (!window.YT || !window.YT.Player || playerRef.current) return;
      const el = document.getElementById('yt-sync-player');
      if (!el) return;

      playerRef.current = new window.YT.Player('yt-sync-player', {
        height: '180',
        width: '100%',
        videoId: roomStateRef.current?.youtubeVideoId || undefined,
        playerVars: {
          autoplay: 0,
          controls: 1,
          playsinline: 1,
          rel: 0,
        },
        events: {
          onReady: () => {
            ytReadyRef.current = true;
            setYtReady(true);
            if (roomStateRef.current?.youtubeVideoId) {
              applyRemoteRoomState(roomStateRef.current, true);
            }
          },
          onStateChange: (event) => {
            if (event.data === 1) {
              setNeedsTapToPlay(false);
            }
            if (event.data === 0 && !suppressEndedRef.current) {
              syncRoomPlayback({
                action: 'next',
                positionSec: 0,
                clientId: clientIdRef.current,
              }).then((res) => {
                if (res.success && res.roomState) {
                  applyRemoteRoomState(res.roomState, true);
                }
              });
            }
          },
        },
      });
    };

    if (window.YT && window.YT.Player) {
      createPlayer();
    } else {
      window.onYouTubeIframeAPIReady = createPlayer;
      if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
        const tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        tag.async = true;
        document.body.appendChild(tag);
      }
    }

    return () => {
      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {}
        playerRef.current = null;
        ytReadyRef.current = false;
      }
    };
  }, [loading, applyRemoteRoomState]);

  // Progress bar & periodic time-drift check while listening together
  useEffect(() => {
    const ticker = setInterval(() => {
      const state = roomStateRef.current;
      const player = playerRef.current;
      if (!state || !state.youtubeVideoId) return;

      const expected = computeSyncedPositionSec(
        {
          isPlaying: state.isPlaying,
          positionSec: state.positionSec,
          playbackUpdatedAtMs: state.playbackUpdatedAtMs,
          durationSec: state.durationSec,
        },
        Date.now()
      );

      if (player && ytReadyRef.current) {
        try {
          const actual = player.getCurrentTime() || 0;
          const dur = player.getDuration() || state.durationSec || 0;
          setDisplayDuration(dur);
          setDisplayPos(state.isPlaying ? actual : expected);
          const diff = Math.abs(actual - expected);
          setDriftSec(Number(diff.toFixed(1)));
          if (state.isPlaying && diff > 2.2) {
            player.seekTo(expected, true);
          }
        } catch {
          setDisplayPos(expected);
        }
      } else {
        setDisplayPos(expected);
      }
    }, 1000);

    return () => clearInterval(ticker);
  }, []);

  // Auto-scroll chat when switching to chat or receiving new messages
  useEffect(() => {
    if (roomTab === 'chat') {
      chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, roomTab]);

  const handleTogglePlayPause = async () => {
    if (!roomState?.youtubeVideoId) return;
    const player = playerRef.current;
    const pos = player && ytReady ? player.getCurrentTime() || 0 : displayPos;
    const dur = player && ytReady ? player.getDuration() || roomState.durationSec : roomState.durationSec;
    const nextAction = roomState.isPlaying ? 'pause' : 'play';

    // Immediate local response
    if (player && ytReady) {
      if (nextAction === 'play') player.playVideo();
      else player.pauseVideo();
    }

    const res = await syncRoomPlayback({
      action: nextAction,
      positionSec: pos,
      durationSec: dur,
      clientId: clientIdRef.current,
    });
    if (res.success && res.roomState) {
      applyRemoteRoomState(res.roomState);
    }
  };

  const handleSeek = async (newSec: number) => {
    if (!roomState?.youtubeVideoId) return;
    if (playerRef.current && ytReady) {
      playerRef.current.seekTo(newSec, true);
    }
    setDisplayPos(newSec);
    const res = await syncRoomPlayback({
      action: 'seek',
      positionSec: newSec,
      durationSec: displayDuration || roomState.durationSec,
      clientId: clientIdRef.current,
    });
    if (res.success && res.roomState) {
      applyRemoteRoomState(res.roomState);
    }
  };

  const handleSkip = async (dir: 'next' | 'prev') => {
    const res = await syncRoomPlayback({
      action: dir,
      positionSec: 0,
      clientId: clientIdRef.current,
    });
    if (res.success && res.roomState) {
      applyRemoteRoomState(res.roomState, true);
    } else if (res.error) {
      showStatus(res.error);
    }
  };

  const handleForceResync = () => {
    if (!roomStateRef.current) return;
    applyRemoteRoomState(roomStateRef.current, true);
    setNeedsTapToPlay(false);
    showStatus('Re-synced playback position! 🔄');
  };

  const handlePlayTrack = async (trackId: number) => {
    const res = await playTrackInRoom(trackId, clientIdRef.current);
    if (res.success && res.roomState) {
      applyRemoteRoomState(res.roomState, true);
      if (res.youtubeVideoId) {
        setPlaylists((prev) =>
          prev.map((pl) => ({
            ...pl,
            tracks: pl.tracks.map((t) =>
              t.id === trackId ? { ...t, youtubeVideoId: res.youtubeVideoId! } : t
            ),
          }))
        );
      }
    } else if (res.needsYoutubeLink) {
      setLinkingTrackId(trackId);
      setAttachUrlInput('');
      showStatus(res.error || 'Paste a YouTube link for this track.');
    } else {
      showStatus(res.error || 'Could not play track.');
    }
  };

  const handleAttachYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkingTrackId || !attachUrlInput.trim()) return;
    const res = await attachYouTubeToTrack(linkingTrackId, attachUrlInput.trim());
    if (res.success && res.youtubeVideoId) {
      const targetId = linkingTrackId;
      setLinkingTrackId(null);
      setAttachUrlInput('');
      await refreshPlaylists();
      await handlePlayTrack(targetId);
    } else {
      showStatus(res.error || 'Invalid YouTube link');
    }
  };

  const handleImportSpotify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!spotifyUrl.trim() || importingSpotify) return;
    setImportingSpotify(true);
    try {
      const res = await importSpotifyPlaylist(spotifyUrl.trim());
      if (res.success && res.playlist) {
        setSpotifyUrl('');
        await refreshPlaylists();
        setExpandedPlaylistId(res.playlist.id);
        showStatus(`Imported "${res.playlist.name}" (${res.playlist.tracks.length} songs)! ✨`);
      } else {
        showStatus(res.error || 'Could not import Spotify playlist.');
      }
    } finally {
      setImportingSpotify(false);
    }
  };

  const handleSearchOrAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchOrLinkInput.trim() || searchingTrack) return;
    setSearchingTrack(true);
    try {
      const val = searchOrLinkInput.trim();
      const res =
        val.includes('youtube.com') || val.includes('youtu.be')
          ? await addYouTubeTrackToRoom({
              youtubeUrl: val,
              playlistId: expandedPlaylistId,
              playImmediately: true,
              clientId: clientIdRef.current,
            })
          : await searchYouTubeAndPlay(val, clientIdRef.current);

      if (res.success && res.roomState) {
        setSearchOrLinkInput('');
        applyRemoteRoomState(res.roomState, true);
        await refreshPlaylists();
      } else {
        showStatus(res.error || 'Could not find/add track.');
      }
    } finally {
      setSearchingTrack(false);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = chatInput.trim();
    if (!clean || sendingChat) return;
    setSendingChat(true);
    try {
      const res = await sendMusicChatMessage(clean, clientIdRef.current);
      if (res.success && res.item) {
        setChatInput('');
        lastChatIdRef.current = Math.max(lastChatIdRef.current, res.item.id);
        setMessages((prev) =>
          prev.some((m) => m.id === res.item!.id) ? prev : [...prev, res.item!].slice(-400)
        );
      } else if (res.error) {
        showStatus(res.error);
      }
    } finally {
      setSendingChat(false);
    }
  };

  const handleClearChat = async () => {
    if (!confirm('Clear Music Room chat history for both of you?')) return;
    const res = await clearMusicChat();
    if (res.success) {
      setMessages([]);
      lastChatIdRef.current = 0;
    }
  };

  const handleInvite = async () => {
    setInviting(true);
    try {
      const res = await invitePartnerToMusicRoom();
      if (res.success) {
        showStatus(
          res.sentCount && res.sentCount > 0
            ? 'Invite sent to partner lock screen! 🎧'
            : 'Room ready (partner has push off/unsubscribed).'
        );
      } else {
        showStatus(res.error || 'Could not send invite.');
      }
    } finally {
      setInviting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-4">
        <p className="text-pink-500 text-sm font-medium">Opening Music Room... 🎧</p>
      </div>
    );
  }

  return (
    <PageTransition>
      <div className="p-4 pb-24 max-w-lg mx-auto space-y-4">
        {/* Top bar */}
        <div className="flex items-center justify-between gap-2">
          <Link
            href="/settings"
            className="text-pink-600 hover:text-pink-800 text-sm font-semibold flex items-center gap-1"
          >
            ← Settings
          </Link>
          <div className="flex items-center gap-1.5">
            <span
              className={`text-[10px] px-2.5 py-0.5 rounded-full font-semibold border ${
                pusherActive
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-pink-50 text-pink-700 border-pink-200'
              }`}
            >
              {pusherActive ? '⚡ Live WebSocket' : '🔄 Live Sync'}
            </span>
            <button
              type="button"
              onClick={handleInvite}
              disabled={inviting}
              className="text-[11px] px-2.5 py-1 rounded-full bg-pink-500 text-white font-semibold hover:bg-pink-600 active:scale-95 transition-all disabled:opacity-50"
            >
              {inviting ? '...' : 'Invite 🎧'}
            </button>
          </div>
        </div>

        {/* Now Playing Spotify-style Card */}
        <div className="bg-gradient-to-br from-rose-950 via-pink-950 to-slate-900 text-white rounded-3xl p-4 shadow-xl space-y-3 border border-pink-900/40">
          <div className="flex items-center gap-3">
            <div className="w-14 h-14 rounded-2xl overflow-hidden bg-pink-900/50 shrink-0 flex items-center justify-center border border-white/10">
              {roomState?.coverUrl ? (
                <img
                  src={roomState.coverUrl}
                  alt={roomState.trackTitle}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-2xl">🎵</span>
              )}
            </div>

            <div className="flex-1 min-w-0">
              <p className="text-sm font-bold truncate">
                {roomState?.trackTitle || 'Nothing playing yet'}
              </p>
              <p className="text-xs text-pink-200/80 truncate">
                {roomState?.trackArtist || 'Import a Spotify playlist or paste a YouTube link'}
              </p>
              <div className="flex items-center gap-2 mt-1 text-[10px] text-pink-200/70">
                {roomState?.updatedByName && <span>Controlled by {roomState.updatedByName}</span>}
                {driftSec !== null && roomState?.youtubeVideoId && (
                  <span>• {driftSec <= 1.5 ? '🟢 In Sync' : `⚡ ${driftSec}s drift`}</span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowVideoBox((v) => !v)}
              className="text-[10px] px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-pink-100 shrink-0"
            >
              {showVideoBox ? 'Hide' : 'Player'}
            </button>
          </div>

          {/* Embedded YouTube player (collapsed compact by default unless opened or needing tap) */}
          <div className={showVideoBox || needsTapToPlay ? 'rounded-xl overflow-hidden bg-black/50' : 'h-0 overflow-hidden opacity-0 pointer-events-none'}>
            <div id="yt-sync-player" />
          </div>

          {needsTapToPlay && (
            <button
              type="button"
              onClick={() => {
                if (playerRef.current) {
                  playerRef.current.unMute();
                  playerRef.current.playVideo();
                }
                handleForceResync();
              }}
              className="w-full py-2 rounded-xl bg-amber-400 text-slate-900 text-xs font-bold shadow animate-pulse"
            >
              🔊 Tap here to start &amp; sync audio on this phone
            </button>
          )}

          {/* Seek Bar */}
          {roomState?.youtubeVideoId && (
            <div className="space-y-1">
              <input
                type="range"
                min={0}
                max={Math.max(1, Math.floor(displayDuration || roomState.durationSec || 180))}
                value={Math.min(
                  Math.floor(displayPos),
                  Math.max(1, Math.floor(displayDuration || roomState.durationSec || 180))
                )}
                onChange={(e) => handleSeek(Number(e.target.value))}
                className="w-full accent-pink-400 h-1.5 cursor-pointer"
                aria-label="Seek track position"
              />
              <div className="flex justify-between text-[10px] text-pink-200/75 font-mono">
                <span>{formatMusicDuration(displayPos)}</span>
                <span>{formatMusicDuration(displayDuration || roomState.durationSec)}</span>
              </div>
            </div>
          )}

          {/* Transport Controls */}
          <div className="flex items-center justify-center gap-4 pt-1">
            <button
              type="button"
              onClick={() => handleSkip('prev')}
              className="p-2 text-pink-200 hover:text-white active:scale-90 transition-all text-lg"
              aria-label="Previous track"
            >
              ⏮️
            </button>
            <button
              type="button"
              onClick={handleTogglePlayPause}
              disabled={!roomState?.youtubeVideoId}
              className="w-12 h-12 rounded-full bg-pink-500 hover:bg-pink-400 text-white font-bold flex items-center justify-center shadow-lg active:scale-95 transition-all disabled:opacity-40 text-lg"
              aria-label={roomState?.isPlaying ? 'Pause' : 'Play'}
            >
              {roomState?.isPlaying ? '⏸' : '▶'}
            </button>
            <button
              type="button"
              onClick={() => handleSkip('next')}
              className="p-2 text-pink-200 hover:text-white active:scale-90 transition-all text-lg"
              aria-label="Next track"
            >
              ⏭️
            </button>
            <button
              type="button"
              onClick={handleForceResync}
              disabled={!roomState?.youtubeVideoId}
              className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-pink-100 disabled:opacity-40"
            >
              🔄 Sync
            </button>
          </div>
        </div>

        {feedback && (
          <div className="p-2.5 rounded-xl bg-pink-50 border border-pink-200 text-xs text-pink-800 text-center font-medium">
            {feedback}
          </div>
        )}

        {/* Sub-Tabs */}
        <div className="flex bg-pink-50 p-1 rounded-xl border border-pink-100">
          <button
            type="button"
            onClick={() => setRoomTab('chat')}
            className={`flex-1 py-2 text-xs font-semibold rounded-lg transition-all ${
              roomTab === 'chat'
                ? 'bg-white text-pink-700 shadow-sm'
                : 'text-pink-400 hover:text-pink-600'
            }`}
          >
            💬 Live Chat ({messages.length})
          </button>
          <button
            type="button"
            onClick={() => setRoomTab('playlists')}
            className={`flex-1 py-2 text-xs font-semibold rounded-lg transition-all ${
              roomTab === 'playlists'
                ? 'bg-white text-pink-700 shadow-sm'
                : 'text-pink-400 hover:text-pink-600'
            }`}
          >
            🎵 Playlists ({playlists.length})
          </button>
        </div>

        {/* Tab 1: Rolling Real-Time Chat */}
        {roomTab === 'chat' ? (
          <div className="bg-white border border-pink-100 rounded-2xl p-3 shadow-sm space-y-3">
            <div className="flex items-center justify-between border-b border-pink-50 pb-2">
              <span className="text-[11px] text-pink-500 font-medium">
                Auto-keeps last 400 messages
              </span>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearChat}
                  className="text-[11px] text-rose-500 hover:text-rose-700 font-semibold"
                >
                  Clear Chat 🧹
                </button>
              )}
            </div>

            <div className="h-72 overflow-y-auto space-y-2 pr-1">
              {messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center text-pink-400 text-xs space-y-1">
                  <span className="text-2xl">💬</span>
                  <p>No messages yet. Say hi while the song plays!</p>
                </div>
              ) : (
                messages.map((m) => {
                  const isMine = currentUserId !== null && m.senderId === currentUserId;
                  return (
                    <div
                      key={m.id}
                      className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[82%] px-3 py-2 rounded-2xl text-xs shadow-sm ${
                          isMine
                            ? 'bg-pink-500 text-white rounded-br-sm'
                            : 'bg-pink-50 border border-pink-100 text-pink-900 rounded-bl-sm'
                        }`}
                      >
                        {!isMine && (
                          <p className="text-[10px] font-bold text-pink-500 mb-0.5">
                            {m.senderName}
                          </p>
                        )}
                        <p className="leading-relaxed break-words">{m.message}</p>
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={chatBottomRef} />
            </div>

            <form onSubmit={handleSendChat} className="flex gap-2 pt-1">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                maxLength={300}
                placeholder="Type a message..."
                className="flex-1 px-3 py-2 text-sm bg-pink-50/50 border border-pink-200 rounded-xl text-pink-900 placeholder:text-pink-300 outline-none focus:border-pink-400"
              />
              <button
                type="submit"
                disabled={!chatInput.trim() || sendingChat}
                className="px-4 py-2 bg-pink-500 hover:bg-pink-600 text-white text-xs font-semibold rounded-xl disabled:opacity-50 active:scale-95 transition-all"
              >
                {sendingChat ? '...' : 'Send'}
              </button>
            </form>
          </div>
        ) : (
          /* Tab 2: Spotify Playlist Import & YouTube Quick Add */
          <div className="space-y-3">
            {/* Search / Paste YouTube link */}
            <form
              onSubmit={handleSearchOrAdd}
              className="bg-white border border-pink-100 rounded-2xl p-3 space-y-2 shadow-sm"
            >
              <label className="text-xs font-bold text-pink-800 block">
                🔍 {ytConfigured ? 'Search Song or Paste YouTube Link' : 'Play via YouTube / YT Music Link'}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={searchOrLinkInput}
                  onChange={(e) => setSearchOrLinkInput(e.target.value)}
                  placeholder={
                    ytConfigured
                      ? 'Song name or https://youtu.be/...'
                      : 'Paste YouTube or YT Music link...'
                  }
                  className="flex-1 px-3 py-2 text-xs bg-pink-50/50 border border-pink-200 rounded-xl text-pink-900 outline-none focus:border-pink-400"
                />
                <button
                  type="submit"
                  disabled={!searchOrLinkInput.trim() || searchingTrack}
                  className="px-3.5 py-2 bg-pink-500 text-white text-xs font-semibold rounded-xl disabled:opacity-50 shrink-0"
                >
                  {searchingTrack ? '...' : 'Play ▶'}
                </button>
              </div>
            </form>

            {/* Import Spotify Playlist */}
            <form
              onSubmit={handleImportSpotify}
              className="bg-white border border-pink-100 rounded-2xl p-3 space-y-2 shadow-sm"
            >
              <label className="text-xs font-bold text-pink-800 block">
                💚 Import Public Spotify Playlist
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={spotifyUrl}
                  onChange={(e) => setSpotifyUrl(e.target.value)}
                  placeholder="https://open.spotify.com/playlist/..."
                  className="flex-1 px-3 py-2 text-xs bg-pink-50/50 border border-pink-200 rounded-xl text-pink-900 outline-none focus:border-pink-400"
                />
                <button
                  type="submit"
                  disabled={!spotifyUrl.trim() || importingSpotify}
                  className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl disabled:opacity-50 shrink-0"
                >
                  {importingSpotify ? 'Importing...' : 'Import'}
                </button>
              </div>
              {!ytConfigured && (
                <p className="text-[11px] text-pink-500">
                  Tip: Add <code>YOUTUBE_API_KEY</code> in Vercel to auto-match every imported Spotify track on 1 tap!
                </p>
              )}
            </form>

            {/* Manual YouTube Link Fallback for an unmatched track */}
            {linkingTrackId && (
              <form
                onSubmit={handleAttachYouTube}
                className="bg-amber-50 border border-amber-200 rounded-2xl p-3 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-amber-900">
                    Paste YouTube URL for this song
                  </p>
                  <button
                    type="button"
                    onClick={() => setLinkingTrackId(null)}
                    className="text-xs text-amber-700"
                  >
                    Cancel
                  </button>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={attachUrlInput}
                    onChange={(e) => setAttachUrlInput(e.target.value)}
                    placeholder="https://www.youtube.com/watch?v=..."
                    className="flex-1 px-3 py-1.5 text-xs bg-white border border-amber-300 rounded-lg outline-none"
                  />
                  <button
                    type="submit"
                    className="px-3 py-1.5 bg-amber-600 text-white text-xs font-semibold rounded-lg"
                  >
                    Save &amp; Play
                  </button>
                </div>
              </form>
            )}

            {/* Playlist List */}
            {playlists.length === 0 ? (
              <div className="text-center py-8 bg-white rounded-2xl border border-pink-100 text-xs text-pink-400">
                No playlists yet. Paste a Spotify playlist link above!
              </div>
            ) : (
              playlists.map((pl) => {
                const isOpen = expandedPlaylistId === pl.id;
                return (
                  <div
                    key={pl.id}
                    className="bg-white border border-pink-100 rounded-2xl overflow-hidden shadow-sm"
                  >
                    <div className="flex items-center justify-between p-3 bg-pink-50/40">
                      <button
                        type="button"
                        onClick={() => setExpandedPlaylistId(isOpen ? null : pl.id)}
                        className="flex items-center gap-3 flex-1 text-left min-w-0"
                      >
                        <div className="w-10 h-10 rounded-lg overflow-hidden bg-pink-100 shrink-0 flex items-center justify-center">
                          {pl.coverUrl ? (
                            <img src={pl.coverUrl} alt={pl.name} className="w-full h-full object-cover" />
                          ) : (
                            <span>🎶</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-pink-900 truncate">{pl.name}</p>
                          <p className="text-[11px] text-pink-500">
                            {pl.tracks.length} tracks • {pl.sourceType === 'spotify' ? 'Spotify' : 'Custom'}
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          if (!confirm(`Remove playlist "${pl.name}"?`)) return;
                          await deleteMusicPlaylist(pl.id);
                          await refreshPlaylists();
                        }}
                        className="text-xs text-pink-400 hover:text-rose-600 px-2 py-1"
                        aria-label={`Delete playlist ${pl.name}`}
                      >
                        🗑️
                      </button>
                    </div>

                    {isOpen && (
                      <div className="divide-y divide-pink-50 max-h-80 overflow-y-auto">
                        {pl.tracks.map((track) => {
                          const isCurrent = roomState?.activeTrackId === track.id;
                          return (
                            <button
                              key={track.id}
                              type="button"
                              onClick={() => handlePlayTrack(track.id)}
                              className={`w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-colors ${
                                isCurrent ? 'bg-pink-100/80' : 'hover:bg-pink-50/60'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <p
                                  className={`text-xs font-semibold truncate ${
                                    isCurrent ? 'text-pink-700' : 'text-pink-950'
                                  }`}
                                >
                                  {isCurrent ? '▶ ' : ''}
                                  {track.title}
                                </p>
                                <p className="text-[11px] text-pink-500 truncate">
                                  {track.artist || 'Unknown artist'}
                                </p>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                {track.durationSec ? (
                                  <span className="text-[10px] text-pink-400 font-mono">
                                    {formatMusicDuration(track.durationSec)}
                                  </span>
                                ) : null}
                                <span className="text-xs">
                                  {track.youtubeVideoId ? '▶' : ytConfigured ? '✨' : '🔗'}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </PageTransition>
  );
}
