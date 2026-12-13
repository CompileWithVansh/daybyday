'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { PageTransition } from '@/components/PageTransition';
import {
  getMusicRoomSnapshot,
  pollMusicRoomDelta,
  importSpotifyPlaylist,
  createCustomPlaylist,
  addTrackToCustomPlaylist,
  deleteMusicPlaylist,
  deleteMusicTrack,
  addYouTubeTrackToRoom,
  attachYouTubeToTrack,
  searchYouTubeTracks,
  playYouTubeVideoInRoom,
  playTrackInRoom,
  syncRoomPlayback,
  sendMusicChatMessage,
  clearMusicChat,
  invitePartnerToMusicRoom,
  pingMusicRoomPresence,
  type MusicPlaylistDTO,
  type MusicRoomStateDTO,
  type MusicChatDTO,
  type YouTubeSearchResultDTO,
} from '@/actions/music.actions';
import {
  MUSIC_CHANNEL,
  computeSyncedPositionSec,
  extractSpotifyPlaylistId,
  extractYouTubeVideoId,
  formatMusicDuration,
} from '@/lib/music-helpers';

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
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);
  const [roomState, setRoomState] = useState<MusicRoomStateDTO | null>(null);
  const [playlists, setPlaylists] = useState<MusicPlaylistDTO[]>([]);
  const [expandedPlaylistId, setExpandedPlaylistId] = useState<number | null>(null);
  const [messages, setMessages] = useState<MusicChatDTO[]>([]);
  const [pusherActive, setPusherActive] = useState(false);
  const [ytConfigured, setYtConfigured] = useState(false);
  const [partnerConnected, setPartnerConnected] = useState(false);
  const [incomingInvite, setIncomingInvite] = useState<{
    byName: string;
    sentAtMs: number;
    trackTitle?: string;
  } | null>(null);
  const lastHandledInviteAtRef = useRef<number>(0);
  const currentUserIdRef = useRef<number | null>(null);

  // Two clean tabs only: Playlists | Chat (Player moves to bottom on Playlists, top on Chat)
  const [activeTab, setActiveTab] = useState<'playlists' | 'chat'>('playlists');

  // Player & audio unlock state
  const [ytReady, setYtReady] = useState(false);
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);
  const [displayPos, setDisplayPos] = useState(0);
  const [displayDuration, setDisplayDuration] = useState(0);
  const [driftSec, setDriftSec] = useState<number | null>(null);
  const [expandedVideo, setExpandedVideo] = useState(false);

  // Unified bar input (Search song / YT URL / Spotify playlist) + Chat
  const [barInput, setBarInput] = useState('');
  const [barBusy, setBarBusy] = useState(false);
  const [searchResults, setSearchResults] = useState<YouTubeSearchResultDTO[]>([]);
  const [linkingTrackId, setLinkingTrackId] = useState<number | null>(null);
  const [attachUrlInput, setAttachUrlInput] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showNewPlaylistForm, setShowNewPlaylistForm] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [deleteTargetTrack, setDeleteTargetTrack] = useState<{ id: number; title: string } | null>(null);
  const [addToPlaylistSong, setAddToPlaylistSong] = useState<{
    title: string;
    artist: string;
    coverUrl?: string | null;
    youtubeVideoId?: string | null;
    durationSec?: number | null;
  } | null>(null);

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
    setTimeout(() => setFeedback(null), 4500);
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
    let heartbeatInterval: ReturnType<typeof setInterval> | null = null;

    const maybeTriggerInvitePopup = (
      inv: { byId: number; byName: string; sentAtMs: number; trackTitle?: string } | null | undefined,
      myUid: number | null
    ) => {
      if (!inv || !myUid || inv.byId === myUid) return;
      if (Date.now() - inv.sentAtMs > 90_000) return;
      if (inv.sentAtMs <= lastHandledInviteAtRef.current) return;
      lastHandledInviteAtRef.current = inv.sentAtMs;
      setIncomingInvite({
        byName: inv.byName,
        sentAtMs: inv.sentAtMs,
        trackTitle: inv.trackTitle,
      });
    };

    async function init() {
      const snap = await getMusicRoomSnapshot();
      if (!mounted) return;
      if (snap.success) {
        const myUid = snap.currentUserId ?? null;
        currentUserIdRef.current = myUid;
        setCurrentUserId(myUid);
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
          setPartnerConnected(Boolean(snap.roomState.partnerConnected));
          if (snap.roomState.lastInvite) {
            maybeTriggerInvitePopup(
              { ...snap.roomState.lastInvite, trackTitle: snap.roomState.trackTitle },
              myUid
            );
          }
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

            channel.bind('room-presence', (raw: unknown) => {
              const p = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
                userId?: number;
                active?: boolean;
              };
              if (p.userId && p.userId !== currentUserIdRef.current) {
                setPartnerConnected(Boolean(p.active));
              }
            });

            channel.bind('room-invite', (raw: unknown) => {
              const inv = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
                byId: number;
                byName: string;
                sentAtMs: number;
                trackTitle?: string;
              };
              maybeTriggerInvitePopup(inv, currentUserIdRef.current);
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

          heartbeatInterval = setInterval(async () => {
            if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
            const res = await pingMusicRoomPresence(true);
            if (mounted && res.success && res.partnerConnected !== undefined) {
              setPartnerConnected(res.partnerConnected);
            }
          }, 10_000);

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
              const inc = delta.roomState;
              if (inc.partnerConnected !== undefined) {
                setPartnerConnected(inc.partnerConnected);
              }
              if (inc.lastInvite) {
                maybeTriggerInvitePopup(
                  { ...inc.lastInvite, trackTitle: inc.trackTitle },
                  currentUserIdRef.current
                );
              }
              const cur = roomStateRef.current;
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
        showStatus(snap.error || 'Could not load Two Beats');
      }
    }

    init();

    return () => {
      mounted = false;
      if (pusherClient) pusherClient.disconnect();
      if (pollInterval) clearInterval(pollInterval);
      if (heartbeatInterval) clearInterval(heartbeatInterval);
      pingMusicRoomPresence(false).catch(() => {});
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
              showStatus('This upload blocks embedding — pick another search result or link.');
              if (roomStateRef.current?.activeTrackId) {
                setLinkingTrackId(roomStateRef.current.activeTrackId);
              }
            } else {
              showStatus(`Player error (${e.data}). Try another song.`);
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
    if (activeTab === 'chat') {
      chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, activeTab]);

  // Register MediaSession controls + keep Screen Wake Lock while actively playing
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator && roomState?.trackTitle) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: roomState.trackTitle,
          artist: roomState.trackArtist || 'Two Beats',
          artwork: roomState.coverUrl
            ? [{ src: roomState.coverUrl, sizes: '512x512', type: 'image/jpeg' }]
            : [],
        });
        navigator.mediaSession.setActionHandler('play', () => handleTogglePlayPause());
        navigator.mediaSession.setActionHandler('pause', () => handleTogglePlayPause());
        navigator.mediaSession.setActionHandler('previoustrack', () => handleSkip('prev'));
        navigator.mediaSession.setActionHandler('nexttrack', () => handleSkip('next'));
      } catch {}
    }
  });

  useEffect(() => {
    let wakeLock: { release: () => Promise<void> } | null = null;
    const reqWake = async () => {
      if (
        roomState?.isPlaying &&
        typeof navigator !== 'undefined' &&
        'wakeLock' in navigator
      ) {
        try {
          wakeLock = await (
            navigator as unknown as {
              wakeLock: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
            }
          ).wakeLock.request('screen');
        } catch {}
      }
    };
    reqWake();

    const handleVisibilitySync = () => {
      if (document.visibilityState === 'visible') {
        reqWake();
        pollMusicRoomDelta(lastChatIdRef.current).then((res) => {
          if (res.success && res.roomState) {
            applyRemoteRoomState(res.roomState, true);
          }
        });
      }
    };
    document.addEventListener('visibilitychange', handleVisibilitySync);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilitySync);
      wakeLock?.release().catch(() => {});
    };
  }, [roomState?.isPlaying, applyRemoteRoomState]);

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

  // Tapping the center title ("Two Beats 🎧") syncs playback cleanly
  const handleTitleSync = async () => {
    unlockAudioOnGesture();
    const latest = await pollMusicRoomDelta(lastChatIdRef.current);
    if (latest.success && latest.roomState) {
      applyRemoteRoomState(latest.roomState, true);
    } else if (roomStateRef.current) {
      applyRemoteRoomState(roomStateRef.current, true);
    }
    setNeedsTapToPlay(false);
    showStatus('Synced together! ✨');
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

  // Unified bar handler: auto-handles Spotify playlist URL, YouTube URL, OR song name search
  const runUnifiedBarAction = async (mode: 'auto' | 'import') => {
    const val = barInput.trim();
    if (!val || barBusy) return;

    setBarBusy(true);
    try {
      const spotifyId = extractSpotifyPlaylistId(val);
      if (mode === 'import' || spotifyId) {
        if (!spotifyId) {
          showStatus('Paste a Spotify playlist link (open.spotify.com/playlist/...) to import!');
          return;
        }
        const res = await importSpotifyPlaylist(val);
        if (res.success && res.playlist) {
          setBarInput('');
          setSearchResults([]);
          await refreshPlaylists();
          setExpandedPlaylistId(res.playlist.id);
          showStatus(`Imported "${res.playlist.name}" (${res.playlist.tracks.length} songs)! ✨`);
        } else {
          showStatus(res.error || 'Could not import Spotify playlist.');
        }
        return;
      }

      unlockAudioOnGesture();
      if (extractYouTubeVideoId(val)) {
        const res = await addYouTubeTrackToRoom({
          youtubeUrl: val,
          playImmediately: true,
          clientId: clientIdRef.current,
        });
        if (res.success && res.roomState) {
          setBarInput('');
          setSearchResults([]);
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
          showStatus('No songs found. Try another search.');
        }
      } else {
        showStatus(res.error || 'Search unavailable.');
      }
    } finally {
      setBarBusy(false);
    }
  };

  const handlePickSearchResult = async (item: YouTubeSearchResultDTO) => {
    unlockAudioOnGesture();
    const res = await playYouTubeVideoInRoom({
      videoId: item.videoId,
      title: item.title,
      artist: item.artist,
      coverUrl: item.coverUrl,
      clientId: clientIdRef.current,
    });
    if (res.success && res.roomState) {
      applyRemoteRoomState(res.roomState, true);
      setSearchResults([]);
      setBarInput('');
      await refreshPlaylists();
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
    if (!confirm('Clear chat history?')) return;
    const res = await clearMusicChat();
    if (res.success) {
      setMessages([]);
      lastChatIdRef.current = 0;
    }
  };

  const handleCreateCustomPlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPlaylistName.trim();
    if (!clean || creatingPlaylist) return;
    setCreatingPlaylist(true);
    try {
      const res = await createCustomPlaylist(clean);
      if (res.success && res.playlist) {
        setNewPlaylistName('');
        setShowNewPlaylistForm(false);
        await refreshPlaylists();
        setExpandedPlaylistId(res.playlist.id);
        showStatus(`Created "${res.playlist.name}" ✨`);
      } else if (res.error) {
        showStatus(res.error);
      }
    } finally {
      setCreatingPlaylist(false);
    }
  };

  const handleConfirmDeleteTrack = async () => {
    if (!deleteTargetTrack) return;
    const target = deleteTargetTrack;
    setDeleteTargetTrack(null);
    const res = await deleteMusicTrack(target.id);
    if (res.success) {
      await refreshPlaylists();
      showStatus(`Removed "${target.title}"`);
    } else if (res.error) {
      showStatus(res.error);
    }
  };

  const handleSaveSongToPlaylist = async (playlistId: number, playlistName: string) => {
    if (!addToPlaylistSong) return;
    const song = addToPlaylistSong;
    setAddToPlaylistSong(null);
    const res = await addTrackToCustomPlaylist({
      playlistId,
      title: song.title,
      artist: song.artist,
      coverUrl: song.coverUrl,
      youtubeVideoId: song.youtubeVideoId,
      durationSec: song.durationSec,
    });
    if (res.success) {
      await refreshPlaylists();
      showStatus(
        res.alreadyExists
          ? `"${song.title}" is already in "${playlistName}"`
          : `Saved "${song.title}" to "${playlistName}" ✨`
      );
    } else if (res.error) {
      showStatus(res.error);
    }
  };

  const handleInvite = async () => {
    setInviting(true);
    try {
      const res = await invitePartnerToMusicRoom();
      if (res.success) {
        showStatus(
          res.sentCount && res.sentCount > 0
            ? 'Sent in-room & lock-screen invite! 🫶'
            : 'In-room invite sent! 🫶'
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
        <p className="text-pink-300 text-sm font-medium">Tuning Two Beats... 🎧</p>
      </div>
    );
  }

  return (
    <PageTransition>
      <div className="min-h-screen bg-[#0B0B10] text-zinc-100 relative overflow-x-hidden -mb-24">
        {/* Ambient Dark Crystal Glow */}
        <div className="pointer-events-none fixed inset-0 overflow-hidden">
          <div className="absolute -top-24 -left-16 w-72 h-72 rounded-full bg-rose-600/15 blur-3xl" />
          <div className="absolute top-1/3 -right-16 w-72 h-72 rounded-full bg-fuchsia-600/10 blur-3xl" />
        </div>

        <div
          className={`relative z-10 p-3 sm:p-4 max-w-xl mx-auto space-y-3 ${
            activeTab === 'playlists' ? 'pb-28' : 'pb-10'
          }`}
        >
          {/* ROW 1: Aligned Back | Center Title (= Tap to Sync) | Bare Invite Emoji */}
          <div className="flex items-center justify-between gap-2 backdrop-blur-2xl bg-white/[0.06] border border-white/10 rounded-2xl px-3.5 py-2.5 shadow-lg">
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined' && window.history.length > 1) {
                  router.back();
                } else {
                  router.push('/home');
                }
              }}
              className="w-16 flex items-center gap-1 text-pink-300 hover:text-white text-xs font-semibold shrink-0 active:scale-95 transition-all"
              aria-label="Go back"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4 shrink-0">
                <path fillRule="evenodd" d="M17 10a.75.75 0 01-.75.75H5.612l4.158 3.96a.75.75 0 11-1.04 1.08l-5.5-5.25a.75.75 0 010-1.08l5.5-5.25a.75.75 0 111.04 1.08L5.612 9.25H16.25A.75.75 0 0117 10z" clipRule="evenodd" />
              </svg>
              <span>Back</span>
            </button>

            <button
              type="button"
              onClick={handleTitleSync}
              className="flex items-center justify-center gap-2 px-3 py-1 rounded-full hover:bg-white/10 active:scale-95 transition-all whitespace-nowrap"
              title="Tap to sync playback together"
            >
              <span
                className={`w-2.5 h-2.5 rounded-full transition-all shrink-0 ${
                  partnerConnected
                    ? 'bg-emerald-400 shadow-[0_0_8px_#34d399] animate-pulse'
                    : 'bg-zinc-500'
                }`}
              />
              <span className="text-sm font-bold tracking-tight text-white">
                Two Beats 💕
              </span>
              <span
                className={`text-[10px] font-semibold ${
                  partnerConnected ? 'text-emerald-300' : 'text-zinc-400'
                }`}
              >
                {partnerConnected ? 'Connected' : 'Solo'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleInvite}
              disabled={inviting}
              className="w-16 flex items-center justify-end text-pink-200 hover:text-white active:scale-90 transition-all disabled:opacity-50 text-base font-bold shrink-0"
              aria-label="Invite partner"
              title="Invite partner"
            >
              {inviting ? '…' : '🫶+'}
            </button>
          </div>

          {/* In-Room Live Invite Popup (shown immediately if partner taps 🫶+ while she's in Two Beats) */}
          {incomingInvite && (
            <div className="backdrop-blur-2xl bg-gradient-to-r from-pink-500/25 via-rose-500/20 to-fuchsia-500/25 border border-pink-300/40 rounded-2xl p-3 shadow-xl flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-bold text-white flex items-center gap-1.5">
                  <span>🫶</span>
                  <span>{incomingInvite.byName} invited you to listen together!</span>
                </p>
                <p className="text-[11px] text-pink-200 truncate mt-0.5">
                  {incomingInvite.trackTitle ? `Playing "${incomingInvite.trackTitle}"` : 'Tap Sync to join right now'}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIncomingInvite(null);
                    handleTitleSync();
                  }}
                  className="px-3 py-1.5 rounded-xl bg-white text-black text-xs font-bold shadow-sm active:scale-95 transition-all"
                >
                  🔊 Sync Now
                </button>
                <button
                  type="button"
                  onClick={() => setIncomingInvite(null)}
                  className="px-2 py-1.5 rounded-xl bg-white/10 text-zinc-300 text-xs"
                  aria-label="Dismiss invite"
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          {feedback && (
            <div className="p-2 rounded-xl backdrop-blur-xl bg-white/10 border border-pink-400/30 text-xs text-pink-200 text-center font-medium">
              {feedback}
            </div>
          )}

          {/* ROW 2: ONLY Two Tabs (Playlists | Chat) */}
          <div className="flex backdrop-blur-xl bg-white/[0.06] border border-white/10 p-1 rounded-2xl">
            <button
              type="button"
              onClick={() => setActiveTab('playlists')}
              className={`flex-1 py-2 text-xs font-semibold rounded-xl transition-all ${
                activeTab === 'playlists'
                  ? 'bg-white/15 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              🎵 Playlists ({playlists.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className={`flex-1 py-2 text-xs font-semibold rounded-xl transition-all ${
                activeTab === 'chat'
                  ? 'bg-white/15 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              💬 Chat ({messages.length})
            </button>
          </div>

          {/* PERSISTENT PLAYER: In-flow at TOP when on Chat tab, docked flush at BOTTOM when on Playlists tab */}
          <div
            className={
              activeTab === 'chat'
                ? 'relative z-20'
                : 'fixed bottom-3 left-0 right-0 z-40 px-3 pointer-events-none'
            }
          >
            <div
              className={`${
                activeTab === 'chat'
                  ? 'w-full'
                  : 'max-w-xl mx-auto pointer-events-auto shadow-[0_10px_32px_rgba(236,72,153,0.18)]'
              } relative overflow-hidden rounded-2xl backdrop-blur-2xl bg-gradient-to-r from-[#1c1324]/90 via-[#1a1322]/90 to-[#14141e]/90 border border-pink-300/20 ring-1 ring-white/5 px-2.5 pt-2 pb-1.5 space-y-1.5`}
            >
              <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-pink-200/40 to-transparent" />

              {(needsTapToPlay || (!audioUnlocked && roomState?.isPlaying)) && (
                <button
                  type="button"
                  onClick={handleTitleSync}
                  className="w-full py-1 rounded-xl bg-pink-500/25 border border-pink-300/40 text-pink-100 text-[11px] font-semibold"
                >
                  🔊 Tap here to unlock &amp; sync sound
                </button>
              )}

              <div className="flex items-center gap-2.5">
                {/* Compact visible player preview (tap border/corner or use expandedVideo toggle) */}
                <div
                  onClick={() => setExpandedVideo((v) => !v)}
                  className={`relative rounded-xl overflow-hidden bg-black shrink-0 border border-pink-200/20 shadow-sm cursor-pointer transition-all ${
                    expandedVideo ? 'w-24 h-18' : 'w-10 h-10'
                  }`}
                  title="Tap to resize video preview"
                >
                  <div id="yt-sync-player" className="w-full h-full" />
                </div>

                {/* Compact Track Info */}
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-white truncate leading-tight">
                    {roomState?.trackTitle || 'Pick a song 💕'}
                  </p>
                  <div className="flex items-center gap-1.5 text-[10px] text-pink-200/70 mt-0.5 whitespace-nowrap overflow-hidden">
                    <span className="truncate">
                      {roomState?.trackArtist || 'Tap Two Beats to sync'}
                    </span>
                    {roomState?.youtubeVideoId && (
                      <span className="shrink-0 font-mono text-zinc-400">
                        • {formatMusicDuration(displayPos)}/{formatMusicDuration(displayDuration || roomState.durationSec)}
                      </span>
                    )}
                    {driftSec !== null && roomState?.youtubeVideoId && (
                      <span
                        className={`shrink-0 w-1.5 h-1.5 rounded-full ${
                          driftSec <= 1.5 ? 'bg-emerald-400' : 'bg-amber-400'
                        }`}
                        title={driftSec <= 1.5 ? 'In Sync' : `${driftSec}s drift`}
                      />
                    )}
                  </div>
                </div>

                {/* Clean Vector SVG Controls (no orange Android emoji boxes) */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleSkip('prev')}
                    className="w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center text-pink-100/80 hover:text-white active:scale-90 transition-all"
                    aria-label="Previous track"
                  >
                    <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4">
                      <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    onClick={handleTogglePlayPause}
                    disabled={!roomState?.youtubeVideoId}
                    className="w-8 h-8 rounded-full bg-gradient-to-br from-pink-500 to-rose-500 hover:from-pink-400 hover:to-rose-400 text-white flex items-center justify-center shadow-[0_0_14px_rgba(236,72,153,0.45)] active:scale-90 transition-all disabled:opacity-35"
                    aria-label={roomState?.isPlaying ? 'Pause' : 'Play'}
                  >
                    {roomState?.isPlaying ? (
                      <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4">
                        <path d="M7 5h3.5v14H7zm6.5 0H17v14h-3.5z" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4 translate-x-[1px]">
                        <path d="M8 5v14l11-7z" />
                      </svg>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSkip('next')}
                    className="w-7 h-7 rounded-full hover:bg-white/10 flex items-center justify-center text-pink-100/80 hover:text-white active:scale-90 transition-all"
                    aria-label="Next track"
                  >
                    <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4">
                      <path d="M16 6h2v12h-2zm-10 12l8.5-6L6 6z" />
                    </svg>
                  </button>
                </div>
              </div>

              {/* Ultra-thin interactive progress bar */}
              {roomState?.youtubeVideoId && (
                <div className="pt-0.5 flex items-center">
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, Math.floor(displayDuration || roomState.durationSec || 180))}
                    value={Math.min(
                      Math.floor(displayPos),
                      Math.max(1, Math.floor(displayDuration || roomState.durationSec || 180))
                    )}
                    onChange={(e) => handleSeek(Number(e.target.value))}
                    className="w-full accent-pink-400 h-[3px] cursor-pointer rounded-full"
                    aria-label="Seek track position"
                  />
                </div>
              )}
            </div>
          </div>

          {/* TAB 1 CONTENT: ROW 3 (Unified Search + Right-side Import sharing one bar) + Playlists */}
          {activeTab === 'playlists' ? (
            <div className="space-y-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runUnifiedBarAction('auto');
                }}
                className="backdrop-blur-2xl bg-white/[0.06] border border-white/10 rounded-2xl p-2 space-y-2 shadow-md"
              >
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={barInput}
                    onChange={(e) => setBarInput(e.target.value)}
                    placeholder="Search song or link..."
                    className="flex-1 min-w-0 px-3 py-2 text-xs bg-black/40 border border-white/10 rounded-xl text-white placeholder:text-zinc-500 outline-none focus:border-pink-400"
                  />
                  <button
                    type="submit"
                    disabled={!barInput.trim() || barBusy}
                    className="px-3 py-2 bg-pink-500 hover:bg-pink-400 text-white text-xs font-semibold rounded-xl disabled:opacity-45 shrink-0"
                    title="Search / Play"
                  >
                    {barBusy ? '…' : '🔍'}
                  </button>
                  <button
                    type="button"
                    onClick={() => runUnifiedBarAction('import')}
                    disabled={!barInput.trim() || barBusy}
                    className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-xl disabled:opacity-45 shrink-0"
                    title="Import Spotify Playlist"
                  >
                    💚 Import
                  </button>
                </div>

                {searchResults.length > 0 && (
                  <div className="divide-y divide-white/10 max-h-60 overflow-y-auto rounded-xl bg-black/40 border border-white/10">
                    <div className="flex items-center justify-between px-3 py-1.5 text-[10px] text-zinc-400">
                      <span>Search Results</span>
                      <button
                        type="button"
                        onClick={() => setSearchResults([])}
                        className="text-zinc-300 hover:text-white"
                      >
                        ✕ Close
                      </button>
                    </div>
                    {searchResults.map((item) => (
                      <div
                        key={item.videoId}
                        className="flex items-center justify-between gap-2 p-2 hover:bg-white/[0.05]"
                      >
                        <button
                          type="button"
                          onClick={() => handlePickSearchResult(item)}
                          className="flex items-center gap-2.5 flex-1 text-left min-w-0"
                        >
                          <img
                            src={item.coverUrl}
                            alt={item.title}
                            className="w-9 h-9 rounded-lg object-cover shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-white truncate">{item.title}</p>
                            <p className="text-[10px] text-zinc-400 truncate">{item.artist}</p>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setAddToPlaylistSong({
                              title: item.title,
                              artist: item.artist,
                              coverUrl: item.coverUrl,
                              youtubeVideoId: item.videoId,
                            })
                          }
                          className="px-2 py-1 rounded-lg bg-white/10 hover:bg-pink-500 text-[10px] font-semibold text-zinc-200 hover:text-white shrink-0"
                          title="Add to custom playlist"
                        >
                          + Playlist
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </form>

              {linkingTrackId && (
                <form
                  onSubmit={handleAttachYouTube}
                  className="backdrop-blur-xl bg-amber-500/15 border border-amber-400/30 rounded-2xl p-3 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-amber-200">
                      Attach YouTube link for this song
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
                      Play
                    </button>
                  </div>
                </form>
              )}

              {/* New Custom Playlist Header + Form */}
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] font-semibold text-zinc-400">
                  Saved Playlists
                </span>
                <button
                  type="button"
                  onClick={() => setShowNewPlaylistForm((v) => !v)}
                  className="text-[11px] font-semibold text-pink-300 hover:text-white px-2.5 py-1 rounded-lg bg-white/[0.06] border border-white/10"
                >
                  {showNewPlaylistForm ? 'Cancel' : '+ New Playlist'}
                </button>
              </div>

              {showNewPlaylistForm && (
                <form
                  onSubmit={handleCreateCustomPlaylist}
                  className="backdrop-blur-xl bg-white/[0.07] border border-white/15 rounded-2xl p-2.5 flex gap-2"
                >
                  <input
                    type="text"
                    value={newPlaylistName}
                    onChange={(e) => setNewPlaylistName(e.target.value)}
                    placeholder="Playlist name (e.g. Night Vibes)..."
                    className="flex-1 px-3 py-1.5 text-xs bg-black/40 border border-white/10 rounded-xl text-white placeholder:text-zinc-500 outline-none focus:border-pink-400"
                    autoFocus
                  />
                  <button
                    type="submit"
                    disabled={!newPlaylistName.trim() || creatingPlaylist}
                    className="px-3.5 py-1.5 bg-pink-500 hover:bg-pink-400 text-white text-xs font-semibold rounded-xl disabled:opacity-45"
                  >
                    {creatingPlaylist ? '…' : 'Create'}
                  </button>
                </form>
              )}

              {playlists.length === 0 ? (
                <div className="text-center py-10 backdrop-blur-xl bg-white/[0.04] rounded-2xl border border-white/10 text-xs text-zinc-400 space-y-1.5">
                  <p className="text-2xl">🎶</p>
                  <p>No playlists yet.</p>
                  <p className="text-[11px] text-zinc-500">
                    Paste a Spotify playlist link above and tap <strong>💚 Import</strong>!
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
                              {pl.tracks.length} tracks •{' '}
                              {pl.sourceType === 'spotify'
                                ? 'Spotify'
                                : pl.sourceType === 'searched'
                                ? 'History'
                                : 'Custom'}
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
                              <div
                                key={track.id}
                                className={`flex items-center justify-between gap-1 px-3 py-2 transition-colors ${
                                  isCurrent ? 'bg-pink-500/20' : 'hover:bg-white/[0.05]'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => handlePlayTrack(track.id)}
                                  className="flex items-center justify-between gap-2 flex-1 min-w-0 text-left py-0.5"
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
                                <button
                                  type="button"
                                  onClick={() =>
                                    setAddToPlaylistSong({
                                      title: track.title,
                                      artist: track.artist,
                                      coverUrl: track.coverUrl,
                                      youtubeVideoId: track.youtubeVideoId,
                                      durationSec: track.durationSec,
                                    })
                                  }
                                  className="p-1.5 text-xs text-zinc-400 hover:text-pink-300 shrink-0"
                                  aria-label={`Add ${track.title} to custom playlist`}
                                  title="Add to custom playlist"
                                >
                                  +
                                </button>
                                {pl.sourceType !== 'spotify' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDeleteTargetTrack({ id: track.id, title: track.title })
                                    }
                                    className="p-1.5 text-[11px] text-zinc-500 hover:text-rose-400 shrink-0"
                                    aria-label={`Remove ${track.title}`}
                                    title="Delete song"
                                  >
                                    ✕
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            /* TAB 2 CONTENT: Clean Live Chat right under the top player (no search/import bar) */
            <div className="backdrop-blur-2xl bg-white/[0.06] border border-white/10 rounded-2xl p-3 shadow-lg space-y-2.5">
              <div className="flex items-center justify-between border-b border-white/10 pb-2">
                <div>
                  <p className="text-xs font-bold text-white">💬 Room Chat</p>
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

              <div className="h-[22rem] overflow-y-auto space-y-2 pr-1">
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
          )}
        </div>

        {/* Delete Song Confirmation Modal (Yes / No protection) */}
        {deleteTargetTrack && (
          <div
            className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setDeleteTargetTrack(null)}
          >
            <div
              className="w-full max-w-xs backdrop-blur-2xl bg-[#181826]/95 border border-white/15 rounded-3xl p-4 shadow-2xl space-y-3 text-center"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="text-sm font-bold text-white">Delete this song?</p>
              <p className="text-xs text-zinc-400 truncate px-2">
                &ldquo;{deleteTargetTrack.title}&rdquo;
              </p>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setDeleteTargetTrack(null)}
                  className="flex-1 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-zinc-200"
                >
                  No, Keep
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDeleteTrack}
                  className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white"
                >
                  Yes, Delete
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Add Song to Custom Playlist Modal */}
        {addToPlaylistSong && (
          <div
            className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setAddToPlaylistSong(null)}
          >
            <div
              className="w-full max-w-xs backdrop-blur-2xl bg-[#181826]/95 border border-white/15 rounded-3xl p-4 shadow-2xl space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-white truncate">
                  Add &ldquo;{addToPlaylistSong.title}&rdquo;
                </p>
                <button
                  type="button"
                  onClick={() => setAddToPlaylistSong(null)}
                  className="text-zinc-400 hover:text-white text-xs shrink-0"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {playlists.filter((p) => p.sourceType === 'custom').length === 0 ? (
                  <p className="text-[11px] text-zinc-400 py-2 text-center">
                    No custom playlists yet. Create one below!
                  </p>
                ) : (
                  playlists
                    .filter((p) => p.sourceType === 'custom')
                    .map((pl) => (
                      <button
                        key={pl.id}
                        type="button"
                        onClick={() => handleSaveSongToPlaylist(pl.id, pl.name)}
                        className="w-full px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-pink-500/20 border border-white/10 text-left flex items-center justify-between text-xs text-white"
                      >
                        <span className="truncate font-semibold">{pl.name}</span>
                        <span className="text-[10px] text-zinc-400 shrink-0">
                          {pl.tracks.length} tracks
                        </span>
                      </button>
                    ))
                )}
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const clean = newPlaylistName.trim();
                  if (!clean || creatingPlaylist) return;
                  setCreatingPlaylist(true);
                  const res = await createCustomPlaylist(clean);
                  setCreatingPlaylist(false);
                  if (res.success && res.playlist) {
                    setNewPlaylistName('');
                    await handleSaveSongToPlaylist(res.playlist.id, res.playlist.name);
                  }
                }}
                className="flex gap-1.5 pt-1 border-t border-white/10"
              >
                <input
                  type="text"
                  value={newPlaylistName}
                  onChange={(e) => setNewPlaylistName(e.target.value)}
                  placeholder="Or create new playlist..."
                  className="flex-1 px-2.5 py-1.5 text-xs bg-black/40 border border-white/15 rounded-xl text-white placeholder:text-zinc-500 outline-none"
                />
                <button
                  type="submit"
                  disabled={!newPlaylistName.trim() || creatingPlaylist}
                  className="px-3 py-1.5 bg-pink-500 text-white text-xs font-semibold rounded-xl disabled:opacity-45 shrink-0"
                >
                  + Create
                </button>
              </form>
            </div>
          </div>
        )}
      </div>
    </PageTransition>
  );
}
