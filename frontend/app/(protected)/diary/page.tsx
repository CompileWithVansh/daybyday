'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { PinkButton } from '@/components/PinkButton';
import { PinkCard } from '@/components/PinkCard';
import { PageTransition } from '@/components/PageTransition';
import { getEntries, getPartnerEntries, searchEntries, searchPartnerEntries } from '@/actions/diary.actions';
import {
  getMeetPlans,
  addMeetPlan,
  toggleMeetPlan,
  deleteMeetPlan,
  type MeetPlanCategory,
  type MeetPlanData,
} from '@/actions/meet-plan.actions';
import {
  getCachedEntries,
  cacheServerEntries,
  getCachedPartnerEntries,
  cachePartnerEntries,
  getSyncQueue,
  syncPendingEntries,
  OfflineDiaryEntry,
} from '@/lib/offlineStorage';
import { getIstDateInfo, computeEventOccurrence } from '@/lib/calendar-events';
import { readFreshTabCache, writeTabCache, isTimestampFresh, markTimestampFresh } from '@/lib/tabCache';
import { formatDate } from '@/lib/utils';

const DIARY_MINE_FRESH_KEY = 'daybyday_diary_mine_at';
const DIARY_PARTNER_FRESH_KEY = 'daybyday_diary_partner_at';
const MEET_PLANS_CACHE_KEY = 'daybyday_meet_plans_v2';

type DiaryTab = 'mine' | 'partner' | 'plans';

const PLAN_CATEGORIES: Array<{ id: MeetPlanCategory; label: string; emoji: string }> = [
  { id: 'Place', label: 'Place', emoji: '📍' },
  { id: 'Food', label: 'Food', emoji: '🍕' },
  { id: 'Movie', label: 'Movie', emoji: '🎬' },
  { id: 'Bring', label: 'Bring', emoji: '🎒' },
  { id: 'Idea', label: 'Idea', emoji: '✨' },
];

export default function DiaryPage() {
  const router = useRouter();
  const [entries, setEntries] = useState<OfflineDiaryEntry[]>([]);
  const [partnerEntries, setPartnerEntries] = useState<OfflineDiaryEntry[]>([]);
  const [meetPlans, setMeetPlans] = useState<MeetPlanData[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [newPlanText, setNewPlanText] = useState('');
  const [newPlanCategory, setNewPlanCategory] = useState<MeetPlanCategory>('Idea');
  const [addingPlan, setAddingPlan] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [partnerSearchQuery, setPartnerSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [isPartnerSearching, setIsPartnerSearching] = useState(false);
  const [activeTab, setActiveTab] = useState<DiaryTab>('mine');
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);

  const todayIst = useMemo(() => getIstDateInfo().dateStr, []);

  // Fetch entries immediately (zero PIN wait, instant cache hydration + 30s tab cooldown)
  const fetchEntries = useCallback(async (force = false) => {
    const cached = getCachedEntries();
    setEntries(cached);
    setPendingSyncCount(getSyncQueue().length);

    if (typeof window !== 'undefined' && !navigator.onLine) {
      setIsOfflineMode(true);
      return;
    }

    if (!force && cached.length > 0 && isTimestampFresh(DIARY_MINE_FRESH_KEY, 30_000)) {
      return;
    }

    try {
      const result = await getEntries();
      if (result.success && result.data) {
        setIsOfflineMode(false);
        const serverEntries: OfflineDiaryEntry[] = result.data.map((e) => ({
          id: e.id,
          date: e.date,
          title: e.title,
          content: e.content,
          mood: e.mood,
          weather: e.weather,
          images: e.images,
          voiceNote: e.voiceNote,
          unlockDate: e.unlockDate,
          lockedUntil: e.lockedUntil,
          readReceipt: e.readReceipt,
          isOffline: false,
          syncStatus: 'synced',
        }));
        cacheServerEntries(serverEntries);
        setEntries(getCachedEntries());
        markTimestampFresh(DIARY_MINE_FRESH_KEY);
      } else {
        setIsOfflineMode(true);
      }
    } catch {
      setIsOfflineMode(true);
    }
  }, []);

  const fetchPartnerEntries = useCallback(async (force = false) => {
    const cached = getCachedPartnerEntries();
    setPartnerEntries(cached);

    if (typeof window !== 'undefined' && !navigator.onLine) {
      return;
    }

    if (!force && isTimestampFresh(DIARY_PARTNER_FRESH_KEY, 30_000)) {
      return;
    }

    try {
      const result = await getPartnerEntries();
      if (result.success && result.data) {
        const partnerMapped: OfflineDiaryEntry[] = result.data.map((e) => ({
          id: e.id,
          date: e.date,
          title: e.title,
          content: e.content,
          mood: e.mood,
          weather: e.weather,
          images: e.images,
          voiceNote: e.voiceNote,
          unlockDate: e.unlockDate,
          lockedUntil: e.lockedUntil,
          isOffline: false,
          syncStatus: 'synced',
        }));
        cachePartnerEntries(partnerMapped);
        setPartnerEntries(partnerMapped);
        markTimestampFresh(DIARY_PARTNER_FRESH_KEY);
      }
    } catch {
      // Keep cached partner entries
    }
  }, []);

  const fetchMeetPlans = useCallback(async (force = false) => {
    const cached = readFreshTabCache<MeetPlanData[]>(MEET_PLANS_CACHE_KEY, 30_000);
    if (cached.data) {
      setMeetPlans(cached.data);
      setPlansLoading(false);
    } else {
      setPlansLoading(true);
    }

    if (!force && cached.isFresh) {
      return;
    }

    if (typeof window !== 'undefined' && !navigator.onLine) {
      setPlansLoading(false);
      return;
    }

    const res = await getMeetPlans();
    if (res.success && res.data) {
      setMeetPlans(res.data);
      writeTabCache(MEET_PLANS_CACHE_KEY, res.data);
    }
    setPlansLoading(false);
  }, []);

  useEffect(() => {
    fetchEntries();
    fetchPartnerEntries();
    fetchMeetPlans();
  }, [fetchEntries, fetchPartnerEntries, fetchMeetPlans]);

  // Handle auto-sync on reconnect and sync-complete events
  useEffect(() => {
    const handleOnline = async () => {
      setIsOfflineMode(false);
      setIsSyncing(true);
      await syncPendingEntries();
      setIsSyncing(false);
      fetchEntries(true);
      fetchPartnerEntries(true);
    };

    const handleOffline = () => setIsOfflineMode(true);

    const handleSyncComplete = () => {
      fetchEntries(true);
      fetchPartnerEntries(true);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('daybyday-sync-complete', handleSyncComplete);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('daybyday-sync-complete', handleSyncComplete);
    };
  }, [fetchEntries, fetchPartnerEntries]);

  const handleManualSync = async () => {
    if (typeof window !== 'undefined' && !navigator.onLine) {
      alert('You are currently offline. Connect to Wi-Fi or mobile data to sync.');
      return;
    }
    setIsSyncing(true);
    await syncPendingEntries();
    setIsSyncing(false);
    fetchEntries(true);
    fetchPartnerEntries(true);
  };

  const handleSearch = async (query: string) => {
    setSearchQuery(query);
    if (!query.trim()) {
      fetchEntries();
      return;
    }

    setIsSearching(true);
    if (typeof window !== 'undefined' && !navigator.onLine) {
      const q = query.toLowerCase();
      setEntries(
        getCachedEntries().filter(
          (e) => e.title?.toLowerCase().includes(q) || e.content?.toLowerCase().includes(q)
        )
      );
      setIsSearching(false);
      return;
    }

    try {
      const result = await searchEntries(query.trim());
      if (result.success && result.data) {
        setEntries(
          result.data.map((e) => ({
            id: e.id,
            date: e.date,
            title: e.title,
            content: e.content,
            mood: e.mood,
            weather: e.weather,
            unlockDate: e.unlockDate,
            readReceipt: e.readReceipt,
          }))
        );
      } else {
        const q = query.toLowerCase();
        setEntries(
          getCachedEntries().filter(
            (e) => e.title?.toLowerCase().includes(q) || e.content?.toLowerCase().includes(q)
          )
        );
      }
    } catch {
      const q = query.toLowerCase();
      setEntries(
        getCachedEntries().filter(
          (e) => e.title?.toLowerCase().includes(q) || e.content?.toLowerCase().includes(q)
        )
      );
    }
    setIsSearching(false);
  };

  const handlePartnerSearch = async (query: string) => {
    setPartnerSearchQuery(query);
    if (!query.trim()) {
      fetchPartnerEntries();
      return;
    }

    setIsPartnerSearching(true);
    if (typeof window !== 'undefined' && !navigator.onLine) {
      const q = query.toLowerCase();
      setPartnerEntries(
        getCachedPartnerEntries().filter(
          (e) => !e.lockedUntil && (e.title?.toLowerCase().includes(q) || e.content?.toLowerCase().includes(q))
        )
      );
      setIsPartnerSearching(false);
      return;
    }

    try {
      const result = await searchPartnerEntries(query.trim());
      if (result.success && result.data) {
        setPartnerEntries(
          result.data.map((e) => ({
            id: e.id,
            date: e.date,
            title: e.title,
            content: e.content,
            mood: e.mood,
            weather: e.weather,
          }))
        );
      } else {
        const q = query.toLowerCase();
        setPartnerEntries(
          getCachedPartnerEntries().filter(
            (e) => !e.lockedUntil && (e.title?.toLowerCase().includes(q) || e.content?.toLowerCase().includes(q))
          )
        );
      }
    } catch {
      const q = query.toLowerCase();
      setPartnerEntries(
        getCachedPartnerEntries().filter(
          (e) => !e.lockedUntil && (e.title?.toLowerCase().includes(q) || e.content?.toLowerCase().includes(q))
        )
      );
    }
    setIsPartnerSearching(false);
  };

  const handleAddPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlanText.trim() || addingPlan) return;

    setAddingPlan(true);
    const res = await addMeetPlan(newPlanText, newPlanCategory);
    setAddingPlan(false);

    if (res.success && res.data) {
      setNewPlanText('');
      const updated = [res.data, ...meetPlans];
      setMeetPlans(updated);
      writeTabCache(MEET_PLANS_CACHE_KEY, updated);
    }
  };

  const handleTogglePlan = async (plan: MeetPlanData) => {
    const nextCompleted = !plan.completed;
    const updated = meetPlans
      .map((p) => (p.id === plan.id ? { ...p, completed: nextCompleted } : p))
      .sort((a, b) => Number(a.completed) - Number(b.completed));
    setMeetPlans(updated);
    writeTabCache(MEET_PLANS_CACHE_KEY, updated);
    await toggleMeetPlan(plan.id, nextCompleted);
  };

  const handleDeletePlan = async (id: number) => {
    const updated = meetPlans.filter((p) => p.id !== id);
    setMeetPlans(updated);
    writeTabCache(MEET_PLANS_CACHE_KEY, updated);
    await deleteMeetPlan(id);
  };

  const handleNewEntry = () => {
    router.push('/diary/new');
  };

  const displayEntries = activeTab === 'mine' ? entries : partnerEntries;
  const currentSearchQuery = activeTab === 'mine' ? searchQuery : partnerSearchQuery;
  const completedPlansCount = meetPlans.filter((p) => p.completed).length;

  return (
    <>
      <PageTransition>
        <div className="p-4 pb-24 space-y-4 max-w-lg mx-auto">
        {/* Header */}
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold text-pink-900 font-cursive">Love Diary 📖</h1>
          {pendingSyncCount > 0 && (
            <button
              onClick={handleManualSync}
              disabled={isSyncing}
              className="text-xs bg-amber-100 hover:bg-amber-200 text-amber-900 px-3 py-1.5 rounded-full font-medium transition-all flex items-center gap-1 shadow-sm active:scale-95"
            >
              <span>{isSyncing ? '🔄 Syncing...' : `⏳ ${pendingSyncCount} to sync`}</span>
              {!isSyncing && <span className="font-bold underline text-[10px]">Sync</span>}
            </button>
          )}
        </div>

        {/* Offline notice banner */}
        {isOfflineMode && (
          <div className="bg-gradient-to-r from-amber-50 to-rose-50 border border-amber-200/80 rounded-2xl p-3 flex items-center justify-between gap-3 text-xs shadow-sm">
            <div className="flex items-center gap-2">
              <span className="text-base">📡</span>
              <div>
                <p className="font-bold text-amber-900">Working Offline</p>
                <p className="text-amber-700/80 text-[11px]">
                  Write anytime! Entries save locally &amp; auto-sync when online.
                </p>
              </div>
            </div>
            {pendingSyncCount > 0 && (
              <span className="bg-amber-200/80 text-amber-900 font-bold px-2 py-1 rounded-lg text-[10px]">
                {pendingSyncCount} queued
              </span>
            )}
          </div>
        )}

        {/* 3-Tab Toggle: My Diary | Partner's Diary | Next Meet */}
        <div className="flex bg-pink-50 rounded-2xl p-1 gap-1">
          <button
            onClick={() => setActiveTab('mine')}
            className={`flex-1 py-2.5 px-2 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
              activeTab === 'mine'
                ? 'bg-white text-pink-700 shadow-sm'
                : 'text-pink-400 hover:text-pink-500'
            }`}
          >
            My Diary 📖
          </button>
          <button
            onClick={() => setActiveTab('partner')}
            className={`flex-1 py-2.5 px-2 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
              activeTab === 'partner'
                ? 'bg-white text-pink-700 shadow-sm'
                : 'text-pink-400 hover:text-pink-500'
            }`}
          >
            Partner&apos;s 💕
          </button>
          <button
            onClick={() => setActiveTab('plans')}
            className={`flex-1 py-2.5 px-2 rounded-xl text-xs sm:text-sm font-semibold transition-all ${
              activeTab === 'plans'
                ? 'bg-white text-pink-700 shadow-sm'
                : 'text-pink-400 hover:text-pink-500'
            }`}
          >
            Next Meet ✨
          </button>
        </div>

        {/* Next Meet Plans Tab */}
        {activeTab === 'plans' ? (
          <div key="plans" className="animate-page-enter space-y-4">
            <PinkCard className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-bold text-pink-900">Next Meet Bucket List ✨</h2>
                  <p className="text-[11px] text-pink-500">
                    Things to eat, watch, visit, or bring when we meet
                  </p>
                </div>
                {meetPlans.length > 0 && (
                  <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-pink-100 text-pink-700">
                    {completedPlansCount}/{meetPlans.length}
                  </span>
                )}
              </div>

              {/* Category selector */}
              <div className="flex flex-wrap gap-1.5">
                {PLAN_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setNewPlanCategory(cat.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-all ${
                      newPlanCategory === cat.id
                        ? 'bg-pink-500 text-white border-pink-500'
                        : 'bg-white text-pink-700 border-pink-200 hover:bg-pink-50'
                    }`}
                  >
                    {cat.emoji} {cat.label}
                  </button>
                ))}
              </div>

              {/* Add input */}
              <form onSubmit={handleAddPlan} className="flex gap-2">
                <input
                  type="text"
                  value={newPlanText}
                  onChange={(e) => setNewPlanText(e.target.value)}
                  placeholder="e.g. Momos date near campus..."
                  className="flex-1 px-3 py-2 rounded-xl border border-pink-200 text-sm text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300"
                />
                <PinkButton type="submit" disabled={addingPlan || !newPlanText.trim()} className="px-4 text-xs">
                  {addingPlan ? '...' : 'Add'}
                </PinkButton>
              </form>
            </PinkCard>

            {plansLoading ? (
              <p className="text-center text-xs text-pink-400 py-8">Loading plans...</p>
            ) : meetPlans.length === 0 ? (
              <div className="text-center py-10 bg-white rounded-2xl border border-pink-100 p-6">
                <p className="text-3xl mb-2">📝</p>
                <p className="text-sm font-medium text-pink-700">No plans added yet</p>
                <p className="text-xs text-pink-400 mt-1">
                  Add your first food, movie, or place idea above!
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {meetPlans.map((plan) => {
                  const catInfo = PLAN_CATEGORIES.find((c) => c.id === plan.category);
                  return (
                    <div
                      key={plan.id}
                      className={`p-3 rounded-2xl border bg-white flex items-center justify-between gap-3 transition-all ${
                        plan.completed ? 'border-pink-100 opacity-70' : 'border-pink-200 shadow-sm'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleTogglePlan(plan)}
                        className="flex items-start gap-3 flex-1 text-left min-w-0"
                      >
                        <span
                          className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center text-xs shrink-0 ${
                            plan.completed
                              ? 'bg-pink-500 border-pink-500 text-white'
                              : 'border-pink-300 bg-white'
                          }`}
                        >
                          {plan.completed ? '✓' : ''}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-sm font-medium ${
                              plan.completed ? 'line-through text-pink-400' : 'text-pink-900'
                            }`}
                          >
                            {plan.text}
                          </p>
                          <div className="flex items-center gap-2 mt-1 text-[10px] text-pink-500">
                            <span className="bg-pink-50 px-1.5 py-0.5 rounded border border-pink-100">
                              {catInfo?.emoji || '✨'} {plan.category}
                            </span>
                            <span>by {plan.createdByName}</span>
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePlan(plan.id)}
                        className="text-xs text-rose-400 hover:text-rose-600 px-2 py-1 shrink-0"
                        aria-label="Delete plan"
                      >
                        ✕
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div key={activeTab} className="animate-page-enter space-y-4">
            {/* Search Bar */}
            <div className="relative">
              <input
                type="text"
                placeholder={activeTab === 'mine' ? 'Search entries...' : "Search partner's entries..."}
                value={activeTab === 'mine' ? searchQuery : partnerSearchQuery}
                onChange={(e) =>
                  activeTab === 'mine'
                    ? handleSearch(e.target.value)
                    : handlePartnerSearch(e.target.value)
                }
                className="w-full px-4 py-3 pl-10 rounded-xl border border-pink-200 focus:border-pink-500 focus:ring-2 focus:ring-pink-200 outline-none transition-all text-base bg-white"
                aria-label={activeTab === 'mine' ? 'Search diary entries' : "Search partner's diary entries"}
              />
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-pink-400">
                🔍
              </span>
              {(activeTab === 'mine' ? isSearching : isPartnerSearching) && (
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-pink-400 text-sm">
                  Searching...
                </span>
              )}
            </div>

            {/* Entry List */}
            {displayEntries.length === 0 ? (
              <div className="text-center py-12 bg-white rounded-2xl border border-pink-100 p-6">
                <p className="text-4xl mb-3">
                  {activeTab === 'mine' ? '📖' : '💌'}
                </p>
                <p className="text-pink-700 font-medium">
                  {activeTab === 'mine'
                    ? currentSearchQuery
                      ? 'No entries found.'
                      : 'No diary entries yet.'
                    : currentSearchQuery
                      ? 'No partner entries found.'
                      : 'No partner entries yet.'}
                </p>
                {activeTab === 'mine' && !currentSearchQuery && (
                  <p className="text-pink-400 text-sm mt-1">
                    Tap the + button below to write your first entry anytime, even offline!
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {displayEntries.map((entry) => {
                  const isPartnerLocked = Boolean(activeTab === 'partner' && entry.lockedUntil);
                  const isMySealed = Boolean(
                    activeTab === 'mine' && entry.unlockDate && todayIst < entry.unlockDate
                  );
                  const daysToUnlock = entry.lockedUntil
                    ? computeEventOccurrence(entry.lockedUntil, false, todayIst).daysAway
                    : 0;

                  if (isPartnerLocked) {
                    return (
                      <PinkCard
                        key={entry.id}
                        className="p-4 border-rose-200 bg-gradient-to-r from-rose-50 via-pink-50 to-white"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="text-lg">💌</span>
                              <span className="text-sm font-bold text-rose-900">
                                Sealed Time Capsule Letter
                              </span>
                            </div>
                            <p className="text-xs text-rose-600">
                              Opens on <strong>{formatDate(entry.lockedUntil!)}</strong>
                              {daysToUnlock > 0
                                ? ` (in ${daysToUnlock} day${daysToUnlock === 1 ? '' : 's'})`
                                : ''}
                            </p>
                          </div>
                          <span className="text-xs bg-rose-100 text-rose-700 px-2.5 py-1 rounded-full font-semibold shrink-0">
                            🔒 Locked
                          </span>
                        </div>
                      </PinkCard>
                    );
                  }

                  return (
                    <PinkCard
                      key={entry.id}
                      className={`cursor-pointer transition-all p-4 ${
                        activeTab === 'partner'
                          ? 'border-pink-200 bg-pink-50/50'
                          : 'hover:border-pink-300'
                      }`}
                    >
                      <button
                        onClick={() => {
                          if (activeTab === 'mine') {
                            router.push(`/diary/${entry.id}`);
                          } else {
                            router.push(`/diary/${entry.id}?readonly=true`);
                          }
                        }}
                        className="w-full text-left"
                        aria-label={`${activeTab === 'partner' ? "Partner's" : 'View'} diary entry for ${formatDate(entry.date)}`}
                      >
                        <div className="flex items-center justify-between mb-2 gap-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-sm font-semibold text-pink-700">
                              {formatDate(entry.date)}
                            </span>
                            {entry.syncStatus === 'pending' && (
                              <span className="text-[10px] bg-amber-100 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-full font-medium flex items-center gap-1">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                                Offline ⏳
                              </span>
                            )}
                            {isMySealed && (
                              <span className="text-[10px] bg-rose-100 text-rose-700 px-2 py-0.5 rounded-full font-medium">
                                🔒 Opens {entry.unlockDate}
                              </span>
                            )}
                            {activeTab === 'mine' && entry.readReceipt && (
                              <span className="text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full font-medium">
                                Seen by {entry.readReceipt.seenByName} 💕
                              </span>
                            )}
                            {activeTab === 'partner' && (
                              <span className="text-[10px] bg-pink-200 text-pink-700 px-2 py-0.5 rounded-full font-medium">
                                Partner
                              </span>
                            )}
                          </div>
                          <div className="flex gap-1 text-lg shrink-0">
                            {entry.mood && <span>{entry.mood}</span>}
                            {entry.weather && <span>{entry.weather}</span>}
                          </div>
                        </div>
                        {entry.title && (
                          <p className="text-pink-900 font-semibold text-sm mb-1 truncate">
                            {entry.title}
                          </p>
                        )}
                        <p className="text-pink-800 text-sm line-clamp-2">
                          {entry.content || 'No content'}
                        </p>
                      </button>
                    </PinkCard>
                  );
                })}
              </div>
            )}
          </div>
        )}

      </div>
      </PageTransition>

      {/* FAB - New Entry Button (fixed above bottom navbar on My Diary tab) */}
      {activeTab === 'mine' && (
        <div className="fixed bottom-24 right-5 z-40">
          <PinkButton
            onClick={handleNewEntry}
            className="w-14 h-14 rounded-full shadow-xl flex items-center justify-center text-2xl p-0 active:scale-95"
            aria-label="Create new diary entry"
          >
            +
          </PinkButton>
        </div>
      )}
    </>
  );
}
