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
  searchYouTubeTracks,
  playYouTubeVideoInRoom,
  playTrackInRoom,
  syncRoomPlayback,
  sendMusicChatMessage,
  clearMusicChat,
  invitePartnerToMusicRoom,
  type MusicPlaylistDTO,
  type MusicRoomStateDTO,
  type MusicChatDTO,
  type YouTubeSearchResultDTO,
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
  setVolume: (vol: number) => void;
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
            onError?: (e: { data: number }) => void;
          };
        }
      ) => YTPlayerInstance;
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

  // Mobile switch: Playlists (Left) | Chat (Right)
  const [mobileSection, setMobileSection] = useState<'playlists' | 'chat'>('playlists');
  // Collapsible tools panel (so screen stays super clean by default)
  const [openTool, setOpenTool] = useState<'none' | 'search' | 'spotify'>('none');

  // Player & audio unlock state
  const [ytReady, setYtReady] = useState(false);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);
  const [displayPos, setDisplayPos] = useState(0);
  const [displayDuration, setDisplayDuration] = useState(0);
  const [driftSec, setDriftSec] = useState<number | null>(null);
  const [expandedVideo, setExpandedVideo] = useState(false);

  // Inputs & Search Results
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [importingSpotify, setImportingSpotify] = useState(false);
  const [searchOrLinkInput, setSearchOrLinkInput] = useState('');
  const [searchingTrack, setSearchingTrack] = useState(false);
  const [searchResults, setSearchResults] = useState<YouTubeSearchResultDTO[]>([]);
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
    setTimeout(() => setFeedback(null), 5000);
  }, []);

  const unlockAudioOnGesture = useCallback(() => {
    setAudioUnlocked(true);
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        setTimeout(() => ctx.close().catch(() => {}), 300);
      }
    } catch {}

    const player = playerRef.current;
    if (player && ytReadyRef.current) {
      try {
        player.unMute();
        player.setVolume(100);
        if (roomStateRef.current?.isPlaying) {
          player.playVideo();
        }
        setNeedsTapToPlay(false);
      } catch {}
    }
  }, []);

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
        player.unMute();
        player.setVolume(100);
        setTimeout(() => {
          if (playerRef.current && roomStateRef.current?.isPlaying && playerRef.current.getPlayerState() !== 1) {
            setNeedsTapToPlay(true);
          }
        }, 1200);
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
        player.unMute();
        player.setVolume(100);
        player.playVideo();
        setTimeout(() => {
          if (playerRef.current && roomStateRef.current?.isPlaying && playerRef.current.getPlayerState() !== 1) {
            setNeedsTapToPlay(true);
          }
        }, 1100);
      } else if (!next.isPlaying && pState === 1) {
        player.pauseVideo();
        setNeedsTapToPlay(false);
      }
    } catch {}
  }, []);

  const refreshPlaylists = useCallback(async () => {
    const snap = await getMusicRoomSnapshot();
    if (snap.success && snap.playlists) {
      setPlaylists(snap.playlists);
    }
  }, []);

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

  useEffect(() => {
    if (loading) return;

    const createPlayer = () => {
      if (!window.YT || !window.YT.Player || playerRef.current) return;
      const el = document.getElementById('yt-sync-player');
      if (!el) return;

      playerRef.current = new window.YT.Player('yt-sync-player', {
        height: '100%',
        width: '100%',
        videoId: roomStateRef.current?.youtubeVideoId || undefined,
        playerVars: {
          autoplay: 0,
          controls: 1,
          playsinline: 1,
          rel: 0,
          enablejsapi: 1,
          origin: typeof window !== 'undefined' ? window.location.origin : '',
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
              setAudioUnlocked(true);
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
          onError: (e) => {
            if (e.data === 101 || e.data === 150) {
              showStatus('This upload restricts embedded playback — pick another version from search.');
              if (roomStateRef.current?.activeTrackId) {
                setLinkingTrackId(roomStateRef.current.activeTrackId);
              }
            } else {
              showStatus(`Player error (${e.data}). Tap ▾/▴ or pick another version.`);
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
  }, [loading, applyRemoteRoomState, showStatus]);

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

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, mobileSection]);

  const handleTogglePlayPause = async () => {
    unlockAudioOnGesture();
    if (!roomState?.youtubeVideoId) return;
    const player = playerRef.current;
    const pos = player && ytReady ? player.getCurrentTime() || 0 : displayPos;
    const dur = player && ytReady ? player.getDuration() || roomState.durationSec : roomState.durationSec;
    const nextAction = roomState.isPlaying ? 'pause' : 'play';

    if (player && ytReady) {
      if (nextAction === 'play') {
        player.unMute();
        player.setVolume(100);
        player.playVideo();
      } else {
        player.pauseVideo();
      }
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
    unlockAudioOnGesture();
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
    unlockAudioOnGesture();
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
    unlockAudioOnGesture();
    if (!roomStateRef.current) return;
    applyRemoteRoomState(roomStateRef.current, true);
    setNeedsTapToPlay(false);
    showStatus('Synced! 🔄');
  };

  const handlePlayTrack = async (trackId: number) => {
    unlockAudioOnGesture();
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
      showStatus(res.error || 'Paste a YouTube link or add YOUTUBE_API_KEY in Vercel.');
    } else {
      showStatus(res.error || 'Could not play track.');
    }
  };

  const handleAttachYouTube = async (e: React.FormEvent) => {
    e.preventDefault();
    unlockAudioOnGesture();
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
        setOpenTool('none');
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
    unlockAudioOnGesture();
    const val = searchOrLinkInput.trim();
    if (!val || searchingTrack) return;

    setSearchingTrack(true);
    try {
      if (val.includes('youtube.com') || val.includes('youtu.be')) {
        const res = await addYouTubeTrackToRoom({
          youtubeUrl: val,
          playlistId: expandedPlaylistId,
          playImmediately: true,
          clientId: clientIdRef.current,
        });
        if (res.success && res.roomState) {
          setSearchOrLinkInput('');
          setSearchResults([]);
          setOpenTool('none');
          applyRemoteRoomState(res.roomState, true);
          await refreshPlaylists();
        } else {
          showStatus(res.error || 'Could not play that link.');
        }
        return;
      }

      const res = await searchYouTubeTracks(val);
      if (res.success && res.results) {
        setSearchResults(res.results);
        if (res.results.length === 0) {
          showStatus('No embeddable songs found. Try different keywords.');
        }
      } else {
        showStatus(res.error || 'Search unavailable.');
      }
    } finally {
      setSearchingTrack(false);
    }
  };

  const handlePickSearchResult = async (item: YouTubeSearchResultDTO, saveToQueue: boolean) => {
    unlockAudioOnGesture();
    const res = await playYouTubeVideoInRoom({
      videoId: item.videoId,
      title: item.title,
      artist: item.artist,
      coverUrl: item.coverUrl,
      playlistId: expandedPlaylistId,
      saveToPlaylist: saveToQueue,
      clientId: clientIdRef.current,
    });
    if (res.success && res.roomState) {
      applyRemoteRoomState(res.roomState, true);
      if (saveToQueue) await refreshPlaylists();
      showStatus(`Playing "${item.title}"`);
    } else if (res.error) {
      showStatus(res.error);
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
    if (!confirm('Clear Music Room chat history?')) return;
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
            ? 'Lock-screen invite sent! 🎧'
            : 'Room ready — partner needs Lock-Screen Notifications enabled in Settings.'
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
      <div className="min-h-screen bg-[#0B0B10] flex items-center justify-center p-4">
        <p className="text-pink-300 text-sm font-medium">Opening Music Room... 🎧</p>
      </div>
    );
  }

  return (
    <PageTransition>
      {/* Dark Apple Crystal Workspace */}
      <div className="min-h-screen bg-[#0B0B10] text-zinc-100 relative overflow-x-hidden">
        {/* Ambient Soft Glow */}
        <div className="pointer-events-none fixed inset-0 overflow-hidden">
          <div className="absolute -top-24 -left-16 w-72 h-72 rounded-full bg-rose-600/15 blur-3xl" />
          <div className="absolute top-1/3 -right-16 w-72 h-72 rounded-full bg-fuchsia-600/10 blur-3xl" />
        </div>

        <div className="relative z-10 p-3 sm:p-4 pb-60 max-w-5xl mx-auto space-y-3">
          {/* Top Bar */}
          <div className="flex items-center justify-between gap-2 backdrop-blur-2xl bg-white/[0.06] border border-white/10 rounded-2xl px-3.5 py-2.5 shadow-lg">
            <Link
              href="/settings"
              className="text-pink-300 hover:text-white text-xs font-semibold flex items-center gap-1"
            >
              ← Settings
            </Link>
            <h1 className="text-sm font-bold text-white tracking-tight">🎧 Music Room</h1>
            <div className="flex items-center gap-1.5">
              <span
                className={`text-[10px] px-2 py-0.5 rounded-full font-semibold border ${
                  pusherActive
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30'
                    : 'bg-white/10 text-zinc-300 border-white/15'
                }`}
              >
                {pusherActive ? '⚡ Live' : '🔄 Sync'}
              </span>
              <button
                type="button"
                onClick={handleInvite}
                disabled={inviting}
                className="text-[11px] px-2.5 py-1 rounded-full bg-pink-500 hover:bg-pink-400 text-white font-semibold active:scale-95 transition-all disabled:opacity-50"
              >
                {inviting ? '...' : 'Invite'}
              </button>
            </div>
          </div>

          {feedback && (
            <div className="p-2.5 rounded-xl backdrop-blur-xl bg-white/10 border border-pink-400/30 text-xs text-pink-200 text-center font-medium">
              {feedback}
            </div>
          )}

          {/* Compact Action Strip: Mobile Tab Toggle + Collapsible Search / Spotify Buttons */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex md:hidden flex-1 bg-white/[0.06] border border-white/10 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setMobileSection('playlists')}
                className={`flex-1 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                  mobileSection === 'playlists' ? 'bg-white/15 text-white' : 'text-zinc-400'
                }`}
              >
                🎵 Playlists ({playlists.length})
              </button>
              <button
                type="button"
                onClick={() => setMobileSection('chat')}
                className={`flex-1 py-1.5 text-xs font-semibold rounded-lg transition-all ${
                  mobileSection === 'chat' ? 'bg-white/15 text-white' : 'text-zinc-400'
                }`}
              >
                💬 Chat ({messages.length})
              </button>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setOpenTool((t) => (t === 'search' ? 'none' : 'search'))}
                className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-all ${
                  openTool === 'search'
                    ? 'bg-pink-500 text-white border-pink-400'
                    : 'bg-white/[0.06] text-zinc-200 border-white/10 hover:bg-white/10'
                }`}
              >
                🔍 Search
              </button>
              <button
                type="button"
                onClick={() => setOpenTool((t) => (t === 'spotify' ? 'none' : 'spotify'))}
                className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-all ${
                  openTool === 'spotify'
                    ? 'bg-emerald-600 text-white border-emerald-400'
                    : 'bg-white/[0.06] text-zinc-200 border-white/10 hover:bg-white/10'
                }`}
              >
                💚 Import
              </button>
            </div>
          </div>

          {/* Collapsible Drawer 1: Song Search / YouTube Link */}
          {openTool === 'search' && (
            <div className="backdrop-blur-2xl bg-white/[0.07] border border-white/15 rounded-2xl p-3 space-y-2.5 shadow-xl">
              <form onSubmit={handleSearchOrAdd} className="flex gap-2">
                <input
                  type="text"
                  value={searchOrLinkInput}
                  onChange={(e) => setSearchOrLinkInput(e.target.value)}
                  placeholder="Search song name or paste YouTube link..."
                  className="flex-1 px-3 py-2 text-xs bg-black/40 border border-white/15 rounded-xl text-white placeholder:text-zinc-500 outline-none focus:border-pink-400"
                  autoFocus
                />
                <button
                  type="submit"
                  disabled={!searchOrLinkInput.trim() || searchingTrack}
                  className="px-4 py-2 bg-pink-500 text-white text-xs font-semibold rounded-xl disabled:opacity-50"
                >
                  {searchingTrack ? '...' : 'Go'}
                </button>
              </form>

              {!ytConfigured && (
                <p className="text-[11px] text-zinc-400">
                  Add <code className="text-pink-300">YOUTUBE_API_KEY</code> in Vercel to search songs by name (or paste any YouTube URL directly).
                </p>
              )}

              {searchResults.length > 0 && (
                <div className="divide-y divide-white/10 max-h-64 overflow-y-auto rounded-xl bg-black/30">
                  {searchResults.map((item) => (
                    <div
                      key={item.videoId}
                      className="flex items-center justify-between gap-2.5 p-2 hover:bg-white/[0.05]"
                    >
                      <button
                        type="button"
                        onClick={() => handlePickSearchResult(item, false)}
                        className="flex items-center gap-2.5 flex-1 text-left min-w-0"
                      >
                        <img
                          src={item.coverUrl}
                          alt={item.title}
                          className="w-10 h-10 rounded-lg object-cover shrink-0"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">{item.title}</p>
                          <p className="text-[11px] text-zinc-400 truncate">{item.artist}</p>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePickSearchResult(item, true)}
                        className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-pink-500 text-[10px] font-semibold text-zinc-200 hover:text-white shrink-0"
                      >
                        + Queue
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Collapsible Drawer 2: Import Spotify Playlist */}
          {openTool === 'spotify' && (
            <form
              onSubmit={handleImportSpotify}
              className="backdrop-blur-2xl bg-white/[0.07] border border-white/15 rounded-2xl p-3 space-y-2 shadow-xl"
            >
              <p className="text-xs font-semibold text-emerald-300">
                Import Public Spotify Playlist
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={spotifyUrl}
                  onChange={(e) => setSpotifyUrl(e.target.value)}
                  placeholder="https://open.spotify.com/playlist/..."
                  className="flex-1 px-3 py-2 text-xs bg-black/40 border border-white/15 rounded-xl text-white placeholder:text-zinc-500 outline-none focus:border-emerald-400"
                  autoFocus
                />
                <button
                  type="submit"
                  disabled={!spotifyUrl.trim() || importingSpotify}
                  className="px-4 py-2 bg-emerald-600 text-white text-xs font-semibold rounded-xl disabled:opacity-50"
                >
                  {importingSpotify ? '...' : 'Import'}
                </button>
              </div>
            </form>
          )}

          {/* Main Split View: Playlists on LEFT, Live Chat on RIGHT */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-start">
            {/* LEFT: Playlists */}
            <div
              className={`md:col-span-7 space-y-2.5 ${
                mobileSection === 'playlists' ? 'block' : 'hidden md:block'
              }`}
            >
              {linkingTrackId && (
                <form
                  onSubmit={handleAttachYouTube}
                  className="backdrop-blur-xl bg-amber-500/15 border border-amber-400/30 rounded-2xl p-3 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-amber-200">
                      Link YouTube URL for this song
                    </p>
                    <button
                      type="button"
                      onClick={() => setLinkingTrackId(null)}
                      className="text-xs text-amber-300"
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
                      className="flex-1 px-3 py-1.5 text-xs bg-black/40 border border-amber-400/30 rounded-lg text-white outline-none"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 bg-amber-500 text-black text-xs font-bold rounded-lg"
                    >
                      Save &amp; Play
                    </button>
                  </div>
                </form>
              )}

              {playlists.length === 0 ? (
                <div className="text-center py-10 backdrop-blur-xl bg-white/[0.04] rounded-2xl border border-white/10 text-xs text-zinc-400 space-y-2">
                  <p className="text-2xl">🎶</p>
                  <p>No playlists yet.</p>
                  <p className="text-[11px] text-zinc-500">
                    Tap <strong className="text-zinc-300">🔍 Search</strong> or{' '}
                    <strong className="text-emerald-400">💚 Import</strong> above to start!
                  </p>
                </div>
              ) : (
                playlists.map((pl) => {
                  const isOpen = expandedPlaylistId === pl.id;
                  return (
                    <div
                      key={pl.id}
                      className="backdrop-blur-xl bg-white/[0.06] border border-white/10 rounded-2xl overflow-hidden shadow-lg"
                    >
                      <div className="flex items-center justify-between p-3 bg-white/[0.03]">
                        <button
                          type="button"
                          onClick={() => setExpandedPlaylistId(isOpen ? null : pl.id)}
                          className="flex items-center gap-3 flex-1 text-left min-w-0"
                        >
                          <div className="w-10 h-10 rounded-xl overflow-hidden bg-white/10 shrink-0 flex items-center justify-center">
                            {pl.coverUrl ? (
                              <img src={pl.coverUrl} alt={pl.name} className="w-full h-full object-cover" />
                            ) : (
                              <span>🎶</span>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-white truncate">{pl.name}</p>
                            <p className="text-[11px] text-zinc-400">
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
                          className="text-xs text-zinc-500 hover:text-rose-400 px-2 py-1"
                          aria-label={`Delete playlist ${pl.name}`}
                        >
                          🗑️
                        </button>
                      </div>

                      {isOpen && (
                        <div className="divide-y divide-white/[0.06] max-h-96 overflow-y-auto">
                          {pl.tracks.map((track) => {
                            const isCurrent = roomState?.activeTrackId === track.id;
                            return (
                              <button
                                key={track.id}
                                type="button"
                                onClick={() => handlePlayTrack(track.id)}
                                className={`w-full px-3 py-2.5 flex items-center justify-between gap-2 text-left transition-colors ${
                                  isCurrent ? 'bg-pink-500/20' : 'hover:bg-white/[0.05]'
                                }`}
                              >
                                <div className="min-w-0 flex-1">
                                  <p
                                    className={`text-xs font-semibold truncate ${
                                      isCurrent ? 'text-pink-300' : 'text-zinc-100'
                                    }`}
                                  >
                                    {isCurrent ? '▶ ' : ''}
                                    {track.title}
                                  </p>
                                  <p className="text-[11px] text-zinc-400 truncate">
                                    {track.artist || 'Unknown artist'}
                                  </p>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  {track.durationSec ? (
                                    <span className="text-[10px] text-zinc-500 font-mono">
                                      {formatMusicDuration(track.durationSec)}
                                    </span>
                                  ) : null}
                                  <span className="text-xs text-zinc-400">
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

            {/* RIGHT: Live Rolling Chat */}
            <div
              className={`md:col-span-5 ${
                mobileSection === 'chat' ? 'block' : 'hidden md:block'
              }`}
            >
              <div className="backdrop-blur-2xl bg-white/[0.06] border border-white/10 rounded-2xl p-3 shadow-lg space-y-2.5">
                <div className="flex items-center justify-between border-b border-white/10 pb-2">
                  <div>
                    <p className="text-xs font-bold text-white">💬 Live Chat</p>
                    <p className="text-[10px] text-zinc-400">Rolling 400 messages</p>
                  </div>
                  {messages.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearChat}
                      className="text-[11px] text-rose-400 hover:text-rose-300 font-semibold"
                    >
                      Clear 🧹
                    </button>
                  )}
                </div>

                <div className="h-80 md:h-[26rem] overflow-y-auto space-y-2 pr-1">
                  {messages.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center text-zinc-500 text-xs space-y-1">
                      <span className="text-2xl">💬</span>
                      <p>No messages yet. Say hi while listening!</p>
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
                            className={`max-w-[85%] px-3 py-2 rounded-2xl text-xs shadow-sm ${
                              isMine
                                ? 'bg-pink-500 text-white rounded-br-sm'
                                : 'bg-white/10 border border-white/10 text-zinc-100 rounded-bl-sm'
                            }`}
                          >
                            {!isMine && (
                              <p className="text-[10px] font-bold text-pink-300 mb-0.5">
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
                    className="flex-1 px-3 py-2 text-xs sm:text-sm bg-black/40 border border-white/15 rounded-xl text-white placeholder:text-zinc-500 outline-none focus:border-pink-400"
                  />
                  <button
                    type="submit"
                    disabled={!chatInput.trim() || sendingChat}
                    className="px-4 py-2 bg-pink-500 hover:bg-pink-400 text-white text-xs font-semibold rounded-xl disabled:opacity-50 active:scale-95 transition-all"
                  >
                    {sendingChat ? '...' : 'Send'}
                  </button>
                </form>
              </div>
            </div>
          </div>
        </div>

        {/* BOTTOM DOCKED DARK APPLE CRYSTAL PLAYER */}
        <div className="fixed bottom-16 left-0 right-0 z-40 px-3 pb-2 pointer-events-none">
          <div className="max-w-3xl mx-auto pointer-events-auto relative overflow-hidden rounded-3xl backdrop-blur-2xl bg-[#161622]/80 border border-white/15 shadow-[0_12px_40px_rgba(0,0,0,0.65)] ring-1 ring-white/10 p-3 space-y-2">
            {/* Subtle Apple Crystal top specular edge */}
            <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/35 to-transparent" />

            {(needsTapToPlay || (!audioUnlocked && roomState?.isPlaying)) && (
              <button
                type="button"
                onClick={handleForceResync}
                className="w-full py-1.5 rounded-xl bg-amber-400 text-slate-950 text-xs font-bold shadow-sm"
              >
                🔊 Tap to enable &amp; sync audio
              </button>
            )}

            <div className="flex items-center gap-3">
              {/* Live visible YouTube mini-screen inside crystal player */}
              <div
                className={`relative rounded-xl overflow-hidden bg-black shrink-0 border border-white/15 shadow-md transition-all ${
                  expandedVideo ? 'w-32 h-24' : 'w-14 h-11'
                }`}
              >
                <div id="yt-sync-player" className="w-full h-full" />
              </div>

              {/* Track Info */}
              <div className="flex-1 min-w-0">
                <p className="text-xs sm:text-sm font-bold text-white truncate">
                  {roomState?.trackTitle || 'Pick a song or tap Search'}
                </p>
                <p className="text-[11px] text-zinc-400 truncate">
                  {roomState?.trackArtist || 'Nothing playing'}
                </p>
                <div className="flex items-center gap-1.5 text-[10px] text-zinc-400 mt-0.5">
                  {roomState?.updatedByName && <span>By {roomState.updatedByName}</span>}
                  {driftSec !== null && roomState?.youtubeVideoId && (
                    <span className={driftSec <= 1.5 ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
                      • {driftSec <= 1.5 ? '● Synced' : `${driftSec}s drift`}
                    </span>
                  )}
                </div>
              </div>

              {/* Transport */}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => handleSkip('prev')}
                  className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-zinc-200 active:scale-90 text-xs"
                  aria-label="Previous track"
                >
                  ⏮
                </button>
                <button
                  type="button"
                  onClick={handleTogglePlayPause}
                  disabled={!roomState?.youtubeVideoId}
                  className="w-10 h-10 rounded-full bg-white text-black hover:bg-zinc-200 flex items-center justify-center shadow-md active:scale-90 transition-all disabled:opacity-35 text-sm font-bold"
                  aria-label={roomState?.isPlaying ? 'Pause' : 'Play'}
                >
                  {roomState?.isPlaying ? '⏸' : '▶'}
                </button>
                <button
                  type="button"
                  onClick={() => handleSkip('next')}
                  className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-zinc-200 active:scale-90 text-xs"
                  aria-label="Next track"
                >
                  ⏭
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedVideo((v) => !v)}
                  className="w-7 h-7 rounded-full bg-white/10 border border-white/10 flex items-center justify-center text-[10px] text-zinc-300"
                  title="Resize player preview"
                >
                  {expandedVideo ? '▾' : '▴'}
                </button>
              </div>
            </div>

            {roomState?.youtubeVideoId && (
              <div className="flex items-center gap-2 px-0.5">
                <span className="text-[10px] text-zinc-400 font-mono w-8">
                  {formatMusicDuration(displayPos)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(1, Math.floor(displayDuration || roomState.durationSec || 180))}
                  value={Math.min(
                    Math.floor(displayPos),
                    Math.max(1, Math.floor(displayDuration || roomState.durationSec || 180))
                  )}
                  onChange={(e) => handleSeek(Number(e.target.value))}
                  className="flex-1 accent-pink-400 h-1 cursor-pointer"
                  aria-label="Seek track position"
                />
                <span className="text-[10px] text-zinc-400 font-mono w-8 text-right">
                  {formatMusicDuration(displayDuration || roomState.durationSec)}
                </span>
                <button
                  type="button"
                  onClick={handleForceResync}
                  className="text-[10px] px-2 py-0.5 rounded-full bg-white/10 text-zinc-200 border border-white/10"
                >
                  🔄
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </PageTransition>
  );
}
