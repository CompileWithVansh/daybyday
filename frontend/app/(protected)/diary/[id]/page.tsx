'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import { createEntry, updateEntry, getEntryById, uploadMedia } from '@/actions/diary.actions';
import {
  getDiaryInteractions,
  toggleDiaryReaction,
  addDiaryReply,
  DiaryReactionSummary,
  DiaryReplyItem,
} from '@/actions/diary-interactions.actions';
import { getCachedEntries, getCachedPartnerEntries, saveOfflineEntry } from '@/lib/offlineStorage';
import { getIstDateInfo } from '@/lib/calendar-events';
import { clearTabKey } from '@/lib/tabCache';
import { formatDateISO } from '@/lib/utils';

const DRAFT_STORAGE_KEY = 'daybyday_diary_draft_new';
const REACTION_EMOJIS = ['❤️', '🥹', '😂', '🤗', '✨'];

interface ExistingEntry {
  id: number | string;
  title: string;
  content: string;
  mood: string;
  weather: string;
  images: Array<{ id: number; url: string; name: string }>;
  voiceNote: { id: number; url: string; name: string } | null;
  unlockDate?: string | null;
  lockedUntil?: string | null;
  readReceipt?: { seenByName: string; seenAt: string } | null;
  isOffline?: boolean;
}

const moods = [
  { emoji: '😊', label: 'Happy' },
  { emoji: '🥰', label: 'Loved' },
  { emoji: '😌', label: 'Calm' },
  { emoji: '😢', label: 'Sad' },
  { emoji: '😤', label: 'Frustrated' },
  { emoji: '🤗', label: 'Grateful' },
  { emoji: '😴', label: 'Tired' },
  { emoji: '🥳', label: 'Excited' },
];

const weathers = [
  { emoji: '☀️', label: 'Sunny' },
  { emoji: '⛅', label: 'Cloudy' },
  { emoji: '🌧️', label: 'Rainy' },
  { emoji: '❄️', label: 'Snowy' },
  { emoji: '🌙', label: 'Night' },
  { emoji: '🌈', label: 'Rainbow' },
];

export default function DiaryEntryPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const idParam = params.id as string;
  const isNew = idParam === 'new';
  const isReadonly = searchParams.get('readonly') === 'true';

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [mood, setMood] = useState('');
  const [weather, setWeather] = useState('');
  const [date, setDate] = useState(formatDateISO(new Date()));
  const [existingEntry, setExistingEntry] = useState<ExistingEntry | null>(null);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [successMsg, setSuccessMsg] = useState('Saved with love! 💕');
  const [isOffline, setIsOffline] = useState(false);

  // Time Capsule & Read Receipt & Draft & Interactions state
  const [unlockDate, setUnlockDate] = useState('');
  const [lockedUntil, setLockedUntil] = useState<string | null>(null);
  const [readReceipt, setReadReceipt] = useState<{ seenByName: string; seenAt: string } | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const draftHydratedRef = useRef(false);
  const [reactions, setReactions] = useState<DiaryReactionSummary[]>([]);
  const [replies, setReplies] = useState<DiaryReplyItem[]>([]);
  const [replyText, setReplyText] = useState('');
  const [sendingReply, setSendingReply] = useState(false);

  // Image upload state
  const [uploadedImages, setUploadedImages] = useState<Array<{ id: number; url: string; name: string }>>([]);
  const [uploadingImage, setUploadingImage] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);

  // Voice note state
  const [voiceNote, setVoiceNote] = useState<{ id: number; url: string; name: string } | null>(null);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const voiceInputRef = useRef<HTMLInputElement>(null);

  // Monitor online/offline status
  useEffect(() => {
    setIsOffline(typeof window !== 'undefined' && !navigator.onLine);
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Restore unsaved new-entry draft automatically (#8 Auto-Draft Recovery)
  useEffect(() => {
    if (!isNew || isReadonly || typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          (parsed.title || parsed.content || parsed.mood || parsed.weather || parsed.unlockDate)
        ) {
          if (parsed.title) setTitle(parsed.title);
          if (parsed.content) setContent(parsed.content);
          if (parsed.mood) setMood(parsed.mood);
          if (parsed.weather) setWeather(parsed.weather);
          if (parsed.date) setDate(parsed.date);
          if (parsed.unlockDate) setUnlockDate(parsed.unlockDate);
          setDraftRestored(true);
        }
      }
    } catch {
      // Ignore corrupted localStorage draft
    }
    draftHydratedRef.current = true;
  }, [isNew, isReadonly]);

  // Auto-save new-entry draft debounced every 500ms
  useEffect(() => {
    if (!isNew || isReadonly || existingEntry || !draftHydratedRef.current) return;
    if (typeof window === 'undefined') return;

    const timer = setTimeout(() => {
      try {
        const hasContent = Boolean(title.trim() || content.trim() || mood || weather || unlockDate);
        if (!hasContent) {
          localStorage.removeItem(DRAFT_STORAGE_KEY);
        } else {
          localStorage.setItem(
            DRAFT_STORAGE_KEY,
            JSON.stringify({ title, content, mood, weather, date, unlockDate })
          );
        }
      } catch {
        // Ignore storage quota errors
      }
    }, 500);

    return () => clearTimeout(timer);
  }, [isNew, isReadonly, existingEntry, title, content, mood, weather, date, unlockDate]);

  const clearDraftStorage = () => {
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
      } catch {
        // Ignore
      }
    }
    clearTabKey('daybyday_diary_mine_at');
    setDraftRestored(false);
  };

  const handleDiscardDraft = () => {
    clearDraftStorage();
    setTitle('');
    setContent('');
    setMood('');
    setWeather('');
    setUnlockDate('');
    setDate(formatDateISO(new Date()));
  };

  // Load existing entry by ID (handles both offline and server entries)
  useEffect(() => {
    if (isNew) return;

    async function loadEntry() {
      // 1. Check local cached entries first (handles offline IDs and cached server IDs)
      const cachedMine = getCachedEntries();
      const cachedPartner = getCachedPartnerEntries();
      const localMatch = [...cachedMine, ...cachedPartner].find(
        (e) => String(e.id) === String(idParam)
      );

      if (localMatch) {
        setExistingEntry({
          id: localMatch.id,
          title: localMatch.title || '',
          content: localMatch.content || '',
          mood: localMatch.mood || '',
          weather: localMatch.weather || '',
          images: localMatch.images || [],
          voiceNote: localMatch.voiceNote || null,
          unlockDate: localMatch.unlockDate || null,
          lockedUntil: localMatch.lockedUntil || null,
          readReceipt: localMatch.readReceipt || null,
          isOffline: localMatch.isOffline,
        });
        setTitle(localMatch.title || '');
        setContent(localMatch.content || '');
        setMood(localMatch.mood || '');
        setWeather(localMatch.weather || '');
        setDate(localMatch.date);
        setUploadedImages(localMatch.images || []);
        setVoiceNote(localMatch.voiceNote || null);
        setUnlockDate(localMatch.unlockDate || '');
        setLockedUntil(localMatch.lockedUntil || null);
        setReadReceipt(localMatch.readReceipt || null);
        setLoading(false);

        if (localMatch.isOffline) {
          return;
        }
      }

      const entryId = parseInt(idParam, 10);
      if (isNaN(entryId)) {
        if (!localMatch) {
          setError('Entry not found');
          setLoading(false);
        }
        return;
      }

      if (typeof window !== 'undefined' && !navigator.onLine) {
        if (!localMatch) {
          setError('Entry not available offline');
          setLoading(false);
        }
        return;
      }

      try {
        const result = await getEntryById(entryId);
        if (result.success && result.data) {
          const entry = result.data;
          setExistingEntry({
            id: entry.id,
            title: entry.title,
            content: entry.content,
            mood: entry.mood,
            weather: entry.weather,
            images: entry.images || [],
            voiceNote: entry.voiceNote || null,
            unlockDate: entry.unlockDate || null,
            lockedUntil: entry.lockedUntil || null,
            readReceipt: entry.readReceipt || null,
          });
          setTitle(entry.title || '');
          setContent(entry.content || '');
          setMood(entry.mood || '');
          setWeather(entry.weather || '');
          setDate(entry.date);
          setUploadedImages(entry.images || []);
          setVoiceNote(entry.voiceNote || null);
          setUnlockDate(entry.unlockDate || '');
          setLockedUntil(entry.lockedUntil || null);
          setReadReceipt(entry.readReceipt || null);

          if (!entry.lockedUntil) {
            const inter = await getDiaryInteractions(entryId);
            if (inter.success) {
              setReactions(inter.reactions || []);
              setReplies(inter.replies || []);
              if (inter.readReceipt) setReadReceipt(inter.readReceipt);
            }
          }
        } else if (!localMatch) {
          setError(result.error || 'Entry not found');
        }
      } catch {
        if (!localMatch) {
          setError('Could not load entry');
        }
      }
      setLoading(false);
    }
    loadEntry();
  }, [idParam, isNew]);

  // Handle image upload
  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (typeof window !== 'undefined' && !navigator.onLine) {
      setError('Photo upload requires an active internet connection.');
      if (imageInputRef.current) imageInputRef.current.value = '';
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      setError('Photo is too large (max 10 MB).');
      if (imageInputRef.current) imageInputRef.current.value = '';
      return;
    }

    setUploadingImage(true);
    setError(null);

    try {
      const formData = new FormData();
      formData.append('files', file);

      const result = await uploadMedia(formData);
      if (result.success && result.data) {
        setUploadedImages((prev) => [
          ...prev,
          { id: result.data!.id, url: result.data!.url, name: result.data!.name },
        ]);
      } else {
        setError(result.error || 'Failed to upload image');
      }
    } catch {
      setError('Failed to upload image. Please try again.');
    } finally {
      setUploadingImage(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  // Voice recording
  const startRecording = async () => {
    if (typeof window !== 'undefined' && !navigator.onLine) {
      setError('Voice note recording requires an active connection for upload.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredMime =
        typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      const mediaRecorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };

      mediaRecorder.onstop = async () => {
        const mime = mediaRecorder.mimeType || preferredMime || 'audio/webm';
        const ext = mime.includes('mp4') ? 'm4a' : 'webm';
        const audioBlob = new Blob(audioChunksRef.current, { type: mime });
        stream.getTracks().forEach((track) => track.stop());

        if (audioBlob.size === 0) {
          setError('No audio recorded. Please try again.');
          return;
        }

        setUploadingVoice(true);
        setError(null);
        try {
          const formData = new FormData();
          formData.append('files', audioBlob, `voice-note-${date}.${ext}`);

          const result = await uploadMedia(formData);
          if (result.success && result.data) {
            setVoiceNote({ id: result.data.id, url: result.data.url, name: result.data.name });
          } else {
            setError(result.error || 'Failed to upload voice note');
          }
        } catch {
          setError('Failed to upload voice note. Please try again.');
        } finally {
          setUploadingVoice(false);
        }
      };

      mediaRecorder.start();
      setIsRecording(true);
    } catch {
      setError('Microphone access denied. Please allow microphone access.');
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  // Voice file upload fallback
  const handleVoiceFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (typeof window !== 'undefined' && !navigator.onLine) {
      setError('Voice upload requires internet connectivity.');
      if (voiceInputRef.current) voiceInputRef.current.value = '';
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      setError('Audio file is too large (max 10 MB).');
      if (voiceInputRef.current) voiceInputRef.current.value = '';
      return;
    }

    setUploadingVoice(true);
    setError(null);

    try {
      const formData = new FormData();
      formData.append('files', file);

      const result = await uploadMedia(formData);
      if (result.success && result.data) {
        setVoiceNote({ id: result.data.id, url: result.data.url, name: result.data.name });
      } else {
        setError(result.error || 'Failed to upload voice note');
      }
    } catch {
      setError('Failed to upload voice note. Please try again.');
    } finally {
      setUploadingVoice(false);
      if (voiceInputRef.current) voiceInputRef.current.value = '';
    }
  };

  // Save entry (with offline support & automatic offline fallback)
  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSuccess(false);

    const currentlyOffline = typeof window !== 'undefined' && !navigator.onLine;

    // 1. Offline branch: save directly to offline storage
    if (currentlyOffline) {
      const saved = saveOfflineEntry(
        {
          date,
          title,
          content,
          mood,
          weather,
          images: uploadedImages,
          voiceNote,
          unlockDate: unlockDate || null,
        },
        existingEntry ? existingEntry.id : undefined
      );

      clearDraftStorage();
      setExistingEntry({
        id: saved.id,
        title: saved.title,
        content: saved.content,
        mood: saved.mood,
        weather: saved.weather,
        images: saved.images || [],
        voiceNote: saved.voiceNote || null,
        unlockDate: unlockDate || null,
        isOffline: true,
      });

      if (!existingEntry) {
        window.history.replaceState(null, '', `/diary/${saved.id}`);
      }

      setSuccessMsg('Saved offline! 💕 Will automatically sync when online.');
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3500);
      setSaving(false);
      return;
    }

    // 2. Online branch: attempt server save with automatic offline fallback
    try {
      if (existingEntry) {
        const isOfflineId = typeof existingEntry.id === 'string' && existingEntry.id.startsWith('offline_');

        if (isOfflineId) {
          // New offline entry now being saved while online
          const result = await createEntry({
            date,
            title,
            content,
            mood,
            weather,
            images: uploadedImages,
            voiceNote: voiceNote || null,
            unlockDate: unlockDate || null,
            user: 0,
          });

          if (result.success && result.data) {
            clearDraftStorage();
            setExistingEntry({
              id: result.data.id,
              title: result.data.title,
              content: result.data.content,
              mood: result.data.mood,
              weather: result.data.weather,
              images: result.data.images || [],
              voiceNote: result.data.voiceNote || null,
              unlockDate: result.data.unlockDate || null,
              isOffline: false,
            });
            window.history.replaceState(null, '', `/diary/${result.data.id}`);
            saveOfflineEntry(
              { date, title, content, mood, weather, images: uploadedImages, voiceNote, unlockDate: result.data.unlockDate || null },
              result.data.id
            );
            setSuccessMsg('Saved with love! 💕');
            setSuccess(true);
            setTimeout(() => setSuccess(false), 3000);
          } else {
            // Save offline
            saveOfflineEntry(
              { date, title, content, mood, weather, images: uploadedImages, voiceNote, unlockDate: unlockDate || null },
              existingEntry.id
            );
            setSuccessMsg('Saved offline! Will sync automatically. 💕');
            setSuccess(true);
            setTimeout(() => setSuccess(false), 3000);
          }
        } else {
          // Existing server entry
          const result = await updateEntry(Number(existingEntry.id), {
            title,
            content,
            mood,
            weather,
            images: uploadedImages,
            voiceNote: voiceNote || null,
            unlockDate: unlockDate || null,
          });

          if (!result.success) {
            saveOfflineEntry(
              { date, title, content, mood, weather, images: uploadedImages, voiceNote, unlockDate: unlockDate || null },
              existingEntry.id
            );
            setSuccessMsg('Saved offline! Will sync when connected. 💕');
            setSuccess(true);
            setTimeout(() => setSuccess(false), 3000);
          } else {
            clearDraftStorage();
            setSuccessMsg('Saved with love! 💕');
            setSuccess(true);
            setTimeout(() => setSuccess(false), 3000);
          }
        }
      } else {
        // Brand new entry
        const result = await createEntry({
          date,
          title,
          content,
          mood,
          weather,
          images: uploadedImages,
          voiceNote: voiceNote || null,
          unlockDate: unlockDate || null,
          user: 0,
        });

        if (!result.success) {
          // Network failure: save offline
          const saved = saveOfflineEntry({
            date,
            title,
            content,
            mood,
            weather,
            images: uploadedImages,
            voiceNote,
            unlockDate: unlockDate || null,
          });
          clearDraftStorage();
          setExistingEntry({
            id: saved.id,
            title: saved.title,
            content: saved.content,
            mood: saved.mood,
            weather: saved.weather,
            images: saved.images || [],
            voiceNote: saved.voiceNote || null,
            unlockDate: unlockDate || null,
            isOffline: true,
          });
          window.history.replaceState(null, '', `/diary/${saved.id}`);
          setSuccessMsg('Saved offline! Will sync automatically. 💕');
          setSuccess(true);
          setTimeout(() => setSuccess(false), 3500);
        } else {
          clearDraftStorage();
          setSuccessMsg('Saved with love! 💕');
          setSuccess(true);
          if (result.data) {
            setExistingEntry({
              id: result.data.id,
              title: result.data.title,
              content: result.data.content,
              mood: result.data.mood,
              weather: result.data.weather,
              images: result.data.images || [],
              voiceNote: result.data.voiceNote || null,
              unlockDate: result.data.unlockDate || null,
              isOffline: false,
            });
            window.history.replaceState(null, '', `/diary/${result.data.id}`);
          }
          setTimeout(() => setSuccess(false), 3000);
        }
      }
    } catch {
      // Uncaught exception (e.g. lost connection mid-flight) -> save offline
      const saved = saveOfflineEntry(
        { date, title, content, mood, weather, images: uploadedImages, voiceNote, unlockDate: unlockDate || null },
        existingEntry ? existingEntry.id : undefined
      );
      clearDraftStorage();
      setExistingEntry({
        id: saved.id,
        title: saved.title,
        content: saved.content,
        mood: saved.mood,
        weather: saved.weather,
        images: saved.images || [],
        voiceNote: saved.voiceNote || null,
        unlockDate: unlockDate || null,
        isOffline: true,
      });
      setSuccessMsg('Saved offline! Will sync when connected. 💕');
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3500);
    }

    setSaving(false);
  };

  const handleToggleReaction = async (emoji: string) => {
    if (!existingEntry || typeof existingEntry.id !== 'number' || isOffline) return;
    const entryId = existingEntry.id;

    setReactions((prev) => {
      const existing = prev.find((r) => r.emoji === emoji);
      if (existing) {
        if (existing.byMe) {
          const nextCount = existing.count - 1;
          return nextCount <= 0
            ? prev.filter((r) => r.emoji !== emoji)
            : prev.map((r) =>
                r.emoji === emoji ? { ...r, count: nextCount, byMe: false } : r
              );
        }
        return prev.map((r) =>
          r.emoji === emoji ? { ...r, count: r.count + 1, byMe: true } : r
        );
      }
      return [...prev, { emoji, count: 1, byMe: true, names: ['You'] }];
    });

    const res = await toggleDiaryReaction(entryId, emoji);
    if (res.success) {
      const inter = await getDiaryInteractions(entryId);
      if (inter.success && inter.reactions) {
        setReactions(inter.reactions);
      }
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!existingEntry || typeof existingEntry.id !== 'number' || isOffline) return;
    const msg = replyText.trim();
    if (!msg || sendingReply) return;

    setSendingReply(true);
    setError(null);
    try {
      const res = await addDiaryReply(existingEntry.id, msg);
      if (res.success) {
        setReplyText('');
        if (res.reply) {
          setReplies((prev) => [...prev, res.reply!]);
        } else {
          const inter = await getDiaryInteractions(existingEntry.id);
          if (inter.success && inter.replies) {
            setReplies(inter.replies);
          }
        }
      } else {
        setError(res.error || 'Could not send P.S. note');
      }
    } catch {
      setError('Could not send P.S. note right now. Please try again.');
    } finally {
      setSendingReply(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <motion.p
          className="text-pink-400 font-cursive text-lg"
          animate={{ opacity: [0.4, 1, 0.4] }}
          transition={{ repeat: Infinity, duration: 1.5 }}
        >
          Opening your diary... 💕
        </motion.p>
      </div>
    );
  }

  // Format date nicely for the header
  const formattedDate = new Date(date + 'T00:00:00').toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  return (
    <div className="diary-bg min-h-screen">
      {/* Floating hearts background */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        {[...Array(4)].map((_, i) => (
          <span
            key={i}
            className="floating-heart absolute text-pink-200 text-lg"
            style={{
              left: `${15 + i * 25}%`,
              animationDelay: `${i * 1.5}s`,
              bottom: '-20px',
            }}
          >
            ♡
          </span>
        ))}
      </div>

      <div className="relative z-10 p-4 pb-28 space-y-5 max-w-lg mx-auto">
        {/* Header with back button */}
        <div className="flex items-center justify-between pt-2">
          <button
            onClick={() => router.push('/diary')}
            className="text-pink-500 hover:text-pink-700 transition-colors flex items-center gap-1 min-h-[44px]"
            aria-label="Back to diary"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-5 h-5">
              <path fillRule="evenodd" d="M17 10a.75.75 0 01-.75.75H5.612l4.158 3.96a.75.75 0 11-1.04 1.08l-5.5-5.25a.75.75 0 010-1.08l5.5-5.25a.75.75 0 111.04 1.08L5.612 9.25H16.25A.75.75 0 0117 10z" clipRule="evenodd" />
            </svg>
            <span className="text-sm font-medium">Diary</span>
          </button>

          <div className="flex items-center gap-2">
            {isOffline && (
              <span className="text-xs bg-amber-100 text-amber-800 border border-amber-200 px-3 py-1 rounded-full font-medium flex items-center gap-1.5 shadow-sm">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                Offline
              </span>
            )}
            {existingEntry?.isOffline && (
              <span className="text-xs bg-pink-100 text-pink-700 px-3 py-1 rounded-full font-medium">
                Pending Sync ⏳
              </span>
            )}
            {isReadonly ? (
              <span className="text-xs bg-pink-200 text-pink-700 px-3 py-1 rounded-full font-medium">
                Read Only
              </span>
            ) : readReceipt ? (
              <span
                className="text-[11px] bg-emerald-50 border border-emerald-200 text-emerald-700 px-2.5 py-1 rounded-full font-medium"
                title={`Opened on ${new Date(readReceipt.seenAt).toLocaleString()}`}
              >
                ✓ Seen by {readReceipt.seenByName} 💕
              </span>
            ) : null}
          </div>
        </div>

        {/* Auto-Draft Restored Banner (#8) */}
        {!isReadonly && isNew && draftRestored && (
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
            <span>✨ Unsaved draft recovered automatically</span>
            <button
              type="button"
              onClick={handleDiscardDraft}
              className="px-2.5 py-1 bg-white border border-amber-300 rounded-lg font-medium text-amber-700 hover:bg-amber-100"
            >
              Discard
            </button>
          </div>
        )}

        {/* Sealed Time Capsule View (#4) */}
        {isReadonly && lockedUntil ? (
          <div className="bg-white/90 border border-pink-200 rounded-3xl p-6 text-center space-y-4 shadow-md my-6">
            <div className="text-5xl">💌🔒</div>
            <div className="space-y-1">
              <h2 className="font-cursive text-2xl text-pink-700">
                {title || 'A sealed letter for you'}
              </h2>
              <p className="text-xs text-pink-400">From your partner, sealed with love</p>
            </div>
            <div className="bg-pink-50 border border-pink-100 rounded-2xl p-4 space-y-1">
              <p className="text-sm font-semibold text-pink-700">
                Opens on{' '}
                {new Date(lockedUntil + 'T00:00:00').toLocaleDateString('en-US', {
                  weekday: 'short',
                  month: 'long',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </p>
              <p className="text-xs text-pink-500">
                You&apos;ll get a lock-screen notification at 8:00 AM IST when it unlocks! ✨
              </p>
            </div>
            <button
              type="button"
              onClick={() => router.push('/diary')}
              className="px-6 py-2.5 bg-gradient-to-r from-pink-400 to-pink-500 text-white text-sm font-semibold rounded-xl shadow"
            >
              Back to Diary
            </button>
          </div>
        ) : (
        <>

        {/* Beautiful date header */}
        <motion.div
          className="text-center space-y-1"
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
        >
          <h1 className="font-cursive text-3xl sm:text-4xl text-pink-700">
            {formattedDate}
          </h1>
          <p className="text-pink-400 text-sm">
            {isReadonly ? 'From your partner, with love...' : 'Dear Diary...'}
          </p>
        </motion.div>

        {/* Title Input */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
        >
          {isReadonly ? (
            title && (
              <h2 className="font-cursive text-2xl text-pink-800 text-center border-b border-pink-200 pb-2">
                {title}
              </h2>
            )
          ) : (
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Give this entry a title..."
              className="w-full text-xl font-cursive text-pink-800 placeholder:text-pink-300 bg-transparent border-0 border-b-2 border-pink-200 focus:border-pink-400 outline-none py-2 px-1 transition-colors text-center"
              aria-label="Entry title"
            />
          )}
        </motion.div>

        {/* Mood Selector */}
        <motion.div
          className="space-y-2"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
        >
          <label className="text-sm font-semibold text-pink-700">How are you feeling?</label>
          <div className="flex flex-wrap gap-2 justify-center">
            {moods.map((m) => (
              <button
                key={m.emoji}
                type="button"
                onClick={() => !isReadonly && setMood(m.emoji)}
                disabled={isReadonly}
                className={`flex flex-col items-center gap-0.5 p-2.5 rounded-xl transition-all ${
                  mood === m.emoji
                    ? 'bg-pink-100 scale-110 mood-selected'
                    : 'bg-white hover:bg-pink-50 border border-pink-100'
                } ${isReadonly ? 'cursor-default' : ''}`}
                aria-label={`Mood: ${m.label}`}
              >
                <span className="text-2xl">{m.emoji}</span>
                <span className="text-[9px] text-pink-500 font-medium">{m.label}</span>
              </button>
            ))}
          </div>
        </motion.div>

        {/* Weather Selector */}
        <motion.div
          className="space-y-2"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15 }}
        >
          <label className="text-sm font-semibold text-pink-700">Weather today</label>
          <div className="flex flex-wrap gap-2 justify-center">
            {weathers.map((w) => (
              <button
                key={w.emoji}
                type="button"
                onClick={() => !isReadonly && setWeather(w.emoji)}
                disabled={isReadonly}
                className={`flex flex-col items-center gap-0.5 p-2.5 rounded-xl transition-all ${
                  weather === w.emoji
                    ? 'bg-pink-100 scale-110 mood-selected'
                    : 'bg-white hover:bg-pink-50 border border-pink-100'
                } ${isReadonly ? 'cursor-default' : ''}`}
                aria-label={`Weather: ${w.label}`}
              >
                <span className="text-2xl">{w.emoji}</span>
                <span className="text-[9px] text-pink-500 font-medium">{w.label}</span>
              </button>
            ))}
          </div>
        </motion.div>

        {/* Diary Textarea */}
        <motion.div
          className="space-y-2"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
        >
          {isReadonly ? (
            <div className="diary-textarea whitespace-pre-wrap min-h-[200px]">
              {content || 'No content'}
            </div>
          ) : (
            <textarea
              id="diary-content"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Dear Diary..."
              rows={8}
              className="diary-textarea"
              aria-label="Diary entry content"
            />
          )}
        </motion.div>

        {/* Image Upload — Polaroid style */}
        <motion.div
          className="space-y-3"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.25 }}
        >
          <label className="text-sm font-semibold text-pink-700">Memories 📸</label>

          {uploadedImages.length > 0 && (
            <div className="flex flex-wrap gap-4 justify-center py-2">
              {uploadedImages.map((img, index) => (
                <motion.div
                  key={img.id}
                  className="polaroid relative"
                  initial={{ opacity: 0, scale: 0.8, rotate: index % 2 === 0 ? -3 : 3 }}
                  animate={{ opacity: 1, scale: 1 }}
                  style={{ transform: `rotate(${index % 2 === 0 ? -2 : 2}deg)` }}
                >
                  <img
                    src={img.url}
                    alt={img.name}
                    className="w-24 h-24 object-cover rounded-sm"
                  />
                  {!isReadonly && (
                    <button
                      type="button"
                      onClick={() => setUploadedImages((prev) => prev.filter((i) => i.id !== img.id))}
                      className="absolute -top-2 -right-2 bg-pink-500 text-white w-6 h-6 flex items-center justify-center rounded-full text-xs shadow-md"
                      aria-label={`Remove image ${img.name}`}
                    >
                      ×
                    </button>
                  )}
                </motion.div>
              ))}
            </div>
          )}

          {!isReadonly && (
            <>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                onChange={handleImageUpload}
                className="hidden"
                id="image-upload"
              />
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                disabled={uploadingImage || isOffline}
                className="w-full py-3 px-4 bg-white border-2 border-dashed border-pink-200 rounded-xl text-pink-500 font-medium hover:bg-pink-50 transition-all text-sm flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {uploadingImage ? (
                  <motion.span animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1 }}>
                    ⏳
                  </motion.span>
                ) : (
                  '📷'
                )}
                {uploadingImage
                  ? 'Uploading...'
                  : isOffline
                  ? 'Photo upload unavailable offline'
                  : 'Add Photo'}
              </button>
            </>
          )}
        </motion.div>

        {/* Voice Note */}
        <motion.div
          className="space-y-3"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.3 }}
        >
          <label className="text-sm font-semibold text-pink-700">Voice Note 🎙️</label>

          {voiceNote ? (
            <motion.div
              className="flex items-center gap-3 p-3 bg-white rounded-xl border border-pink-100 shadow-sm"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
            >
              <motion.span
                className="text-2xl"
                animate={{ scale: [1, 1.1, 1] }}
                transition={{ repeat: Infinity, duration: 2 }}
              >
                🎙️
              </motion.span>
              <div className="flex-1 min-w-0">
                <p className="text-sm text-pink-700 font-medium truncate">{voiceNote.name}</p>
                <audio
                  controls
                  preload="metadata"
                  src={voiceNote.url}
                  className="w-full h-9 mt-2"
                />
              </div>
              {!isReadonly && (
                <button
                  type="button"
                  onClick={() => setVoiceNote(null)}
                  className="text-pink-400 hover:text-pink-600 text-xs font-medium min-h-[44px] px-2"
                  aria-label="Remove voice note"
                >
                  Remove
                </button>
              )}
            </motion.div>
          ) : !isReadonly ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={isRecording ? stopRecording : startRecording}
                disabled={uploadingVoice || isOffline}
                className={`flex-1 py-3 px-4 rounded-xl font-medium text-sm flex items-center justify-center gap-2 transition-all disabled:opacity-50 ${
                  isRecording
                    ? 'bg-pink-500 text-white animate-pulse'
                    : 'bg-white border border-pink-200 text-pink-600 hover:bg-pink-50'
                }`}
              >
                {isRecording ? '⏹️ Stop' : isOffline ? '🎙️ Record (Requires Online)' : '🎙️ Record'}
              </button>

              <input
                ref={voiceInputRef}
                type="file"
                accept="audio/*"
                onChange={handleVoiceFileUpload}
                className="hidden"
                id="voice-upload"
              />
              <button
                type="button"
                onClick={() => voiceInputRef.current?.click()}
                disabled={uploadingVoice || isRecording || isOffline}
                className="py-3 px-4 bg-white border border-pink-200 rounded-xl text-pink-600 font-medium text-sm hover:bg-pink-50 transition-all disabled:opacity-50"
              >
                {uploadingVoice ? '⏳' : '📁 Upload'}
              </button>
            </div>
          ) : (
            <p className="text-sm text-pink-400 italic">No voice note</p>
          )}

          {isRecording && (
            <motion.p
              className="text-sm text-pink-500 text-center"
              animate={{ opacity: [0.5, 1, 0.5] }}
              transition={{ repeat: Infinity, duration: 1 }}
            >
              🔴 Recording...
            </motion.p>
          )}
        </motion.div>

        {/* Error Message */}
        <AnimatePresence>
          {error && (
            <motion.div
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="p-3 bg-pink-50 border border-pink-200 rounded-xl"
            >
              <p className="text-sm text-pink-700">{error}</p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Success Message */}
        <AnimatePresence>
          {success && (
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="p-3 bg-green-50 border border-green-200 rounded-xl text-center"
            >
              <p className="text-sm text-green-700 font-medium">{successMsg}</p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Time Capsule Unlock Date Picker (#4) - author only */}
        {!isReadonly && (
          <div className="bg-white/85 border border-pink-100 rounded-2xl p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-pink-700 flex items-center gap-1.5">
                <span>💌</span> Seal as Time Capsule (optional)
              </label>
              {unlockDate && (
                <button
                  type="button"
                  onClick={() => setUnlockDate('')}
                  className="text-xs text-pink-400 hover:text-pink-600 font-medium"
                >
                  Unseal
                </button>
              )}
            </div>
            <input
              type="date"
              value={unlockDate}
              min={getIstDateInfo().dateStr}
              onChange={(e) => setUnlockDate(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-pink-50/60 border border-pink-200 rounded-xl text-pink-800 outline-none focus:border-pink-400"
              aria-label="Time capsule unlock date"
            />
            {unlockDate && (
              <p className="text-[11px] text-pink-500">
                🔒 Your partner won&apos;t be able to read this until{' '}
                <strong>{unlockDate}</strong> (8:00 AM IST push alert).
              </p>
            )}
          </div>
        )}

        {/* Reactions & P.S. Replies (#3) - saved online entries only */}
        {!isNew && existingEntry && typeof existingEntry.id === 'number' && !existingEntry.isOffline && (
          <div className="bg-white/90 border border-pink-100 rounded-2xl p-4 space-y-3 shadow-sm">
            <div className="space-y-2">
              <p className="text-xs font-semibold text-pink-700">Reactions</p>
              <div className="flex flex-wrap gap-2">
                {REACTION_EMOJIS.map((emoji) => {
                  const summary = reactions.find((r) => r.emoji === emoji);
                  const active = summary?.byMe;
                  const count = summary?.count || 0;
                  return (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => handleToggleReaction(emoji)}
                      disabled={isOffline}
                      className={`px-3 py-1.5 rounded-full text-sm flex items-center gap-1.5 transition-all active:scale-95 ${
                        active
                          ? 'bg-pink-500 text-white shadow-sm'
                          : 'bg-pink-50 hover:bg-pink-100 text-pink-700 border border-pink-200'
                      }`}
                    >
                      <span>{emoji}</span>
                      {count > 0 && <span className="text-xs font-semibold">{count}</span>}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-pink-100 pt-3 space-y-2.5">
              <p className="text-xs font-semibold text-pink-700">
                P.S. Notes {replies.length > 0 ? `(${replies.length})` : ''}
              </p>

              {replies.length > 0 && (
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {replies.map((rep) => (
                    <div
                      key={rep.id}
                      className={`p-2.5 rounded-xl text-sm ${
                        rep.isMine
                          ? 'bg-pink-50 border border-pink-100 text-pink-900'
                          : 'bg-rose-50/70 border border-rose-100 text-rose-900'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px] text-pink-500 mb-0.5">
                        <span className="font-semibold">{rep.authorName}</span>
                        <span>
                          {new Date(rep.createdAt).toLocaleDateString('en-US', {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </span>
                      </div>
                      <p className="text-sm leading-snug">{rep.message}</p>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleSendReply} className="flex gap-2">
                <input
                  type="text"
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  maxLength={280}
                  disabled={sendingReply || isOffline}
                  placeholder={isOffline ? 'Online needed to send P.S.' : 'Add a short P.S. note...'}
                  className="flex-1 px-3 py-2 text-sm bg-pink-50/50 border border-pink-200 rounded-xl text-pink-900 placeholder:text-pink-300 outline-none focus:border-pink-400"
                />
                <button
                  type="submit"
                  disabled={!replyText.trim() || sendingReply || isOffline}
                  className="px-4 py-2 bg-pink-500 hover:bg-pink-600 text-white text-xs font-semibold rounded-xl disabled:opacity-50 active:scale-95 transition-all"
                >
                  {sendingReply ? '...' : 'Send 💌'}
                </button>
              </form>
            </div>
          </div>
        )}

        {/* Save Button */}
        {!isReadonly && (
          <motion.button
            onClick={handleSave}
            disabled={saving}
            className="w-full py-4 bg-gradient-to-r from-pink-400 to-pink-500 text-white font-semibold rounded-2xl shadow-lg hover:shadow-xl transition-all flex items-center justify-center gap-2 text-base disabled:opacity-60 active:scale-[0.98]"
            whileTap={{ scale: 0.97 }}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.35 }}
          >
            {saving ? (
              <motion.span animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1 }}>
                💫
              </motion.span>
            ) : (
              <span>💕</span>
            )}
            {saving ? 'Saving...' : isOffline ? 'Save Offline (Auto-Sync)' : 'Save with love'}
          </motion.button>
        )}
        </>
        )}
      </div>
    </div>
  );
}
