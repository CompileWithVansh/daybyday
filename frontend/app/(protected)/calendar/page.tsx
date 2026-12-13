'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import interactionPlugin from '@fullcalendar/interaction';
import { updateAnnotation } from '@/actions/calendar.actions';
import {
  getCalendarBundle,
  createCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
  parseEventWithGemini,
  type CalendarEventItem,
} from '@/actions/calendar-events.actions';
import {
  computeEventOccurrence,
  formatEventTime,
  getIstDateInfo,
  type EventCategory,
} from '@/lib/calendar-events';
import { PageTransition } from '@/components/PageTransition';
import { readFreshTabCache, writeTabCache } from '@/lib/tabCache';

interface AnnotationData {
  id: number;
  date: string;
  completed: boolean;
  emojis: string;
  note: string;
  user: { id: number; displayName: string } | null;
  createdAt: string;
  updatedAt: string;
}

interface MonthSummary {
  completedDays: number;
  emojiDays: number;
  noteDays: number;
  annotations: AnnotationData[];
}

const EMOJI_OPTIONS = ['😊', '😢', '😍', '😤', '🥺', '❤️', '🎂', '✈️', '📸', '🎉'];
const EVENT_EMOJI_OPTIONS = ['🎉', '📝', '🎂', '💕', '✈️', '⏰', '🎓', '🍽️'];
const EVENT_CATEGORIES: EventCategory[] = ['Occasion', 'Exam', 'Date', 'Reminder'];

export default function CalendarPage() {
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);
  const [annotations, setAnnotations] = useState<AnnotationData[]>([]);
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [currentMonth, setCurrentMonth] = useState(new Date().getMonth() + 1);
  const [currentYear, setCurrentYear] = useState(new Date().getFullYear());
  const [monthSummary, setMonthSummary] = useState<MonthSummary | null>(null);

  // Day modal + annotation edit state
  const [showViewModal, setShowViewModal] = useState(false);
  const [showEditMode, setShowEditMode] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [modalCompleted, setModalCompleted] = useState(false);
  const [modalEmojis, setModalEmojis] = useState<string[]>([]);
  const [modalNote, setModalNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);

  // Event modal state (Add / Edit + Gemini Hinglish Magic Fill)
  const [showEventModal, setShowEventModal] = useState(false);
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [aiPromptText, setAiPromptText] = useState('');
  const [aiParsing, setAiParsing] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [evTitle, setEvTitle] = useState('');
  const [evDate, setEvDate] = useState('');
  const [evTime, setEvTime] = useState('');
  const [evCategory, setEvCategory] = useState<EventCategory>('Occasion');
  const [evEmoji, setEvEmoji] = useState('🎉');
  const [evNotes, setEvNotes] = useState('');
  const [evRepeatYearly, setEvRepeatYearly] = useState(false);
  const [evNotifyOnDay, setEvNotifyOnDay] = useState(true);
  const [evNotifyWhenPaused, setEvNotifyWhenPaused] = useState(true);
  const [evSaving, setEvSaving] = useState(false);
  const [evError, setEvError] = useState<string | null>(null);

  const todayStr = useMemo(() => getIstDateInfo().dateStr, []);

  const loadCalendarBundle = useCallback(async (month: number, year: number, showSpinner = false, force = false) => {
    const cacheKey = `daybyday_cal_bundle_${year}_${month}`;
    const cached = readFreshTabCache<{
      currentUserId?: number;
      annotations?: AnnotationData[];
      events?: CalendarEventItem[];
    }>(cacheKey, 30_000);

    let hadCached = false;
    if (cached.data) {
      if (cached.data.annotations) setAnnotations(cached.data.annotations);
      if (cached.data.events) setEvents(cached.data.events);
      if (cached.data.currentUserId) setCurrentUserId(cached.data.currentUserId);
      setLoading(false);
      hadCached = true;
    }

    if (!force && cached.isFresh) {
      return;
    }

    if (showSpinner && !hadCached) {
      setLoading(true);
    }

    const res = await getCalendarBundle(month, year);
    if (res.success) {
      if (res.currentUserId !== undefined) setCurrentUserId(res.currentUserId);
      if (res.annotations) setAnnotations(res.annotations);
      if (res.events) setEvents(res.events);
      writeTabCache(cacheKey, {
        currentUserId: res.currentUserId,
        annotations: res.annotations,
        events: res.events,
      });
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const now = new Date();
    const isPastMonth =
      currentYear < now.getFullYear() ||
      (currentYear === now.getFullYear() && currentMonth < now.getMonth() + 1);

    if (isPastMonth && annotations.length > 0) {
      setMonthSummary({
        completedDays: annotations.filter((a) => a.completed).length,
        emojiDays: annotations.filter((a) => {
          try {
            const p = JSON.parse(a.emojis);
            return Array.isArray(p) && p.length > 0;
          } catch {
            return false;
          }
        }).length,
        noteDays: annotations.filter((a) => a.note && a.note.trim().length > 0).length,
        annotations,
      });
    } else {
      setMonthSummary(null);
    }
  }, [annotations, currentMonth, currentYear]);

  useEffect(() => {
    loadCalendarBundle(currentMonth, currentYear, true);
  }, [currentMonth, currentYear, loadCalendarBundle]);

  useEffect(() => {
    const handleCalendarUpdate = () => {
      loadCalendarBundle(currentMonth, currentYear, false, true);
    };
    window.addEventListener('daybyday-calendar-updated', handleCalendarUpdate);
    return () => window.removeEventListener('daybyday-calendar-updated', handleCalendarUpdate);
  }, [currentMonth, currentYear, loadCalendarBundle]);

  const handleDatesSet = (arg: { view: { currentStart: Date } }) => {
    const start = arg.view.currentStart;
    const month = start.getMonth() + 1;
    const year = start.getFullYear();
    if (month !== currentMonth || year !== currentYear) {
      setCurrentMonth(month);
      setCurrentYear(year);
    }
  };

  // All dates (past, today, and future) are clickable so you can plan occasions & exams!
  const handleDateClick = (arg: { dateStr: string }) => {
    setSelectedDate(arg.dateStr);
    setShowEditMode(false);
    setShowViewModal(true);
  };

  const openEditMode = () => {
    const dateAnnotations = annotations.filter((a) => a.date === selectedDate);
    const mine =
      currentUserId !== null
        ? dateAnnotations.find((a) => a.user?.id === currentUserId)
        : dateAnnotations[0];

    if (mine) {
      setModalCompleted(mine.completed);
      setModalNote(mine.note || '');
      try {
        const parsed = JSON.parse(mine.emojis);
        setModalEmojis(Array.isArray(parsed) ? parsed : []);
      } catch {
        setModalEmojis([]);
      }
    } else {
      setModalCompleted(false);
      setModalEmojis([]);
      setModalNote('');
    }

    setShowEditMode(true);
  };

  const handleSave = async () => {
    if (!selectedDate) return;
    setSaving(true);

    await updateAnnotation(selectedDate, {
      completed: modalCompleted,
      emojis: modalEmojis,
      note: modalNote,
    });

    await loadCalendarBundle(currentMonth, currentYear, false, true);
    setSaving(false);
    setShowEditMode(false);
    setShowViewModal(false);
  };

  const toggleEmoji = (emoji: string) => {
    setModalEmojis((prev) =>
      prev.includes(emoji) ? prev.filter((e) => e !== emoji) : [...prev, emoji]
    );
  };

  const openCreateEventModal = (prefillDate?: string) => {
    setEditingEventId(null);
    setAiPromptText('');
    setAiError(null);
    setEvError(null);
    setEvTitle('');
    setEvDate(prefillDate || selectedDate || todayStr);
    setEvTime('');
    setEvCategory('Occasion');
    setEvEmoji('🎉');
    setEvNotes('');
    setEvRepeatYearly(false);
    setEvNotifyOnDay(true);
    setEvNotifyWhenPaused(true);
    setShowEventModal(true);
  };

  const openEditEventModal = (ev: CalendarEventItem) => {
    setEditingEventId(ev.id);
    setAiPromptText('');
    setAiError(null);
    setEvError(null);
    setEvTitle(ev.title);
    setEvDate(ev.date);
    setEvTime(ev.time || '');
    setEvCategory(ev.category);
    setEvEmoji(ev.emoji);
    setEvNotes(ev.notes);
    setEvRepeatYearly(ev.repeatYearly);
    setEvNotifyOnDay(ev.notifyOnDay);
    setEvNotifyWhenPaused(ev.notifyEvenWhenPaused);
    setShowEventModal(true);
  };

  const handleMagicFill = async () => {
    setAiError(null);
    setAiParsing(true);
    try {
      const res = await parseEventWithGemini(aiPromptText);

      if (res.success && res.data) {
        setEvTitle(res.data.title);
        setEvDate(res.data.date);
        setEvTime(res.data.time || '');
        setEvCategory(res.data.category);
        setEvEmoji(res.data.emoji);
        setEvNotes(res.data.notes);
        setEvRepeatYearly(res.data.repeatYearly);
        if (res.notice) {
          setAiError(res.notice);
        }
      } else {
        setAiError(res.error || 'Could not parse event text.');
      }
    } catch {
      setAiError('Could not reach Magic Fill right now. Please fill manually.');
    } finally {
      setAiParsing(false);
    }
  };

  const handleSaveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setEvError(null);
    setEvSaving(true);

    const payload = {
      title: evTitle,
      date: evDate,
      time: evTime || null,
      category: evCategory,
      emoji: evEmoji,
      notes: evNotes,
      repeatYearly: evRepeatYearly,
      notifyOnDay: evNotifyOnDay,
      notifyEvenWhenPaused: evNotifyWhenPaused,
    };

    const res = editingEventId
      ? await updateCalendarEvent(editingEventId, payload)
      : await createCalendarEvent(payload);

    setEvSaving(false);

    if (res.success) {
      setShowEventModal(false);
      await loadCalendarBundle(currentMonth, currentYear, false, true);
    } else {
      setEvError(res.error || 'Failed to save event.');
    }
  };

  const handleDeleteEvent = async (id: number) => {
    const res = await deleteCalendarEvent(id);
    if (res.success) {
      await loadCalendarBundle(currentMonth, currentYear, false, true);
    }
  };

  // Expand events for current visible month (including repeatYearly matches)
  const monthEventsForGrid = useMemo(() => {
    const monthStr = String(currentMonth).padStart(2, '0');
    const yearMonthPrefix = `${currentYear}-${monthStr}-`;

    return events
      .filter((ev) => {
        if (ev.date.startsWith(yearMonthPrefix)) return true;
        if (ev.repeatYearly && ev.date.slice(5, 7) === monthStr) return true;
        return false;
      })
      .map((ev) => {
        const displayDate = ev.repeatYearly
          ? `${currentYear}-${ev.date.slice(5)}`
          : ev.date;
        return {
          id: `ev-${ev.id}`,
          date: displayDate,
          title: `${ev.emoji} ${ev.title}`,
          classNames: ['calendar-occasion-event'],
          extendedProps: {
            kind: 'event' as const,
            emoji: ev.emoji,
            eventTitle: ev.title,
            timeLabel: formatEventTime(ev.time),
          },
        };
      });
  }, [events, currentMonth, currentYear]);

  // Build FullCalendar items from annotations + events
  const calendarItems = useMemo(() => {
    const annotationItems = annotations.map((annotation) => {
      let emojis: string[] = [];
      try {
        emojis = JSON.parse(annotation.emojis);
      } catch {
        emojis = [];
      }

      const title = [annotation.completed ? '✓' : '', ...emojis]
        .filter(Boolean)
        .join(' ');

      return {
        id: `ann-${annotation.id}`,
        date: annotation.date,
        title: title || (annotation.completed ? '✓' : ''),
        classNames: [
          annotation.completed ? 'calendar-completed' : '',
          emojis.length > 0 ? 'calendar-emoji' : '',
        ].filter(Boolean),
        extendedProps: {
          kind: 'annotation' as const,
          completed: annotation.completed,
          emojis,
          note: annotation.note,
          userName: annotation.user?.displayName || '',
        },
      };
    });

    return [...monthEventsForGrid, ...annotationItems];
  }, [annotations, monthEventsForGrid]);

  // Upcoming events list (sorted chronologically from today)
  const upcomingEvents = useMemo(() => {
    return events
      .map((ev) => ({
        ...ev,
        ...computeEventOccurrence(ev.date, ev.repeatYearly, todayStr),
      }))
      .filter((ev) => ev.daysAway >= 0)
      .sort((a, b) => a.daysAway - b.daysAway);
  }, [events, todayStr]);

  // Events on the currently selected date in the Day Modal
  const selectedDayEvents = useMemo(() => {
    if (!selectedDate) return [];
    const selectedMmDd = selectedDate.slice(5);
    return events.filter(
      (ev) => ev.date === selectedDate || (ev.repeatYearly && ev.date.slice(5) === selectedMmDd)
    );
  }, [events, selectedDate]);

  const isSelectedFuture = selectedDate > todayStr;

  return (
    <PageTransition>
      <div className="p-4 max-w-4xl mx-auto space-y-5">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-2xl font-bold text-pink-900">Our Calendar</h1>
          <button
            type="button"
            onClick={() => openCreateEventModal(todayStr)}
            className="px-3.5 py-2 rounded-xl bg-pink-500 hover:bg-pink-600 text-white text-xs font-semibold shadow-sm active:scale-95 transition-all whitespace-nowrap"
          >
            + Add Event
          </button>
        </div>

        {/* Monthly Summary for past months */}
        {monthSummary && (
          <div className="p-4 bg-pink-50 rounded-xl border border-pink-200">
            <h3 className="text-sm font-semibold text-pink-800 mb-2">
              Monthly Memories
            </h3>
            <div className="flex flex-wrap gap-4 text-sm text-pink-700">
              <span>✓ {monthSummary.completedDays} check-ins</span>
              <span>🎉 {monthSummary.emojiDays} emoji days</span>
              <span>📝 {monthSummary.noteDays} note days</span>
            </div>
          </div>
        )}

        {/* Loading indicator */}
        {loading && (
          <div className="flex justify-center">
            <div className="w-6 h-6 border-2 border-pink-300 border-t-pink-600 rounded-full animate-spin" />
          </div>
        )}

        {/* FullCalendar */}
        <div className="calendar-wrapper rounded-xl overflow-hidden border border-pink-200 bg-white shadow-sm">
          <FullCalendar
            plugins={[dayGridPlugin, interactionPlugin]}
            initialView="dayGridMonth"
            timeZone="local"
            events={calendarItems}
            dateClick={handleDateClick}
            datesSet={handleDatesSet}
            headerToolbar={{
              left: 'prev',
              center: 'title',
              right: 'next',
            }}
            height="auto"
            dayCellClassNames={(arg) => {
              const d = arg.date;
              const year = d.getFullYear();
              const month = String(d.getMonth() + 1).padStart(2, '0');
              const day = String(d.getDate()).padStart(2, '0');
              const dateStr = `${year}-${month}-${day}`;
              const hasCompleted = annotations.some(
                (a) => a.date === dateStr && a.completed
              );
              return hasCompleted ? ['day-completed'] : [];
            }}
            eventContent={(eventInfo) => {
              const props = eventInfo.event.extendedProps;
              if (props.kind === 'event') {
                return (
                  <div className="text-[10px] leading-tight px-1 py-0.5 font-semibold text-rose-800 truncate">
                    <span>{props.emoji}</span>{' '}
                    <span>{props.eventTitle}</span>
                  </div>
                );
              }
              const { completed, emojis, note, userName } = props;
              return (
                <div className="text-xs leading-tight px-0.5">
                  {completed && <span className="text-pink-600 font-bold">✓</span>}
                  {emojis && emojis.length > 0 && (
                    <span className="ml-0.5">{emojis.join('')}</span>
                  )}
                  {note && note.trim().length > 0 && (
                    <span className="ml-0.5">📝</span>
                  )}
                  {userName && (
                    <span className="block text-[10px] text-pink-400 truncate">
                      {userName}
                    </span>
                  )}
                </div>
              );
            }}
          />
        </div>

        {/* Upcoming Events & Occasions */}
        <div className="bg-white rounded-2xl border border-pink-200 p-4 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-pink-900 flex items-center gap-1.5">
              <span>📅</span> Upcoming Events &amp; Occasions
            </h2>
            <span className="text-[11px] text-pink-500 font-medium">
              {upcomingEvents.length} upcoming
            </span>
          </div>

          {upcomingEvents.length === 0 ? (
            <p className="text-xs text-pink-400 italic py-2">
              No upcoming events yet. Tap &ldquo;+ Add Event&rdquo; or tap any date on the calendar (try Hinglish AI Magic Fill ✨).
            </p>
          ) : (
            <div className="space-y-2">
              {upcomingEvents.slice(0, 10).map((ev) => {
                const timeLabel = formatEventTime(ev.time);
                const badgeText =
                  ev.daysAway === 0
                    ? 'Today!'
                    : ev.daysAway === 1
                    ? 'Tomorrow'
                    : `In ${ev.daysAway}d`;
                return (
                  <div
                    key={ev.id}
                    className="p-3 rounded-xl bg-pink-50/70 border border-pink-100 flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-base">{ev.emoji}</span>
                        <span className="text-sm font-bold text-pink-900">{ev.title}</span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-pink-200/80 text-pink-800">
                          {badgeText}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-white text-pink-600 border border-pink-100">
                          {ev.category}
                        </span>
                      </div>
                      <p className="text-xs text-pink-600 mt-1">
                        {ev.nextDateStr}
                        {timeLabel ? ` • ${timeLabel}` : ''}
                        {ev.repeatYearly ? ' • Yearly 🔁' : ''}
                      </p>
                      {ev.notes && (
                        <p className="text-[11px] text-pink-500 mt-0.5 italic">{ev.notes}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEditEventModal(ev)}
                        className="px-2 py-1 text-[11px] font-semibold text-pink-600 hover:bg-pink-100 rounded-lg"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteEvent(ev.id)}
                        className="px-2 py-1 text-[11px] font-semibold text-rose-500 hover:bg-rose-50 rounded-lg"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Date View Modal — shows events + both users' check-ins */}
        {showViewModal && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-[60] p-4">
            <div className="bg-white rounded-2xl p-6 w-full max-w-sm shadow-xl border border-pink-200 max-h-[88vh] overflow-y-auto">
              <div className="flex items-start justify-between gap-2 mb-3">
                <div>
                  <h2 className="text-lg font-bold text-pink-900">{selectedDate}</h2>
                  <p className="text-xs text-pink-500">
                    {isSelectedFuture ? 'Future date — plan an occasion or exam' : 'Events & daily check-ins'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowViewModal(false);
                    openCreateEventModal(selectedDate);
                  }}
                  className="px-2.5 py-1.5 rounded-lg bg-pink-100 hover:bg-pink-200 text-pink-700 text-xs font-semibold shrink-0"
                >
                  + Event
                </button>
              </div>

              {/* Events for selected date */}
              {selectedDayEvents.length > 0 && (
                <div className="mb-4 space-y-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-pink-500">
                    Events
                  </p>
                  {selectedDayEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-rose-900">
                          {ev.emoji} {ev.title}
                        </span>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setShowViewModal(false);
                              openEditEventModal(ev);
                            }}
                            className="text-pink-600 hover:underline px-1"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteEvent(ev.id)}
                            className="text-rose-500 hover:underline px-1"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                      <p className="text-[11px] text-rose-700">
                        {ev.category}
                        {formatEventTime(ev.time) ? ` • ${formatEventTime(ev.time)}` : ''}
                        {ev.repeatYearly ? ' • Repeats yearly' : ''}
                      </p>
                      {ev.notes && <p className="text-[11px] text-rose-600 italic">{ev.notes}</p>}
                    </div>
                  ))}
                </div>
              )}

              {/* Daily Annotations (for today and past dates) */}
              {!isSelectedFuture && (
                <>
                  <p className="text-xs font-bold uppercase tracking-wider text-pink-500 mb-2">
                    Daily Check-ins
                  </p>
                  {(() => {
                    const dateAnnotations = annotations.filter((a) => a.date === selectedDate);
                    if (dateAnnotations.length === 0) {
                      return (
                        <p className="text-sm text-pink-400 italic mb-4">
                          No check-ins yet for this date.
                        </p>
                      );
                    }
                    return dateAnnotations.map((annotation) => {
                      let emojis: string[] = [];
                      try {
                        emojis = JSON.parse(annotation.emojis);
                      } catch {
                        emojis = [];
                      }
                      return (
                        <div
                          key={annotation.id}
                          className="mb-3 p-3 bg-pink-50 rounded-xl border border-pink-100"
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-sm font-semibold text-pink-800">
                              {annotation.user?.displayName || 'Unknown'}
                            </span>
                            {annotation.completed && (
                              <span className="text-xs bg-pink-200 text-pink-700 px-2 py-0.5 rounded-full font-medium">
                                ✓ Completed
                              </span>
                            )}
                          </div>
                          {emojis.length > 0 && (
                            <div className="text-lg mb-1">{emojis.join(' ')}</div>
                          )}
                          {annotation.note && annotation.note.trim().length > 0 && (
                            <p className="text-sm text-pink-700 mt-1">
                              📝 {annotation.note}
                            </p>
                          )}
                        </div>
                      );
                    });
                  })()}
                </>
              )}

              {/* Edit mode section (only for today/past dates) */}
              {showEditMode && !isSelectedFuture && (
                <div className="mt-4 pt-4 border-t border-pink-200">
                  <h3 className="text-sm font-semibold text-pink-800 mb-3">
                    Edit My Entry
                  </h3>

                  <label className="flex items-center gap-3 mb-4 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={modalCompleted}
                      onChange={(e) => setModalCompleted(e.target.checked)}
                      className="w-5 h-5 rounded border-pink-300 text-pink-600 focus:ring-pink-500"
                    />
                    <span className="text-pink-800 font-medium">Mark as completed</span>
                  </label>

                  <div className="mb-4">
                    <p className="text-sm font-medium text-pink-800 mb-2">Add emojis</p>
                    <div className="flex flex-wrap gap-2">
                      {EMOJI_OPTIONS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => toggleEmoji(emoji)}
                          className={`text-2xl p-1.5 rounded-lg transition-colors ${
                            modalEmojis.includes(emoji)
                              ? 'bg-pink-200 ring-2 ring-pink-400'
                              : 'bg-pink-50 hover:bg-pink-100'
                          }`}
                          aria-label={`Toggle emoji ${emoji}`}
                          aria-pressed={modalEmojis.includes(emoji)}
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="mb-4">
                    <p className="text-sm font-medium text-pink-800 mb-2">Add a note</p>
                    <textarea
                      value={modalNote}
                      onChange={(e) => setModalNote(e.target.value)}
                      placeholder="Write a note... (e.g. I missed you today 💕)"
                      className="w-full px-3 py-2.5 rounded-xl border border-pink-200 text-pink-900 placeholder-pink-300 focus:outline-none focus:ring-2 focus:ring-pink-400 focus:border-transparent resize-none"
                      rows={3}
                    />
                  </div>

                  <div className="flex gap-3">
                    <button
                      type="button"
                      onClick={() => setShowEditMode(false)}
                      className="flex-1 px-4 py-2.5 rounded-xl border border-pink-300 text-pink-700 font-medium hover:bg-pink-50 transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSave}
                      disabled={saving}
                      className="flex-1 px-4 py-2.5 rounded-xl bg-pink-500 text-white font-medium hover:bg-pink-600 disabled:opacity-50 transition-colors"
                    >
                      {saving ? 'Saving...' : 'Save'}
                    </button>
                  </div>
                </div>
              )}

              {/* Bottom actions */}
              {!showEditMode && (
                <div className="flex gap-3 mt-4">
                  <button
                    type="button"
                    onClick={() => {
                      setShowViewModal(false);
                      setShowEditMode(false);
                    }}
                    className="flex-1 px-4 py-2.5 rounded-xl border border-pink-300 text-pink-700 font-medium hover:bg-pink-50 transition-colors"
                  >
                    Close
                  </button>
                  {!isSelectedFuture && (
                    <button
                      type="button"
                      onClick={openEditMode}
                      className="flex-1 px-4 py-2.5 rounded-xl bg-pink-500 text-white font-medium hover:bg-pink-600 transition-colors"
                    >
                      Mark / Edit
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Add / Edit Event Modal (with Gemini Hinglish Magic Fill ✨) */}
        {showEventModal && (
          <div className="fixed inset-0 bg-black/40 flex items-end sm:items-center justify-center z-[60] p-4">
            <div className="bg-white rounded-t-3xl sm:rounded-2xl p-5 w-full max-w-md shadow-xl border border-pink-200 max-h-[88vh] overflow-y-auto space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-pink-900">
                  {editingEventId ? 'Edit Event' : 'Add Occasion / Exam / Reminder'}
                </h2>
                <button
                  type="button"
                  onClick={() => setShowEventModal(false)}
                  className="text-pink-400 hover:text-pink-600 font-bold px-2 py-1"
                >
                  ✕
                </button>
              </div>

              {/* Hinglish / English Magic Fill */}
              {!editingEventId && (
                <div className="p-3 bg-pink-50/90 rounded-xl border border-pink-200 space-y-2">
                  <label className="block text-xs font-bold text-pink-800">
                    ✨ Magic Fill (English or Hinglish)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={aiPromptText}
                      onChange={(e) => setAiPromptText(e.target.value)}
                      placeholder="e.g. kal subah 9 baje BIN 409 exam hai"
                      className="flex-1 px-3 py-2 rounded-lg border border-pink-200 text-xs text-pink-900 bg-white focus:outline-none focus:ring-2 focus:ring-pink-300"
                    />
                    <button
                      type="button"
                      onClick={handleMagicFill}
                      disabled={aiParsing || !aiPromptText.trim()}
                      className="px-3 py-2 rounded-lg bg-pink-500 hover:bg-pink-600 text-white text-xs font-semibold disabled:opacity-50 shrink-0"
                    >
                      {aiParsing ? 'Filling...' : 'Magic Fill'}
                    </button>
                  </div>
                  {aiError && <p className="text-[11px] text-rose-600">{aiError}</p>}
                </div>
              )}

              <form onSubmit={handleSaveEvent} className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-pink-700 mb-1">
                    Event Title
                  </label>
                  <input
                    type="text"
                    required
                    value={evTitle}
                    onChange={(e) => setEvTitle(e.target.value)}
                    placeholder="e.g. BIN 409 Exam / Anniversary"
                    className="w-full px-3 py-2 rounded-lg border border-pink-200 text-sm text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-pink-700 mb-1">
                      Date
                    </label>
                    <input
                      type="date"
                      required
                      value={evDate}
                      onChange={(e) => setEvDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-pink-200 text-sm text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-pink-700 mb-1">
                      Time (optional)
                    </label>
                    <input
                      type="time"
                      value={evTime}
                      onChange={(e) => setEvTime(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-pink-200 text-sm text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-pink-700 mb-1">
                    Category
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {EVENT_CATEGORIES.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setEvCategory(cat)}
                        className={`py-2 px-1 rounded-lg text-xs font-semibold border transition-all ${
                          evCategory === cat
                            ? 'bg-pink-500 text-white border-pink-500'
                            : 'bg-white text-pink-700 border-pink-200 hover:bg-pink-50'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-pink-700 mb-1">
                    Icon
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {EVENT_EMOJI_OPTIONS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => setEvEmoji(emoji)}
                        className={`text-xl p-1.5 rounded-lg ${
                          evEmoji === emoji ? 'bg-pink-200 ring-2 ring-pink-400' : 'bg-pink-50'
                        }`}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-pink-700 mb-1">
                    Notes (optional)
                  </label>
                  <input
                    type="text"
                    value={evNotes}
                    onChange={(e) => setEvNotes(e.target.value)}
                    placeholder="e.g. Room JM 103, bring admit card"
                    className="w-full px-3 py-2 rounded-lg border border-pink-200 text-sm text-pink-900 focus:outline-none focus:ring-2 focus:ring-pink-300"
                  />
                </div>

                <div className="space-y-2 pt-1 text-xs text-pink-800">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={evRepeatYearly}
                      onChange={(e) => setEvRepeatYearly(e.target.checked)}
                      className="w-4 h-4 rounded border-pink-300 text-pink-600"
                    />
                    <span>Repeat every year (birthdays / anniversaries)</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={evNotifyOnDay}
                      onChange={(e) => setEvNotifyOnDay(e.target.checked)}
                      className="w-4 h-4 rounded border-pink-300 text-pink-600"
                    />
                    <span>Send lock-screen notification on event day</span>
                  </label>
                  {evNotifyOnDay && (
                    <label className="flex items-center gap-2 cursor-pointer pl-6">
                      <input
                        type="checkbox"
                        checked={evNotifyWhenPaused}
                        onChange={(e) => setEvNotifyWhenPaused(e.target.checked)}
                        className="w-4 h-4 rounded border-pink-300 text-pink-600"
                      />
                      <span>Notify even when daily alerts are paused (Exam Mode)</span>
                    </label>
                  )}
                </div>

                {evError && (
                  <p className="text-xs text-rose-600 bg-rose-50 border border-rose-200 rounded-lg p-2">
                    {evError}
                  </p>
                )}

                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowEventModal(false)}
                    className="flex-1 px-4 py-2.5 rounded-xl border border-pink-300 text-pink-700 font-medium text-xs"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={evSaving}
                    className="flex-1 px-4 py-2.5 rounded-xl bg-pink-500 text-white font-semibold text-xs hover:bg-pink-600 disabled:opacity-50"
                  >
                    {evSaving ? 'Saving...' : editingEventId ? 'Save Changes' : 'Save Event'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Custom CSS for FullCalendar pink theme */}
        <style jsx global>{`
          .calendar-wrapper .fc {
            --fc-border-color: #fbcfe8;
            --fc-today-bg-color: #fdf2f8;
            --fc-event-bg-color: #fce7f3;
            --fc-event-border-color: #f9a8d4;
            --fc-event-text-color: #831843;
            font-family: inherit;
          }

          .calendar-wrapper .fc .fc-toolbar-title {
            font-size: 1.1rem;
            font-weight: 700;
            color: #831843;
          }

          .calendar-wrapper .fc .fc-button {
            background-color: #ec4899;
            border-color: #ec4899;
            border-radius: 0.5rem;
            font-weight: 500;
            padding: 0.3rem 0.7rem;
          }

          .calendar-wrapper .fc .fc-button:hover {
            background-color: #db2777;
            border-color: #db2777;
          }

          .calendar-wrapper .fc .fc-button:active,
          .calendar-wrapper .fc .fc-button.fc-button-active {
            background-color: #be185d;
            border-color: #be185d;
          }

          .calendar-wrapper .fc .fc-col-header-cell {
            background-color: #fdf2f8;
            color: #9d174d;
            font-size: 0.75rem;
            font-weight: 600;
            padding: 0.5rem 0;
          }

          .calendar-wrapper .fc .fc-daygrid-day-number {
            color: #831843;
            font-size: 0.85rem;
            padding: 4px 6px;
          }

          .calendar-wrapper .fc .fc-daygrid-day.fc-day-today .fc-daygrid-day-number {
            background-color: #ec4899;
            color: white;
            border-radius: 50%;
            width: 1.6rem;
            height: 1.6rem;
            display: flex;
            align-items: center;
            justify-content: center;
          }

          .calendar-wrapper .day-completed .fc-daygrid-day-number {
            text-decoration: line-through;
            text-decoration-color: #ec4899;
            text-decoration-thickness: 2px;
          }

          .calendar-wrapper .fc .fc-daygrid-event {
            border-radius: 4px;
            padding: 1px 3px;
            margin: 1px 2px;
            border: none;
          }

          .calendar-wrapper .fc .fc-h-event {
            background-color: #fce7f3;
            border: 1px solid #f9a8d4;
          }

          .calendar-wrapper .fc .calendar-occasion-event {
            background-color: #ffe4e6 !important;
            border: 1px solid #fda4af !important;
          }

          .calendar-wrapper .fc .fc-daygrid-day:hover {
            background-color: #fdf2f8;
            cursor: pointer;
          }

          .calendar-wrapper .fc .fc-daygrid-day.fc-day-other .fc-daygrid-day-number {
            color: #f9a8d4;
          }
        `}</style>
      </div>
    </PageTransition>
  );
}
