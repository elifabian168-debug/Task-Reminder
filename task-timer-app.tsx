import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Play, Check, X, Clock, Flame, History as HistoryIcon,
  LayoutDashboard, Search, RotateCcw, Target,
  Calendar, Repeat, Bell, BellOff, Moon, Sun,
  Plus, Award, Zap, BarChart3, ChevronLeft, ChevronRight, Pause,
  Star, Medal, Trash2, Flag, AlertTriangle, Pencil, ChevronRight as Chevron,
  ChevronDown, Pin, GripVertical, Sparkles, Keyboard,
} from 'lucide-react';

// ============================================================================
// Types
// ============================================================================
type Outcome = 'success' | 'failure' | 'abandoned';
type Priority = 'urgent' | 'normal';
type Recurrence = 'none' | 'daily' | 'weekly' | 'weekdays';

interface Category {
  id: string;
  name: string;
  color: string;
}

interface ScheduledTask {
  id: string;
  name: string;
  why?: string;
  categoryId: string | null;
  priority: Priority;
  dueAt: number;
  recurrence: Recurrence;
  createdAt: number;
  active: boolean;
  snoozedInstances?: Record<string, number>; // originalInstanceKey -> newInstanceAt
}

interface PendingTask {
  id: string;
  name: string;
  why?: string;
  categoryId: string | null;
  priority: Priority;
  durationSeconds: number;
  createdAt: number;
  pinned?: boolean;
  order?: number; // user-defined ordering; lower = top
}

interface Task {
  id: string;
  name: string;
  why?: string;
  note?: string;              // what happened — jotted on complete
  failNote?: string;          // why did this fail — jotted on failure
  categoryId: string | null;
  priority: Priority;
  durationSeconds: number;    // the limit
  actualSeconds?: number;     // how long it actually took
  outcome: Outcome;
  completedAt: number;
  xpDelta: number;
  scheduledId?: string;
  type: 'timed' | 'scheduled';
}

interface ActiveTask {
  id: string;
  name: string;
  why?: string;
  categoryId: string | null;
  priority: Priority;
  durationSeconds: number;
  originalDuration: number;
  startedAt: number;
  pauseOffset: number;
  pausedAt: number | null;
  scheduledId?: string;
  pendingId?: string;
  order?: number; // for user-defined ordering of concurrent tasks
}

interface AppState {
  history: Task[];
  activeTasks: ActiveTask[];
  pending: PendingTask[];
  scheduled: ScheduledTask[];
  categories: Category[];
  streak: { count: number; lastSuccessDate: string | null };
  xp: number;
  badges: string[];
  firstTaskDate: string | null;
  autoFailedInstances: Record<string, true>;
  missedAcknowledged: boolean;
  lastDuration: number;
  settings: {
    notifications: boolean;
    sound: boolean;
    theme: 'light' | 'dark';
    gracePeriodMin: number; // minutes after due before auto-fail
  };
}

interface Badge {
  id: string;
  name: string;
  description: string;
  icon: React.ReactNode;
  check: (state: AppState) => boolean;
}

// ============================================================================
// Storage
// ============================================================================
const STORAGE_KEY = 'mastery:state:v7';

const defaultCategories: Category[] = [
  { id: 'work', name: 'Work', color: '#2563eb' },
  { id: 'personal', name: 'Personal', color: '#7c3aed' },
  { id: 'health', name: 'Health', color: '#10b981' },
  { id: 'learning', name: 'Learning', color: '#f59e0b' },
];

const emptyState: AppState = {
  history: [],
  activeTasks: [],
  pending: [],
  scheduled: [],
  categories: defaultCategories,
  streak: { count: 0, lastSuccessDate: null },
  xp: 0,
  badges: [],
  firstTaskDate: null,
  autoFailedInstances: {},
  missedAcknowledged: true,
  lastDuration: 30 * 60,
  lastWeeklyReviewWeek: null,
  dailyIntention: null,
  settings: { notifications: false, sound: true, theme: 'light', gracePeriodMin: 10, weeklyReviewDay: 0 },
};

async function loadState(): Promise<AppState> {
  try {
    const r = await window.storage.get(STORAGE_KEY);
    if (r && r.value) {
      const parsed = JSON.parse(r.value) as Partial<AppState>;
      return {
        ...emptyState,
        ...parsed,
        activeTasks: parsed.activeTasks || [],
        pending: parsed.pending || [],
        autoFailedInstances: parsed.autoFailedInstances || {},
        settings: { ...emptyState.settings, ...(parsed.settings || {}) },
      };
    }
    return emptyState;
  } catch {
    return emptyState;
  }
}

async function saveState(state: AppState) {
  try {
    await window.storage.set(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.error('Save failed', err);
  }
}

// ============================================================================
// Utilities
// ============================================================================
const formatTime = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
};

const formatDuration = (seconds: number): string => {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
};

const formatRelative = (ts: number): string => {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
};

const dateKey = (ts: number): string => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const startOfWeek = (d: Date) => {
  const s = startOfDay(d);
  s.setDate(s.getDate() - s.getDay());
  return s;
};

const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// ISO-week-style identifier scoped to the user's current week-start day.
// Returns something like "2026-W17" — same value through Sat (or whatever),
// changes the next week. Used to fire Weekly Review at most once per week.
const weekIdentifier = (date: Date): string => {
  const ws = startOfWeek(date);
  return `${ws.getFullYear()}-W${ws.getMonth()}-${ws.getDate()}`;
};

// ============================================================================
// XP & Levels
// ============================================================================
const xpForLevel = (level: number) => 50 * level * (level + 1) / 2;
const levelFromXp = (xp: number): number => {
  let lv = 0;
  while (xpForLevel(lv + 1) <= xp) lv++;
  return Math.max(1, lv + (xp > 0 ? 1 : 0));
};
const levelTitle = (lv: number): string => {
  if (lv >= 20) return 'This is just who you are now';
  if (lv >= 15) return 'Locked in';
  if (lv >= 10) return 'Disciplined';
  if (lv >= 6) return 'Focused';
  if (lv >= 3) return 'Building the habit';
  return 'Getting started';
};
const xpProgress = (xp: number) => {
  const lv = levelFromXp(xp);
  const prevReq = lv > 1 ? xpForLevel(lv - 1) : 0;
  const nextReq = xpForLevel(lv);
  const into = xp - prevReq;
  const total = nextReq - prevReq;
  return { level: lv, into, total, percent: total > 0 ? (into / total) * 100 : 0, nextReq };
};

// ============================================================================
// Copy
// ============================================================================
const successLines = ['Nice.', 'Done.', 'Clean.', 'Good.', 'Got it.'];
const failureLines = ["Time's up.", "Didn't make it.", 'Out of time.', 'Next one.'];
const pickLine = (arr: string[]) => arr[Math.floor(Math.random() * arr.length)];

// ============================================================================
// Badges
// ============================================================================
const BADGES: Badge[] = [
  { id: 'hot_streak', name: 'Hot Streak', description: '10 tasks in a row', icon: <Flame className="w-5 h-5" />,
    check: (s) => { let c = 0; for (const t of s.history) { if (t.outcome === 'success') c++; else break; if (c >= 10) return true; } return false; }},
  { id: 'sharpshooter', name: 'Sharpshooter', description: '75%+ rate, 20+ tasks', icon: <Target className="w-5 h-5" />,
    check: (s) => { if (s.history.length < 20) return false; const w = s.history.filter((t) => t.outcome === 'success').length; return w / s.history.length >= 0.75; }},
  { id: 'half_century', name: 'Half Century', description: '50 tasks done', icon: <Medal className="w-5 h-5" />,
    check: (s) => s.history.filter((t) => t.outcome === 'success').length >= 50 },
  { id: 'centurion', name: 'Centurion', description: '100 tasks done', icon: <Award className="w-5 h-5" />,
    check: (s) => s.history.filter((t) => t.outcome === 'success').length >= 100 },
  { id: 'week_warrior', name: 'Week Warrior', description: '7 days in a row', icon: <Star className="w-5 h-5" />,
    check: (s) => s.streak.count >= 7 },
  { id: 'monthly_master', name: 'Monthly Master', description: '30 days in a row', icon: <Award className="w-5 h-5" />,
    check: (s) => s.streak.count >= 30 },
];

// ============================================================================
// Sound
// ============================================================================
const playSuccessSound = () => {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.1);
      gain.gain.setValueAtTime(0.0001, now + i * 0.1);
      gain.gain.exponentialRampToValueAtTime(0.25, now + i * 0.1 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.1 + 0.3);
      osc.start(now + i * 0.1); osc.stop(now + i * 0.1 + 0.3);
    });
    setTimeout(() => ctx.close(), 800);
  } catch {}
};

const playFailureSound = () => {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const now = ctx.currentTime;
    [392, 311.13].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now + i * 0.2);
      gain.gain.setValueAtTime(0.0001, now + i * 0.2);
      gain.gain.exponentialRampToValueAtTime(0.2, now + i * 0.2 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.2 + 0.4);
      osc.start(now + i * 0.2); osc.stop(now + i * 0.2 + 0.4);
    });
    setTimeout(() => ctx.close(), 1000);
  } catch {}
};

// ============================================================================
// Tab title
// ============================================================================
const useTabTitle = (title: string) => {
  useEffect(() => {
    const prev = document.title;
    document.title = title;
    return () => { document.title = prev; };
  }, [title]);
};

// ============================================================================
// Hold-to-confirm — resets when pointer leaves
// ============================================================================
interface HoldButtonProps {
  onConfirm: () => void;
  children: React.ReactNode;
  className?: string;
  duration?: number;
  disabled?: boolean;
  fillColor?: string;
}

const HoldButton: React.FC<HoldButtonProps> = ({
  onConfirm, children, className = '', duration = 700, disabled, fillColor = 'rgba(34, 197, 94, 0.5)',
}) => {
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef<number>(0);
  const doneRef = useRef(false);

  const stop = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    setHolding(false);
    if (!doneRef.current) setProgress(0); // snap back to zero on release or leave
  }, []);

  const tick = useCallback(() => {
    const elapsed = Date.now() - startRef.current;
    const p = Math.min(1, elapsed / duration);
    setProgress(p);
    if (p >= 1 && !doneRef.current) {
      doneRef.current = true;
      onConfirm();
      setHolding(false);
      setTimeout(() => { setProgress(0); doneRef.current = false; }, 400);
      return;
    }
    rafRef.current = requestAnimationFrame(tick);
  }, [duration, onConfirm]);

  const start = () => {
    if (disabled || doneRef.current) return;
    startRef.current = Date.now();
    setHolding(true);
    rafRef.current = requestAnimationFrame(tick);
  };

  useEffect(() => () => { if (rafRef.current !== null) cancelAnimationFrame(rafRef.current); }, []);

  return (
    <button
      onMouseDown={start}
      onMouseUp={stop}
      onMouseLeave={stop}
      onTouchStart={(e) => { e.preventDefault(); start(); }}
      onTouchEnd={stop}
      onTouchCancel={stop}
      disabled={disabled}
      className={`relative overflow-hidden select-none ${className} ${holding ? 'scale-[0.98]' : ''} transition-transform`}
    >
      <div className="absolute inset-0 pointer-events-none" style={{
        width: `${progress * 100}%`,
        backgroundColor: fillColor,
        transition: holding ? 'none' : 'width 0.18s ease-out',
      }} />
      <span className="relative flex items-center justify-center gap-2">
        {children}
        {holding && progress < 1 && (
          <span className="text-[10px] font-normal opacity-70 tracking-wide">hold</span>
        )}
      </span>
    </button>
  );
};

// ============================================================================
// Edit Task Modal
// ============================================================================
interface EditModalProps {
  open: boolean;
  onClose: () => void;
  categories: Category[];
  task: PendingTask | ScheduledTask | null;
  kind: 'pending' | 'scheduled' | null;
  onSavePending: (id: string, updates: Partial<PendingTask>) => void;
  onSaveScheduled: (id: string, updates: Partial<ScheduledTask>) => void;
}

const EditModal: React.FC<EditModalProps> = ({ open, onClose, categories, task, kind, onSavePending, onSaveScheduled }) => {
  const [name, setName] = useState('');
  const [why, setWhy] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [urgent, setUrgent] = useState(false);
  const [minutes, setMinutes] = useState(30);
  const [dueDay, setDueDay] = useState('');
  const [dueTime, setDueTime] = useState('');
  const [recurrence, setRecurrence] = useState<Recurrence>('none');

  useEffect(() => {
    if (!task) return;
    setName(task.name);
    setWhy(task.why ?? '');
    setCategoryId(task.categoryId);
    setUrgent(task.priority === 'urgent');
    if (kind === 'pending') {
      const p = task as PendingTask;
      setMinutes(Math.floor(p.durationSeconds / 60));
    } else if (kind === 'scheduled') {
      const s = task as ScheduledTask;
      const d = new Date(s.dueAt);
      setDueDay(d.toISOString().slice(0, 10));
      setDueTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
      setRecurrence(s.recurrence);
    }
  }, [task, kind]);

  if (!open || !task || !kind) return null;

  const handleSave = () => {
    const priority: Priority = urgent ? 'urgent' : 'normal';
    if (kind === 'pending') {
      onSavePending(task.id, { name: name.trim(), why: why.trim() || undefined, categoryId, priority, durationSeconds: minutes * 60 });
    } else {
      const [y, m, d] = dueDay.split('-').map(Number);
      const [hh, mm] = dueTime.split(':').map(Number);
      const dueAt = new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
      onSaveScheduled(task.id, { name: name.trim(), why: why.trim() || undefined, categoryId, priority, dueAt, recurrence });
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4 animate-fade-in" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 w-full max-w-md shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-slate-900 dark:text-slate-100">Edit task</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="space-y-3">
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Task name" maxLength={100}
            className="w-full px-3 py-2.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-100 text-sm" />
          <input type="text" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why? (optional)" maxLength={120}
            className="w-full px-3 py-2 rounded-lg bg-transparent border-b border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 placeholder:text-slate-400 focus:outline-none focus:border-slate-900 dark:focus:border-slate-100 text-sm italic" />

          <div className="flex items-center gap-1 flex-wrap">
            <button onClick={() => setCategoryId(null)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                categoryId === null ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}>—</button>
            {categories.map((c) => {
              const active = categoryId === c.id;
              return (
                <button key={c.id} onClick={() => setCategoryId(c.id)}
                  style={active ? { backgroundColor: c.color, color: 'white' } : {}}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center gap-1 ${
                    active ? '' : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}>
                  {!active && <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: c.color }} />}
                  {c.name}
                </button>
              );
            })}
            <button onClick={() => setUrgent(!urgent)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center gap-1 ${
                urgent ? 'bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400' : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}>
              <Flag className={`w-3 h-3 ${urgent ? 'fill-current' : ''}`} /> Urgent
            </button>
          </div>

          {kind === 'pending' ? (
            <div className="flex items-center bg-slate-50 dark:bg-slate-800 rounded-lg focus-within:ring-2 focus-within:ring-slate-900 dark:focus-within:ring-slate-100 transition-all">
              <input type="number" value={minutes}
                onChange={(e) => setMinutes(Math.max(1, Math.min(999, parseInt(e.target.value) || 1)))}
                min={1} max={999}
                className="flex-1 min-w-0 pl-3 pr-1 py-2 bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none tabular-nums text-sm" />
              <span className="pr-3 pl-1 text-xs text-slate-500 dark:text-slate-400 font-medium pointer-events-none select-none">min</span>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <input type="date" value={dueDay} onChange={(e) => setDueDay(e.target.value)}
                  className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-transparent text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-100 text-sm" />
                <input type="time" value={dueTime} onChange={(e) => setDueTime(e.target.value)}
                  className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-transparent text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-100 text-sm tabular-nums" />
              </div>
              <div className="flex gap-1 flex-wrap items-center">
                <span className="text-xs text-slate-500 dark:text-slate-400 mr-1">Repeat:</span>
                {(['none', 'daily', 'weekdays', 'weekly'] as Recurrence[]).map((r) => {
                  const active = recurrence === r;
                  const labels: Record<Recurrence, string> = { none: 'Once', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly' };
                  return (
                    <button key={r} onClick={() => setRecurrence(r)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                        active ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}>{labels[r]}</button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        <div className="flex gap-2 mt-5">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-lg text-sm font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">
            Cancel
          </button>
          <button onClick={handleSave} disabled={!name.trim()}
            className={`flex-1 py-2.5 rounded-lg text-sm font-semibold transition-colors ${
              name.trim() ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90' : 'bg-slate-200 dark:bg-slate-700 text-slate-400 cursor-not-allowed'
            }`}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// Complete Note Prompt — tiny inline input after holding Done
// ============================================================================
interface CompletionNoteProps {
  kind: 'success' | 'failure' | 'abandoned';
  onSubmit: (note: string) => void;
  onSkip: () => void;
}

const CompletionNote: React.FC<CompletionNoteProps> = ({ kind, onSubmit, onSkip }) => {
  const [note, setNote] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);

  const placeholder =
    kind === 'success' ? "What'd you do? (optional)" :
    kind === 'failure' ? "What got in the way? (optional)" :
    "What happened? (optional)";

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 ring-1 ring-slate-200/70 dark:ring-slate-800 animate-fade-in">
      <input ref={ref} type="text" value={note} onChange={(e) => setNote(e.target.value)}
        placeholder={placeholder} maxLength={200}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onSubmit(note.trim());
          if (e.key === 'Escape') onSkip();
        }}
        className="w-full px-3 py-2 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none" />
      <div className="flex justify-end gap-2 mt-2">
        <button onClick={onSkip} className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors">
          Skip
        </button>
        <button onClick={() => onSubmit(note.trim())} className="text-xs font-semibold text-slate-900 dark:text-slate-100 hover:opacity-70 transition-opacity">
          Save
        </button>
      </div>
    </div>
  );
};

// ============================================================================
// Active Task Card
// ============================================================================
interface ActiveTaskProps {
  task: ActiveTask;
  categories: Category[];
  settings: AppState['settings'];
  onComplete: (id: string, note?: string) => void;
  onFail: (id: string, note?: string) => void;
  onAbandon: (id: string, note?: string) => void;
  onExtend: (id: string, seconds: number) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  focused: boolean;
  shouldSetTitle: boolean;
  showDragHandle?: boolean;
}

const ActiveTaskCard: React.FC<ActiveTaskProps> = ({
  task, categories, settings, onComplete, onFail, onAbandon, onExtend, onPause, onResume, focused, shouldSetTitle, showDragHandle,
}) => {
  const [now, setNow] = useState(Date.now());
  const [status, setStatus] = useState<'running' | 'paused' | 'success' | 'failure' | 'abandoned'>(task.pausedAt ? 'paused' : 'running');
  const [endMessage, setEndMessage] = useState<string>('');
  const [actualSeconds, setActualSeconds] = useState<number | null>(null);
  const [awaitingNote, setAwaitingNote] = useState<null | 'success' | 'failure' | 'abandoned'>(null);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const failedRef = useRef(false);

  useEffect(() => {
    setStatus(task.pausedAt ? 'paused' : 'running');
  }, [task.pausedAt]);

  // Elapsed time is based on current wall clock, minus start, minus total paused time.
  // Importantly, `durationSeconds` is the current (possibly extended) limit.
  const elapsedSec = status === 'paused' && task.pausedAt
    ? Math.floor((task.pausedAt - task.startedAt - task.pauseOffset) / 1000)
    : Math.floor((now - task.startedAt - task.pauseOffset) / 1000);
  const remaining = Math.max(0, task.durationSeconds - elapsedSec);

  useEffect(() => {
    if (status !== 'running') return;
    const tick = () => setNow(Date.now());
    const interval = setInterval(tick, 250);
    tick();
    return () => clearInterval(interval);
  }, [status]);

  useEffect(() => {
    if (remaining <= 0 && status === 'running' && !failedRef.current) {
      failedRef.current = true;
      setStatus('failure');
      setEndMessage(pickLine(failureLines));
      setActualSeconds(elapsedSec);
      if (settings.sound) playFailureSound();
      if (settings.notifications && 'Notification' in window && Notification.permission === 'granted') {
        try { new Notification("Time's up.", { body: task.name }); } catch {}
      }
      // Let the animation play, then prompt for optional note
      setTimeout(() => setAwaitingNote('failure'), 1400);
    }
  }, [remaining, status, elapsedSec, task.name, settings.notifications, settings.sound]);

  // Tab title — show focused task always when running; otherwise show the one we're focused on.
  useTabTitle(shouldSetTitle && (status === 'running' || status === 'paused')
    ? `${formatTime(remaining)} — ${task.name}`
    : 'Mastery');

  const handleComplete = () => {
    if (status !== 'running' && status !== 'paused') return;
    setActualSeconds(elapsedSec);
    setStatus('success');
    setEndMessage(pickLine(successLines));
    if (settings.sound) playSuccessSound();
    setTimeout(() => setAwaitingNote('success'), 1000);
  };

  const handleAbandon = () => {
    if (!confirmAbandon) {
      setConfirmAbandon(true);
      setTimeout(() => setConfirmAbandon(false), 3000);
      return;
    }
    if (status !== 'running' && status !== 'paused') return;
    setActualSeconds(elapsedSec);
    setStatus('abandoned');
    setEndMessage('Gave up.');
    setTimeout(() => setAwaitingNote('abandoned'), 800);
  };

  const submitNote = (note: string) => {
    const t = task.id;
    const n = note.trim() || undefined;
    if (awaitingNote === 'success') onComplete(t, n);
    else if (awaitingNote === 'failure') onFail(t, n);
    else if (awaitingNote === 'abandoned') onAbandon(t, n);
  };

  const skipNote = () => {
    const t = task.id;
    if (awaitingNote === 'success') onComplete(t, undefined);
    else if (awaitingNote === 'failure') onFail(t, undefined);
    else if (awaitingNote === 'abandoned') onAbandon(t, undefined);
  };

  const category = categories.find((c) => c.id === task.categoryId);
  const isUrgent = task.priority === 'urgent';

  const size = focused ? 300 : 72;
  const stroke = focused ? 10 : 6;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const progress = task.durationSeconds > 0 ? Math.max(0, Math.min(1, remaining / task.durationSeconds)) : 0;
  const offset = circumference * (1 - progress);

  const ringColor =
    status === 'success' ? 'stroke-emerald-500' :
    status === 'failure' || status === 'abandoned' ? 'stroke-red-500' :
    status === 'paused' ? 'stroke-slate-400' :
    remaining <= 10 ? 'stroke-red-500' : 'stroke-slate-900 dark:stroke-slate-100';

  const textColor =
    status === 'success' ? 'text-emerald-600 dark:text-emerald-400' :
    status === 'failure' || status === 'abandoned' ? 'text-red-600 dark:text-red-400' :
    remaining <= 10 ? 'text-red-600 dark:text-red-400' :
    'text-slate-900 dark:text-slate-100';

  if (!focused) {
    // Compact row
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-3 ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm flex items-center gap-3">
        <div className="relative flex-shrink-0" style={{ width: size, height: size }}>
          <svg width={size} height={size} className="transform -rotate-90">
            <circle cx={size / 2} cy={size / 2} r={radius} strokeWidth={stroke} fill="none" className="stroke-slate-100 dark:stroke-slate-800" stroke="currentColor" />
            <circle cx={size / 2} cy={size / 2} r={radius} strokeWidth={stroke} fill="none" strokeLinecap="round"
              strokeDasharray={circumference} strokeDashoffset={offset}
              className={`${ringColor} transition-all duration-500 ease-linear`} />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center">
            <span className={`font-mono text-xs font-semibold ${textColor}`}>{formatTime(remaining)}</span>
          </div>
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{task.name}</span>
            {isUrgent && <Flag className="w-3 h-3 text-red-500 fill-red-500 flex-shrink-0" />}
          </div>
          {task.why && <div className="text-xs text-slate-500 dark:text-slate-400 italic truncate">— {task.why}</div>}
        </div>
        <HoldButton onConfirm={handleComplete}
          className="flex-shrink-0 px-3 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold">
          <Check className="w-3.5 h-3.5" strokeWidth={3} /> Done
        </HoldButton>
      </div>
    );
  }

  if (awaitingNote) {
    return (
      <div className="space-y-3">
        <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm">
          <div className="text-center">
            <div className="flex items-center justify-center gap-1.5 mb-1 flex-wrap">
              {category && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium"
                  style={{ backgroundColor: `${category.color}25`, color: category.color }}>
                  {category.name}
                </span>
              )}
              {isUrgent && <Flag className="w-3 h-3 text-red-500 fill-red-500" />}
            </div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 break-words">{task.name}</h2>
            <div className="mt-3 flex flex-col items-center gap-1">
              {awaitingNote === 'success' ? (
                <Check className="w-12 h-12 text-emerald-500 animate-pop" strokeWidth={2.5} />
              ) : (
                <X className="w-12 h-12 text-red-500 animate-pop" strokeWidth={2.5} />
              )}
              <div className={`text-base font-semibold ${awaitingNote === 'success' ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                {endMessage}
              </div>
              {actualSeconds !== null && awaitingNote === 'success' && (
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  done in {formatTime(actualSeconds)}
                  {actualSeconds < task.durationSeconds && ` · ${formatTime(task.durationSeconds - actualSeconds)} to spare`}
                </div>
              )}
            </div>
          </div>
        </div>
        <CompletionNote kind={awaitingNote} onSubmit={submitNote} onSkip={skipNote} />
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm">
      <div className="text-center mb-4">
        <div className="flex items-center justify-center gap-1.5 mb-2 flex-wrap">
          {category && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium"
              style={{ backgroundColor: `${category.color}25`, color: category.color }}>
              {category.name}
            </span>
          )}
          {isUrgent && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400">
              <Flag className="w-2.5 h-2.5 fill-current" /> Urgent
            </span>
          )}
        </div>
        <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 break-words leading-tight">
          {task.name}
        </h2>
        {task.why && (
          <div className="mt-2 text-sm text-slate-500 dark:text-slate-400 italic">
            — {task.why}
          </div>
        )}
      </div>

      <div className="flex justify-center my-6">
        <div className="relative" style={{ width: size, height: size }}>
          <svg width={size} height={size} className="transform -rotate-90">
            <circle cx={size / 2} cy={size / 2} r={radius} strokeWidth={stroke} fill="none"
              className="stroke-slate-100 dark:stroke-slate-800" stroke="currentColor" />
            <circle cx={size / 2} cy={size / 2} r={radius} strokeWidth={stroke} fill="none"
              strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={offset}
              className={`${ringColor} transition-all duration-500 ease-linear`} />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            {status === 'success' ? (
              <div className="flex flex-col items-center animate-pop">
                <Check className="w-20 h-20 text-emerald-500" strokeWidth={2.5} />
                <div className="mt-2 text-base font-semibold text-emerald-600 dark:text-emerald-400">{endMessage}</div>
                {actualSeconds !== null && (
                  <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    {formatTime(actualSeconds)}
                  </div>
                )}
              </div>
            ) : status === 'failure' || status === 'abandoned' ? (
              <div className="flex flex-col items-center animate-pop">
                <X className="w-20 h-20 text-red-500" strokeWidth={2.5} />
                <div className="mt-2 text-base font-semibold text-red-600 dark:text-red-400">{endMessage}</div>
              </div>
            ) : (
              <>
                <div className={`font-mono text-6xl sm:text-7xl font-bold tracking-tight ${textColor} transition-colors`}>
                  {formatTime(remaining)}
                </div>
                <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 font-medium uppercase tracking-wider">
                  {status === 'paused' ? 'Paused' : `of ${formatDuration(task.durationSeconds)}`}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {(status === 'running' || status === 'paused') && (
        <div className="flex gap-2 mb-3 justify-center">
          <button onClick={() => onExtend(task.id, 5 * 60)}
            className="px-3 py-1.5 text-xs font-medium rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors flex items-center gap-1">
            <Plus className="w-3 h-3" /> 5 more
          </button>
          <button onClick={() => onExtend(task.id, 10 * 60)}
            className="px-3 py-1.5 text-xs font-medium rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors flex items-center gap-1">
            <Plus className="w-3 h-3" /> 10 more
          </button>
        </div>
      )}

      <div className="flex gap-2">
        {status === 'running' ? (
          <button onClick={() => onPause(task.id)}
            className="flex-shrink-0 px-4 py-3.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors" title="Pause">
            <Pause className="w-5 h-5" />
          </button>
        ) : status === 'paused' ? (
          <button onClick={() => onResume(task.id)}
            className="flex-shrink-0 px-4 py-3.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 transition-opacity" title="Resume">
            <Play className="w-5 h-5" fill="currentColor" />
          </button>
        ) : null}

        <HoldButton
          onConfirm={handleComplete}
          disabled={status !== 'running' && status !== 'paused'}
          className={`flex-1 py-3.5 rounded-xl font-semibold text-white text-base ${
            status === 'running' || status === 'paused'
              ? 'bg-slate-900 dark:bg-slate-100 dark:text-slate-900 hover:opacity-90'
              : 'bg-slate-300 dark:bg-slate-700 cursor-not-allowed text-slate-500'
          }`}>
          <Check className="w-5 h-5" strokeWidth={3} />
          Done
        </HoldButton>
      </div>

      {(status === 'running' || status === 'paused') && (
        <div className="text-center mt-3">
          <button onClick={handleAbandon}
            className={`text-xs transition-colors px-3 py-1.5 rounded-md ${
              confirmAbandon
                ? 'text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 font-semibold'
                : 'text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300'
            }`}>
            {confirmAbandon ? 'Tap again to confirm — this will count as a loss' : 'Give up'}
          </button>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Task Creator — collapsible when something's running
// ============================================================================
interface TaskCreatorProps {
  categories: Category[];
  lastDuration: number;
  hasActive: boolean;
  onStartNow: (p: any) => void;
  onAddPending: (p: any) => void;
  onSchedule: (p: any) => void;
  initial?: { name: string; why?: string; durationSeconds: number; categoryId: string | null; priority: Priority };
  onCleared?: () => void;
  nameInputRef?: React.RefObject<HTMLInputElement>;
}

const TaskCreator: React.FC<TaskCreatorProps> = ({ categories, lastDuration, hasActive, onStartNow, onAddPending, onSchedule, initial, onCleared, nameInputRef }) => {
  // Collapsed by default only when something is running
  const [expanded, setExpanded] = useState(!hasActive || !!initial);
  useEffect(() => { if (initial) setExpanded(true); }, [initial]);

  const [name, setName] = useState(initial?.name ?? '');
  const [why, setWhy] = useState(initial?.why ?? '');
  const [minutes, setMinutes] = useState(Math.floor((initial?.durationSeconds ?? lastDuration) / 60));
  const [seconds, setSeconds] = useState((initial?.durationSeconds ?? lastDuration) % 60);
  const [categoryId, setCategoryId] = useState<string | null>(initial?.categoryId ?? null);
  const [urgent, setUrgent] = useState<boolean>(initial?.priority === 'urgent');
  const [mode, setMode] = useState<'now' | 'schedule'>('now');

  const [dueDay, setDueDay] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [dueTime, setDueTime] = useState<string>(() => {
    const d = new Date();
    d.setHours(d.getHours() + 1, 0, 0, 0);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  });
  const [recurrence, setRecurrence] = useState<Recurrence>('none');

  useEffect(() => {
    if (initial) {
      setName(initial.name);
      setWhy(initial.why ?? '');
      setMinutes(Math.floor(initial.durationSeconds / 60));
      setSeconds(initial.durationSeconds % 60);
      setCategoryId(initial.categoryId);
      setUrgent(initial.priority === 'urgent');
    }
  }, [initial]);

  const presets = [
    { label: '5', value: 5 * 60 },
    { label: '15', value: 15 * 60 },
    { label: '30', value: 30 * 60 },
    { label: '45', value: 45 * 60 },
    { label: '60', value: 60 * 60 },
  ];

  const totalSeconds = minutes * 60 + seconds;
  const priority: Priority = urgent ? 'urgent' : 'normal';
  const canSubmitNow = name.trim().length > 0 && totalSeconds > 0;

  const dueDate = useMemo(() => {
    try {
      const [y, m, d] = dueDay.split('-').map(Number);
      const [hh, mm] = dueTime.split(':').map(Number);
      return new Date(y, m - 1, d, hh, mm, 0, 0);
    } catch { return new Date(); }
  }, [dueDay, dueTime]);
  const canSubmitSchedule = name.trim().length > 0;

  const clearForm = () => {
    setName(''); setWhy(''); setUrgent(false);
    onCleared?.();
    if (hasActive) setExpanded(false); // fold away after creating if something else is running
  };

  const handleStartNow = () => {
    if (!canSubmitNow) return;
    onStartNow({ name: name.trim(), why: why.trim() || undefined, durationSeconds: totalSeconds, categoryId, priority });
    clearForm();
  };
  const handleAddToList = () => {
    if (!canSubmitNow) return;
    onAddPending({ name: name.trim(), why: why.trim() || undefined, durationSeconds: totalSeconds, categoryId, priority });
    clearForm();
  };
  const handleSchedule = () => {
    if (!canSubmitSchedule) return;
    onSchedule({ name: name.trim(), why: why.trim() || undefined, categoryId, priority, dueAt: dueDate.getTime(), recurrence });
    clearForm();
  };

  const setToToday = () => setDueDay(new Date().toISOString().slice(0, 10));
  const setToTomorrow = () => { const d = new Date(); d.setDate(d.getDate() + 1); setDueDay(d.toISOString().slice(0, 10)); };
  const setToNextWeek = () => { const d = new Date(); d.setDate(d.getDate() + 7); setDueDay(d.toISOString().slice(0, 10)); };
  const isToday = dueDay === new Date().toISOString().slice(0, 10);
  const tomorrow = (() => { const d = new Date(); d.setDate(d.getDate() + 1); return d.toISOString().slice(0, 10); })();
  const isTomorrow = dueDay === tomorrow;

  if (!expanded) {
    return (
      <button onClick={() => {
        setExpanded(true);
        // Focus on next tick so the input has mounted
        setTimeout(() => nameInputRef?.current?.focus(), 0);
      }}
        className="w-full bg-white dark:bg-slate-900 rounded-2xl px-4 py-3 ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm flex items-center gap-2 text-slate-500 dark:text-slate-400 hover:ring-slate-300 dark:hover:ring-slate-700 transition-all text-sm">
        <Plus className="w-4 h-4" />
        New task
      </button>
    );
  }

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl p-5 sm:p-6 ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">New task</h2>
        <div className="flex items-center gap-2">
          <div className="flex gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-xs">
            <button onClick={() => setMode('now')}
              className={`px-2.5 py-1 rounded-md font-medium transition-all ${
                mode === 'now' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
              }`}>Timer</button>
            <button onClick={() => setMode('schedule')}
              className={`px-2.5 py-1 rounded-md font-medium transition-all ${
                mode === 'schedule' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm' : 'text-slate-600 dark:text-slate-400'
              }`}>Schedule</button>
          </div>
          {/* Always allow collapsing */}
          <button onClick={() => setExpanded(false)} className="p-1 rounded text-slate-400 hover:text-slate-600 dark:hover:text-slate-300" title="Minimize">
            <ChevronDown className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="space-y-4">
        <input ref={nameInputRef} type="text" value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && mode === 'now' && handleStartNow()}
          placeholder="What's the task?" maxLength={100}
          className="w-full px-4 py-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-100 focus:border-transparent transition-all text-base" />

        <input type="text" value={why} onChange={(e) => setWhy(e.target.value)}
          placeholder="Why does this matter right now? (optional)" maxLength={120}
          className="w-full px-4 py-2.5 rounded-xl bg-transparent border-b border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-slate-900 dark:focus:border-slate-100 transition-colors text-sm italic" />

        {/* Category row + Urgent on its own row to avoid mobile collapse */}
        <div>
          <div className="flex flex-wrap gap-1.5 mb-2">
            <span className="text-xs text-slate-500 dark:text-slate-400 mr-1 self-center">Category:</span>
            <button type="button" onClick={() => setCategoryId(null)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                categoryId === null ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}>—</button>
            {categories.map((c) => {
              const active = categoryId === c.id;
              return (
                <button type="button" key={c.id} onClick={() => setCategoryId(c.id)}
                  style={active ? { backgroundColor: c.color, color: 'white' } : {}}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all flex items-center gap-1 ${
                    active ? '' : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}>
                  {!active && <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: c.color }} />}
                  {c.name}
                </button>
              );
            })}
          </div>
          <button type="button" onClick={() => setUrgent(!urgent)}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
              urgent ? 'bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-400' : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}>
            <Flag className={`w-3 h-3 ${urgent ? 'fill-current' : ''}`} /> Urgent
          </button>
        </div>

        {mode === 'now' ? (
          <div>
            <div className="flex flex-wrap gap-1.5 mb-2 items-center">
              <span className="text-xs text-slate-500 dark:text-slate-400 mr-1">Minutes:</span>
              {presets.map((p) => {
                const active = totalSeconds === p.value;
                return (
                  <button type="button" key={p.label}
                    onClick={() => { setMinutes(Math.floor(p.value / 60)); setSeconds(0); }}
                    className={`px-3 py-1 rounded-md text-sm font-semibold tabular-nums transition-all ${
                      active ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}>{p.label}</button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <div className="flex-1 flex items-center bg-slate-50 dark:bg-slate-800 rounded-lg focus-within:ring-2 focus-within:ring-slate-900 dark:focus-within:ring-slate-100 transition-all">
                <input type="number" value={minutes}
                  onChange={(e) => setMinutes(Math.max(0, Math.min(999, parseInt(e.target.value) || 0)))}
                  min={0} max={999}
                  className="flex-1 min-w-0 pl-3 pr-1 py-2 bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none tabular-nums text-sm" />
                <span className="pr-3 pl-1 text-xs text-slate-500 dark:text-slate-400 font-medium pointer-events-none select-none">min</span>
              </div>
              <div className="flex-1 flex items-center bg-slate-50 dark:bg-slate-800 rounded-lg focus-within:ring-2 focus-within:ring-slate-900 dark:focus-within:ring-slate-100 transition-all">
                <input type="number" value={seconds}
                  onChange={(e) => setSeconds(Math.max(0, Math.min(59, parseInt(e.target.value) || 0)))}
                  min={0} max={59}
                  className="flex-1 min-w-0 pl-3 pr-1 py-2 bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none tabular-nums text-sm" />
                <span className="pr-3 pl-1 text-xs text-slate-500 dark:text-slate-400 font-medium pointer-events-none select-none">sec</span>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div>
              <div className="flex flex-wrap gap-1.5 mb-2">
                <span className="text-xs text-slate-500 dark:text-slate-400 mr-1 self-center">Due:</span>
                <button type="button" onClick={setToToday}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                    isToday ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}>Today</button>
                <button type="button" onClick={setToTomorrow}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                    isTomorrow ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}>Tomorrow</button>
                <button type="button" onClick={setToNextWeek}
                  className="px-2.5 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-all">+1 week</button>
              </div>
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <input type="date" value={dueDay} onChange={(e) => setDueDay(e.target.value)}
                  className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-transparent text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-100 text-sm" />
                <input type="time" value={dueTime} onChange={(e) => setDueTime(e.target.value)}
                  className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-transparent text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-100 text-sm tabular-nums" />
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {dueDate.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })} at{' '}
                {dueDate.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
              </div>
            </div>
            <div>
              <div className="flex flex-wrap gap-1.5 items-center">
                <span className="text-xs text-slate-500 dark:text-slate-400 mr-1 flex items-center gap-1"><Repeat className="w-3 h-3" /> Repeat:</span>
                {(['none', 'daily', 'weekdays', 'weekly'] as Recurrence[]).map((r) => {
                  const active = recurrence === r;
                  const labels: Record<Recurrence, string> = { none: 'Just once', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly' };
                  return (
                    <button type="button" key={r} onClick={() => setRecurrence(r)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
                        active ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}>{labels[r]}</button>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {mode === 'now' ? (
          <div className="grid grid-cols-[auto_1fr] gap-2">
            <button onClick={handleAddToList} disabled={!canSubmitNow}
              className={`px-4 py-3 rounded-xl text-sm font-semibold transition-all ${
                canSubmitNow ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 active:scale-[0.98]' : 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-600 cursor-not-allowed'
              }`}>
              Save for later
            </button>
            <button onClick={handleStartNow} disabled={!canSubmitNow}
              className={`py-3 rounded-xl font-semibold text-white text-base transition-all flex items-center justify-center gap-2 ${
                canSubmitNow ? 'bg-slate-900 dark:bg-slate-100 dark:text-slate-900 hover:opacity-90 active:scale-[0.98]' : 'bg-slate-300 dark:bg-slate-700 text-slate-500 cursor-not-allowed'
              }`}>
              <Play className="w-4 h-4" fill="currentColor" />
              Go
            </button>
          </div>
        ) : (
          <button onClick={handleSchedule} disabled={!canSubmitSchedule}
            className={`w-full py-3 rounded-xl font-semibold text-white transition-all flex items-center justify-center gap-2 ${
              canSubmitSchedule ? 'bg-slate-900 dark:bg-slate-100 dark:text-slate-900 hover:opacity-90 active:scale-[0.98]' : 'bg-slate-300 dark:bg-slate-700 text-slate-500 cursor-not-allowed'
            }`}>
            <Calendar className="w-4 h-4" />
            Put it on the calendar
          </button>
        )}
      </div>
    </div>
  );
};

// ============================================================================
// Pending List — pinned tasks, drag-to-reorder
// ============================================================================
const PendingList: React.FC<{
  pending: PendingTask[];
  categories: Category[];
  onStart: (t: PendingTask) => void;
  onRemove: (id: string) => void;
  onEdit: (t: PendingTask) => void;
  onTogglePin: (id: string) => void;
  onReorder: (orderedIds: string[]) => void;
}> = ({ pending, categories, onStart, onRemove, onEdit, onTogglePin, onReorder }) => {
  // Sort: pinned first, then by user-defined order, then by priority, then by createdAt
  const sorted = useMemo(() => {
    return [...pending].sort((a, b) => {
      if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
      const ao = a.order ?? Number.MAX_SAFE_INTEGER;
      const bo = b.order ?? Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      if (a.priority !== b.priority) return a.priority === 'urgent' ? -1 : 1;
      return a.createdAt - b.createdAt;
    });
  }, [pending]);

  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const handleDragStart = (e: React.DragEvent<HTMLDivElement>, id: string) => {
    setDragId(id);
    e.dataTransfer.effectAllowed = 'move';
    // Setting data is required in Firefox
    try { e.dataTransfer.setData('text/plain', id); } catch {}
  };
  const handleDragOver = (e: React.DragEvent<HTMLDivElement>, id: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (overId !== id) setOverId(id);
  };
  const handleDragEnd = () => {
    setDragId(null);
    setOverId(null);
  };
  const handleDrop = (e: React.DragEvent<HTMLDivElement>, targetId: string) => {
    e.preventDefault();
    if (!dragId || dragId === targetId) { handleDragEnd(); return; }

    const ids = sorted.map((t) => t.id);
    const fromIdx = ids.indexOf(dragId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) { handleDragEnd(); return; }

    const next = ids.slice();
    next.splice(fromIdx, 1);
    next.splice(toIdx, 0, dragId);
    onReorder(next);
    handleDragEnd();
  };

  if (pending.length === 0) return null;

  return (
    <div>
      <div className="flex items-center gap-2 mb-2 px-1">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Saved for later</h3>
        <span className="text-xs text-slate-400 dark:text-slate-500">· {pending.length}</span>
      </div>
      <div className="bg-white dark:bg-slate-900 rounded-2xl ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm divide-y divide-slate-100 dark:divide-slate-800">
        {sorted.map((t) => {
          const cat = categories.find((c) => c.id === t.categoryId);
          const isUrgent = t.priority === 'urgent';
          const isDragging = dragId === t.id;
          const isOver = overId === t.id && dragId !== t.id;

          return (
            <div
              key={t.id}
              draggable
              onDragStart={(e) => handleDragStart(e, t.id)}
              onDragOver={(e) => handleDragOver(e, t.id)}
              onDrop={(e) => handleDrop(e, t.id)}
              onDragEnd={handleDragEnd}
              className={`flex items-center gap-2 px-2 sm:px-3 py-3 transition-all group first:rounded-t-2xl last:rounded-b-2xl ${
                isDragging ? 'opacity-40' : ''
              } ${isOver ? 'bg-slate-100 dark:bg-slate-800/80 border-t-2 border-slate-900 dark:border-slate-100' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'}`}
            >
              <div className="flex-shrink-0 cursor-grab active:cursor-grabbing text-slate-300 dark:text-slate-600 hover:text-slate-500 dark:hover:text-slate-400 px-1 touch-none" title="Drag to reorder">
                <GripVertical className="w-3.5 h-3.5" />
              </div>
              {cat && <span className="w-1 h-8 rounded-full flex-shrink-0" style={{ backgroundColor: cat.color }} />}
              <div className="flex-1 min-w-0 cursor-pointer" onClick={() => onEdit(t)}>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {t.pinned && <Pin className="w-3 h-3 text-slate-900 dark:text-slate-100 fill-current flex-shrink-0" />}
                  <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">{t.name}</span>
                  {isUrgent && <Flag className="w-3 h-3 text-red-500 fill-red-500" />}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  {formatDuration(t.durationSeconds)}
                </div>
                {t.why && <div className="text-xs text-slate-500 dark:text-slate-400 italic mt-0.5 line-clamp-1">— {t.why}</div>}
              </div>
              <button onClick={() => onTogglePin(t.id)}
                className={`flex-shrink-0 p-1.5 rounded transition-colors ${
                  t.pinned ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 opacity-0 group-hover:opacity-100'
                }`} title={t.pinned ? 'Unpin' : 'Pin'}>
                <Pin className={`w-3.5 h-3.5 ${t.pinned ? 'fill-current' : ''}`} />
              </button>
              <button onClick={() => onEdit(t)}
                className="flex-shrink-0 p-1.5 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors opacity-0 group-hover:opacity-100" title="Edit">
                <Pencil className="w-3.5 h-3.5" />
              </button>
              <button onClick={() => onStart(t)}
                className="flex-shrink-0 px-3 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold hover:opacity-90 transition-opacity">
                Go
              </button>
              <button onClick={() => onRemove(t.id)}
                className="flex-shrink-0 p-1 rounded text-slate-400 hover:text-red-600 transition-colors opacity-0 group-hover:opacity-100">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ============================================================================
// Today's scheduled tasks — shown on Dashboard
// ============================================================================
interface TodayScheduledProps {
  scheduled: ScheduledTask[];
  history: Task[];
  categories: Category[];
  gracePeriodMin: number;
  onMark: (id: string, instanceAt: number) => void;
  onSnooze: (id: string, instanceAt: number) => void;
}

const TodayScheduled: React.FC<TodayScheduledProps> = ({ scheduled, history, categories, gracePeriodMin, onMark, onSnooze }) => {
  const now = Date.now();
  const today = startOfDay(new Date()).getTime();
  const tomorrow = today + 86400000;

  const items = useMemo(() => {
    const result: Array<{ s: ScheduledTask; instanceAt: number }> = [];
    for (const s of scheduled) {
      if (!s.active) continue;
      const due = new Date(s.dueAt);
      if (s.recurrence === 'none') {
        if (s.dueAt >= today && s.dueAt < tomorrow) result.push({ s, instanceAt: s.dueAt });
      } else {
        const todayD = new Date();
        const dueStart = startOfDay(due).getTime();
        if (todayD.getTime() >= dueStart) {
          const instance = new Date();
          instance.setHours(due.getHours(), due.getMinutes(), 0, 0);
          const dow = todayD.getDay();
          const dueDow = due.getDay();
          const valid =
            s.recurrence === 'daily' ? true :
            s.recurrence === 'weekdays' ? (dow >= 1 && dow <= 5) :
            s.recurrence === 'weekly' ? (dow === dueDow) : false;
          if (valid) result.push({ s, instanceAt: instance.getTime() });
        }
      }
    }
    // Don't filter out completed — they should still show as struck-through with a check
    return result.sort((a, b) => a.instanceAt - b.instanceAt);
  }, [scheduled, history, today, tomorrow, now]);

  if (items.length === 0) return null;

  const completedIds = new Set(
    history
      .filter((h) => h.outcome === 'success' && dateKey(h.completedAt) === dateKey(now))
      .map((h) => h.scheduledId)
      .filter((id): id is string => !!id)
  );

  return (
    <div>
      <div className="flex items-center gap-2 mb-2 px-1">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">On the calendar today</h3>
        <span className="text-xs text-slate-400 dark:text-slate-500">· {items.length}</span>
      </div>
      <div className="bg-white dark:bg-slate-900 rounded-2xl ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm divide-y divide-slate-100 dark:divide-slate-800">
        {items.map(({ s, instanceAt }) => {
          const cat = categories.find((c) => c.id === s.categoryId);
          const graceEnd = instanceAt + gracePeriodMin * 60 * 1000;
          const isCompleted = completedIds.has(s.id);
          const isInGrace = !isCompleted && now > instanceAt && now < graceEnd;
          const isMissed = !isCompleted && now >= graceEnd;
          const isUrgent = s.priority === 'urgent';
          return (
            <div key={`${s.id}-${instanceAt}`} className={`flex items-center gap-2.5 px-4 py-3 ${
              isCompleted ? 'bg-emerald-50/50 dark:bg-emerald-500/5' :
              isMissed ? 'bg-red-50/50 dark:bg-red-500/5' : ''
            }`}>
              <div className="font-mono text-xs font-semibold tabular-nums text-slate-500 dark:text-slate-400 w-12 flex-shrink-0">
                {new Date(instanceAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
              </div>
              {cat && <span className="w-1 h-6 rounded-full flex-shrink-0" style={{ backgroundColor: cat.color }} />}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className={`text-sm font-medium truncate ${isCompleted || isMissed ? 'line-through text-slate-500 dark:text-slate-500' : 'text-slate-900 dark:text-slate-100'}`}>
                    {s.name}
                  </span>
                  {s.recurrence !== 'none' && <Repeat className="w-3 h-3 text-slate-400 dark:text-slate-500" />}
                  {isUrgent && !isCompleted && <Flag className="w-3 h-3 text-red-500 fill-red-500" />}
                  {isCompleted && (
                    <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">Done</span>
                  )}
                  {isInGrace && !isMissed && (
                    <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 uppercase tracking-wider">Overdue</span>
                  )}
                  {isMissed && (
                    <span className="text-[10px] font-semibold text-red-600 dark:text-red-400 uppercase tracking-wider">Missed</span>
                  )}
                </div>
                {s.why && !isCompleted && <div className="text-[11px] text-slate-500 dark:text-slate-400 italic truncate">— {s.why}</div>}
              </div>
              {isCompleted ? (
                <Check className="w-4 h-4 text-emerald-500 flex-shrink-0" strokeWidth={3} />
              ) : isMissed ? (
                <button onClick={() => onSnooze(s.id, instanceAt)}
                  className="flex-shrink-0 px-2.5 py-1 rounded-md text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors">
                  Push →
                </button>
              ) : (
                <HoldButton onConfirm={() => onMark(s.id, instanceAt)}
                  className="flex-shrink-0 px-2.5 py-1 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold"
                  duration={500}>
                  <Check className="w-3 h-3" strokeWidth={3} /> Done
                </HoldButton>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ============================================================================
// Missed Banner
// ============================================================================
const MissedBanner: React.FC<{ count: number; onDismiss: () => void }> = ({ count, onDismiss }) => (
  <div className="bg-red-50 dark:bg-red-500/10 ring-1 ring-red-200 dark:ring-red-500/30 rounded-2xl px-4 py-3 flex items-center gap-3 animate-fade-in">
    <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 flex-shrink-0" />
    <div className="flex-1 text-sm text-red-900 dark:text-red-200">
      {count === 1 ? "You missed something." : `You missed ${count} things.`}
    </div>
    <button onClick={onDismiss} className="text-xs font-medium text-red-700 dark:text-red-300 hover:text-red-900 dark:hover:text-red-100 transition-colors">
      OK
    </button>
  </div>
);

// ============================================================================
// Daily Intention — one line that anchors the day
// ============================================================================
const DailyIntention: React.FC<{
  intention: AppState['dailyIntention'];
  onSet: (text: string) => void;
  onClear: () => void;
}> = ({ intention, onSet, onClear }) => {
  const today = dateKey(Date.now());
  const isToday = intention?.date === today;
  const [draft, setDraft] = useState(isToday ? intention!.text : '');
  const [editing, setEditing] = useState(!isToday);

  useEffect(() => {
    if (isToday) {
      setDraft(intention!.text);
      setEditing(false);
    } else {
      setDraft('');
      setEditing(true);
    }
  }, [intention, isToday]);

  const save = () => {
    if (draft.trim()) {
      onSet(draft.trim());
      setEditing(false);
    } else if (isToday) {
      // clearing
      onClear();
    }
  };

  if (!isToday || editing) {
    return (
      <div className="bg-white dark:bg-slate-900 rounded-2xl px-4 py-3 ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm">
        <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1">
          Today's intention
        </label>
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save();
            if (e.key === 'Escape' && isToday) setEditing(false);
          }}
          onBlur={save}
          placeholder="What's today about?"
          maxLength={120}
          autoFocus={!isToday}
          className="w-full bg-transparent text-base text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none italic"
        />
      </div>
    );
  }

  return (
    <div onClick={() => setEditing(true)}
      className="group bg-white dark:bg-slate-900 rounded-2xl px-4 py-3 ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm cursor-pointer hover:ring-slate-300 dark:hover:ring-slate-700 transition-all">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Today
          </div>
          <div className="text-base font-medium text-slate-900 dark:text-slate-100 italic mt-0.5 truncate">
            {intention!.text}
          </div>
        </div>
        <Pencil className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 group-hover:text-slate-500 dark:group-hover:text-slate-400 transition-colors flex-shrink-0" />
      </div>
    </div>
  );
};

// ============================================================================
// Undo Toast — appears after Done/Fail/Abandon. Hold-to-confirm wasn't enough?
// ============================================================================
interface UndoToastProps {
  visible: boolean;
  label: string;
  onUndo: () => void;
  onDismiss: () => void;
  durationMs?: number;
}

const UndoToast: React.FC<UndoToastProps> = ({ visible, label, onUndo, onDismiss, durationMs = 5000 }) => {
  const [progress, setProgress] = useState(0);
  const startRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!visible) {
      setProgress(0);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      return;
    }
    startRef.current = Date.now();
    const tick = () => {
      const p = Math.min(1, (Date.now() - startRef.current) / durationMs);
      setProgress(p);
      if (p >= 1) {
        onDismiss();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => { if (rafRef.current !== null) cancelAnimationFrame(rafRef.current); };
  }, [visible, durationMs, onDismiss]);

  if (!visible) return null;

  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 animate-toast-in z-50">
      <div className="relative bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 rounded-full shadow-xl flex items-center gap-3 text-sm font-medium pl-4 pr-1 py-1 overflow-hidden">
        {/* Progress strip on the bottom edge */}
        <div className="absolute bottom-0 left-0 h-0.5 bg-white/30 dark:bg-slate-900/30 transition-none"
          style={{ width: `${(1 - progress) * 100}%` }} />
        <span>{label}</span>
        <button onClick={onUndo}
          className="px-3 py-1.5 rounded-full bg-white/15 dark:bg-slate-900/15 hover:bg-white/25 dark:hover:bg-slate-900/25 text-white dark:text-slate-900 text-xs font-semibold uppercase tracking-wider transition-colors">
          Undo
        </button>
      </div>
    </div>
  );
};

// ============================================================================
// Last 7 days dots
// ============================================================================
const Last7Dots: React.FC<{ history: Task[] }> = ({ history }) => {
  const days = useMemo(() => {
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - (6 - i));
      const dk = dateKey(d.getTime());
      const dayTasks = history.filter((t) => dateKey(t.completedAt) === dk);
      const successes = dayTasks.filter((t) => t.outcome === 'success').length;
      const failures = dayTasks.filter((t) => t.outcome === 'failure' || t.outcome === 'abandoned').length;
      let state: 'success' | 'fail' | 'mixed' | 'none' = 'none';
      if (successes > 0 && failures === 0) state = 'success';
      else if (successes > 0 && failures > 0) state = 'mixed';
      else if (failures > 0) state = 'fail';
      return { date: d, state, successes, failures };
    });
  }, [history]);

  const isToday = (d: Date) => dateKey(d.getTime()) === dateKey(Date.now());

  return (
    <div className="flex items-center gap-1.5">
      {days.map((d, i) => {
        const today = isToday(d.date);
        return (
          <div key={i} className="flex flex-col items-center gap-1" title={`${d.date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} — ${d.successes} done, ${d.failures} missed`}>
            <div className={`w-2.5 h-2.5 rounded-full ${
              d.state === 'success' ? 'bg-emerald-500' :
              d.state === 'fail' ? 'bg-red-500' :
              d.state === 'mixed' ? 'bg-amber-400' :
              'bg-slate-200 dark:bg-slate-700'
            } ${today ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-slate-100 ring-offset-slate-50 dark:ring-offset-slate-950' : ''}`} />
            <div className={`text-[9px] font-medium ${today ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-600'}`}>
              {d.date.toLocaleDateString(undefined, { weekday: 'narrow' })}
            </div>
          </div>
        );
      })}
    </div>
  );
};

// ============================================================================
// Today Stats Strip — shows up top after first completion of the day
// ============================================================================
const TodayStatsStrip: React.FC<{
  todayDoneCount: number;
  todayMissedCount: number;
  totalDone: number;
  successRate: number;
  streakCount: number;
  history: Task[];
}> = ({ todayDoneCount, todayMissedCount, totalDone, successRate, streakCount, history }) => (
  <div className="bg-white dark:bg-slate-900 rounded-2xl px-4 py-3.5 ring-1 ring-slate-200/70 dark:ring-slate-800 shadow-sm">
    <div className="flex items-baseline justify-between gap-3 mb-2">
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-3xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">{todayDoneCount}</span>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          done today
          {todayMissedCount > 0 && <span className="text-red-500 dark:text-red-400"> · {todayMissedCount} missed</span>}
        </span>
      </div>
      <Last7Dots history={history} />
    </div>
    <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
      <span><span className="text-slate-900 dark:text-slate-100 font-semibold tabular-nums">{totalDone}</span> total</span>
      <span className="text-slate-300 dark:text-slate-700">·</span>
      <span><span className="text-slate-900 dark:text-slate-100 font-semibold tabular-nums">{successRate}%</span> rate</span>
      {streakCount > 0 && (
        <>
          <span className="text-slate-300 dark:text-slate-700">·</span>
          <span className="flex items-center gap-1"><Flame className="w-3 h-3 text-orange-500" /><span className="text-slate-900 dark:text-slate-100 font-semibold tabular-nums">{streakCount}</span> in a row</span>
        </>
      )}
    </div>
  </div>
);

// ============================================================================
// Dashboard
// ============================================================================
interface DashboardProps {
  state: AppState;
  reuseTask: any;
  onStartNow: (p: any) => void;
  onAddPending: (p: any) => void;
  onSchedule: (p: any) => void;
  onComplete: (id: string, note?: string) => void;
  onFail: (id: string, note?: string) => void;
  onAbandon: (id: string, note?: string) => void;
  onExtend: (id: string, s: number) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onStartPending: (t: PendingTask) => void;
  onRemovePending: (id: string) => void;
  onEditPending: (t: PendingTask) => void;
  onTogglePinPending: (id: string) => void;
  onReorderPending: (orderedIds: string[]) => void;
  onMarkScheduled: (id: string, instanceAt: number) => void;
  onSnoozeScheduled: (id: string, instanceAt: number) => void;
  onClearReuse: () => void;
  onDismissMissed: () => void;
  missedCount: number;
  taskInputRef: React.RefObject<HTMLInputElement>;
  onSetIntention: (text: string) => void;
  onClearIntention: () => void;
  onReorderActive: (orderedIds: string[]) => void;
}

const Dashboard: React.FC<DashboardProps> = (props) => {
  const { state, reuseTask, onStartNow, onAddPending, onSchedule, onComplete, onFail, onAbandon,
    onExtend, onPause, onResume, onStartPending, onRemovePending, onEditPending, onTogglePinPending, onReorderPending,
    onMarkScheduled, onSnoozeScheduled, onClearReuse, onDismissMissed, missedCount, taskInputRef,
    onSetIntention, onClearIntention, onReorderActive } = props;

  const successes = state.history.filter((t) => t.outcome === 'success').length;
  const failures = state.history.filter((t) => t.outcome === 'failure').length;
  const abandoned = state.history.filter((t) => t.outcome === 'abandoned').length;
  const total = successes + failures + abandoned;
  const rate = total > 0 ? Math.round((successes / total) * 100) : 0;

  const today = dateKey(Date.now());
  const todayTasks = state.history.filter((t) => dateKey(t.completedAt) === today);
  const todaySuccesses = todayTasks.filter((t) => t.outcome === 'success').length;
  const todayMissed = todayTasks.length - todaySuccesses;

  // Stats strip moves to the top once you've done at least one today
  const statsAtTop = todaySuccesses > 0;

  // Drag handling for active tasks
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const sortedActive = useMemo(() => {
    return [...state.activeTasks].sort((a, b) => {
      const ao = a.order ?? Number.MAX_SAFE_INTEGER;
      const bo = b.order ?? Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      return a.startedAt - b.startedAt;
    });
  }, [state.activeTasks]);

  const handleActiveDragStart = (e: React.DragEvent, id: string) => {
    setDragId(id);
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', id); } catch {}
  };
  const handleActiveDragOver = (e: React.DragEvent, id: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (overId !== id) setOverId(id);
  };
  const handleActiveDrop = (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    if (!dragId || dragId === targetId) { setDragId(null); setOverId(null); return; }
    const ids = sortedActive.map((t) => t.id);
    const fromIdx = ids.indexOf(dragId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) { setDragId(null); setOverId(null); return; }
    const next = ids.slice();
    next.splice(fromIdx, 1);
    next.splice(toIdx, 0, dragId);
    onReorderActive?.(next);
    setDragId(null); setOverId(null);
  };
  const handleActiveDragEnd = () => { setDragId(null); setOverId(null); };

  return (
    <div className="space-y-5">
      {/* Daily intention always at the very top */}
      <DailyIntention intention={state.dailyIntention} onSet={onSetIntention} onClear={onClearIntention} />

      {/* Stats strip at top once user has any wins today */}
      {statsAtTop && (
        <TodayStatsStrip
          todayDoneCount={todaySuccesses}
          todayMissedCount={todayMissed}
          totalDone={successes}
          successRate={rate}
          streakCount={state.streak.count}
          history={state.history}
        />
      )}

      {reuseTask && (
        <div className="bg-slate-100 dark:bg-slate-800 rounded-xl px-4 py-2.5 flex items-center justify-between animate-fade-in">
          <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Running it again: <span className="font-semibold text-slate-900 dark:text-slate-100">{reuseTask.name}</span></span>
          </div>
          <button onClick={onClearReuse} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <TaskCreator
        categories={state.categories}
        lastDuration={state.lastDuration}
        hasActive={state.activeTasks.length > 0}
        onStartNow={onStartNow}
        onAddPending={onAddPending}
        onSchedule={onSchedule}
        initial={reuseTask ?? undefined}
        onCleared={onClearReuse}
        nameInputRef={taskInputRef}
      />

      {missedCount > 0 && !state.missedAcknowledged && (
        <MissedBanner count={missedCount} onDismiss={onDismissMissed} />
      )}

      {/* Active tasks — draggable */}
      {sortedActive.length > 0 && (
        <div className="space-y-3">
          {sortedActive.map((t, i) => {
            const isDragging = dragId === t.id;
            const isOver = overId === t.id && dragId !== t.id;
            return (
              <div
                key={t.id}
                draggable={sortedActive.length > 1}
                onDragStart={(e) => handleActiveDragStart(e, t.id)}
                onDragOver={(e) => handleActiveDragOver(e, t.id)}
                onDrop={(e) => handleActiveDrop(e, t.id)}
                onDragEnd={handleActiveDragEnd}
                className={`transition-all ${isDragging ? 'opacity-40' : ''} ${isOver ? 'ring-2 ring-slate-900 dark:ring-slate-100 rounded-3xl' : ''}`}
              >
                <ActiveTaskCard
                  task={t}
                  categories={state.categories}
                  settings={state.settings}
                  onComplete={onComplete}
                  onFail={onFail}
                  onAbandon={onAbandon}
                  onExtend={onExtend}
                  onPause={onPause}
                  onResume={onResume}
                  focused={i === 0}
                  shouldSetTitle={i === 0}
                  showDragHandle={sortedActive.length > 1}
                />
              </div>
            );
          })}
        </div>
      )}

      <TodayScheduled
        scheduled={state.scheduled}
        history={state.history}
        categories={state.categories}
        gracePeriodMin={state.settings.gracePeriodMin}
        onMark={onMarkScheduled}
        onSnooze={onSnoozeScheduled}
      />

      <PendingList
        pending={state.pending}
        categories={state.categories}
        onStart={onStartPending}
        onRemove={onRemovePending}
        onEdit={onEditPending}
        onTogglePin={onTogglePinPending}
        onReorder={onReorderPending}
      />

      {/* Stats strip at bottom only when no completions today (to avoid duplicate) */}
      {!statsAtTop && (total > 0 || state.activeTasks.length > 0) && (
        <TodayStatsStrip
          todayDoneCount={todaySuccesses}
          todayMissedCount={todayMissed}
          totalDone={successes}
          successRate={rate}
          streakCount={state.streak.count}
          history={state.history}
        />
      )}

      {state.xp > 0 && (
        <div className="flex items-center gap-3 px-1 pt-2">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Zap className="w-3 h-3 text-slate-400 dark:text-slate-500" />
            <span>{levelTitle(levelFromXp(state.xp))}</span>
            <span className="text-slate-300 dark:text-slate-700">·</span>
            <span className="tabular-nums">{state.xp} XP</span>
          </div>
          <div className="flex-1 h-0.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
            <div className="h-full bg-slate-900 dark:bg-slate-100 rounded-full transition-all duration-700" style={{ width: `${xpProgress(state.xp).percent}%` }} />
          </div>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// Calendar — with current-time line and grace period display
// ============================================================================
interface CalendarProps {
  scheduled: ScheduledTask[];
  history: Task[];
  categories: Category[];
  gracePeriodMin: number;
  onMarkScheduled: (id: string, instanceAt: number) => void;
  onSnoozeScheduled: (id: string, instanceAt: number) => void;
  onRemoveScheduled: (id: string) => void;
  onEditScheduled: (s: ScheduledTask) => void;
}

const CalendarView: React.FC<CalendarProps> = ({
  scheduled, history, categories, gracePeriodMin, onMarkScheduled, onSnoozeScheduled, onRemoveScheduled, onEditScheduled,
}) => {
  const [weekOffset, setWeekOffset] = useState(0);
  const [tick, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => setTick((t) => t + 1), 60000); return () => clearInterval(id); }, []);

  const baseWeekStart = useMemo(() => {
    const w = startOfWeek(new Date());
    w.setDate(w.getDate() + weekOffset * 7);
    return w;
  }, [weekOffset]);

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => {
    const d = new Date(baseWeekStart);
    d.setDate(d.getDate() + i);
    return d;
  }), [baseWeekStart]);

  const tasksOnDay = (day: Date): Array<{ s: ScheduledTask; instanceAt: number }> => {
    const list: Array<{ s: ScheduledTask; instanceAt: number }> = [];
    for (const s of scheduled) {
      if (!s.active) continue;
      const due = new Date(s.dueAt);
      const dueStart = startOfDay(due);
      const dayStart = startOfDay(day);
      const sameDay = dueStart.getTime() === dayStart.getTime();
      const after = dayStart.getTime() > dueStart.getTime();

      if (s.recurrence === 'none') {
        if (sameDay) list.push({ s, instanceAt: s.dueAt });
      } else if (s.recurrence === 'daily') {
        if (sameDay || after) {
          const i = new Date(day); i.setHours(due.getHours(), due.getMinutes(), 0, 0);
          list.push({ s, instanceAt: i.getTime() });
        }
      } else if (s.recurrence === 'weekdays') {
        const dow = day.getDay();
        if ((sameDay || after) && dow >= 1 && dow <= 5) {
          const i = new Date(day); i.setHours(due.getHours(), due.getMinutes(), 0, 0);
          list.push({ s, instanceAt: i.getTime() });
        }
      } else if (s.recurrence === 'weekly') {
        if ((sameDay || after) && day.getDay() === due.getDay()) {
          const i = new Date(day); i.setHours(due.getHours(), due.getMinutes(), 0, 0);
          list.push({ s, instanceAt: i.getTime() });
        }
      }
    }
    return list.sort((a, b) => a.instanceAt - b.instanceAt);
  };

  const outcomeOn = (scheduledId: string, day: Date): Outcome | null => {
    const dk = dateKey(day.getTime());
    const match = history.find((t) => t.scheduledId === scheduledId && dateKey(t.completedAt) === dk);
    return match ? match.outcome : null;
  };

  const today = startOfDay(new Date()).getTime();
  const now = Date.now();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between px-1">
        <button onClick={() => setWeekOffset((w) => w - 1)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
          <ChevronLeft className="w-4 h-4" />
        </button>
        <div className="text-center">
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {baseWeekStart.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} —{' '}
            {new Date(baseWeekStart.getTime() + 6 * 86400000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
          </div>
          {weekOffset !== 0 && (
            <button onClick={() => setWeekOffset(0)} className="text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100">Jump to now</button>
          )}
        </div>
        <button onClick={() => setWeekOffset((w) => w + 1)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400">
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      <div className="space-y-1.5">
        {days.map((day) => {
          const items = tasksOnDay(day);
          const isToday = startOfDay(day).getTime() === today;
          const isEmpty = items.length === 0;

          if (isEmpty) {
            return (
              <div key={day.toISOString()}
                className={`flex items-center gap-3 px-4 py-2 rounded-xl ${isToday ? 'bg-slate-100 dark:bg-slate-800' : ''}`}>
                <div className={`w-8 text-xs font-semibold ${isToday ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-600'}`}>
                  {day.toLocaleDateString(undefined, { weekday: 'short' })}
                </div>
                <div className={`text-xs ${isToday ? 'text-slate-600 dark:text-slate-400' : 'text-slate-400 dark:text-slate-600'} italic`}>
                  {isToday ? 'Nothing on the calendar.' : 'Free day.'}
                </div>
              </div>
            );
          }

          // Current time line position for today
          const currentHour = new Date().getHours() + new Date().getMinutes() / 60;
          const firstItemHour = items[0] ? new Date(items[0].instanceAt).getHours() + new Date(items[0].instanceAt).getMinutes() / 60 : 0;
          const lastItemHour = items[items.length - 1] ? new Date(items[items.length - 1].instanceAt).getHours() + new Date(items[items.length - 1].instanceAt).getMinutes() / 60 : 24;
          const showLine = isToday && currentHour >= firstItemHour && currentHour <= lastItemHour + 1;

          // Find where to inject the line (before first item whose hour > currentHour)
          let lineInjectIdx = -1;
          if (showLine) {
            for (let i = 0; i < items.length; i++) {
              const h = new Date(items[i].instanceAt).getHours() + new Date(items[i].instanceAt).getMinutes() / 60;
              if (h >= currentHour) { lineInjectIdx = i; break; }
            }
            if (lineInjectIdx === -1) lineInjectIdx = items.length;
          }

          return (
            <div key={day.toISOString()}
              className={`bg-white dark:bg-slate-900 rounded-2xl p-3 ring-1 ${isToday ? 'ring-slate-900 dark:ring-slate-100' : 'ring-slate-200/70 dark:ring-slate-800'}`}>
              <div className="flex items-center gap-2 mb-2 px-1">
                <div className={`text-xs font-bold uppercase tracking-wider ${isToday ? 'text-slate-900 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}>
                  {isToday ? 'Today' : day.toLocaleDateString(undefined, { weekday: 'long' })}
                </div>
                <div className="text-xs text-slate-400 dark:text-slate-600">· {day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</div>
              </div>

              <div className="space-y-1 relative">
                {items.map(({ s, instanceAt }, idx) => {
                  const cat = categories.find((c) => c.id === s.categoryId);
                  const outcome = outcomeOn(s.id, day);
                  const graceEnd = instanceAt + gracePeriodMin * 60 * 1000;
                  const isMissed = instanceAt < now && !outcome && now >= graceEnd;
                  const isInGrace = instanceAt < now && !outcome && now < graceEnd;
                  const canMark = !outcome && !isMissed;
                  const isUrgent = s.priority === 'urgent';

                  return (
                    <React.Fragment key={`${s.id}-${instanceAt}`}>
                      {showLine && idx === lineInjectIdx && (
                        <div className="flex items-center gap-2 py-1" key={`line-${idx}`}>
                          <div className="w-12 text-[10px] font-mono tabular-nums text-red-500 font-semibold">
                            {new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                          </div>
                          <div className="flex-1 h-px bg-red-500" />
                        </div>
                      )}
                      <div className={`group flex items-center gap-2 px-3 py-2 rounded-lg ${
                        outcome === 'success' ? 'bg-emerald-50/50 dark:bg-emerald-500/5'
                          : outcome === 'failure' || outcome === 'abandoned' ? 'bg-red-50/50 dark:bg-red-500/5'
                          : isMissed ? 'bg-red-50/50 dark:bg-red-500/5'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors'
                      }`}>
                        <div className="font-mono text-xs font-semibold tabular-nums text-slate-500 dark:text-slate-400 w-12 flex-shrink-0">
                          {new Date(instanceAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                        </div>
                        {cat && <span className="w-1 h-5 rounded-full flex-shrink-0" style={{ backgroundColor: cat.color }} />}
                        <div className="flex-1 min-w-0 cursor-pointer" onClick={() => !outcome && onEditScheduled(s)}>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className={`text-sm font-medium truncate ${outcome || isMissed ? 'line-through text-slate-500 dark:text-slate-500' : 'text-slate-900 dark:text-slate-100'}`}>
                              {s.name}
                            </span>
                            {s.recurrence !== 'none' && <Repeat className="w-3 h-3 text-slate-400 dark:text-slate-500" />}
                            {isUrgent && <Flag className="w-3 h-3 text-red-500 fill-red-500" />}
                            {isInGrace && <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 uppercase tracking-wider">Overdue</span>}
                            {isMissed && <span className="text-[10px] font-semibold text-red-600 dark:text-red-400 uppercase tracking-wider">Missed</span>}
                          </div>
                          {s.why && <div className="text-[11px] text-slate-500 dark:text-slate-400 italic truncate">— {s.why}</div>}
                        </div>
                        {canMark ? (
                          <HoldButton onConfirm={() => onMarkScheduled(s.id, instanceAt)}
                            className="flex-shrink-0 px-2.5 py-1 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold"
                            duration={500}>
                            <Check className="w-3 h-3" strokeWidth={3} /> Done
                          </HoldButton>
                        ) : isMissed ? (
                          <button onClick={() => onSnoozeScheduled(s.id, instanceAt)}
                            className="flex-shrink-0 px-2 py-1 rounded-md text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors">
                            Push →
                          </button>
                        ) : outcome === 'success' ? (
                          <Check className="w-4 h-4 text-emerald-500 flex-shrink-0" strokeWidth={3} />
                        ) : (
                          <X className="w-4 h-4 text-red-500 flex-shrink-0" strokeWidth={3} />
                        )}
                        {!outcome && (
                          <button onClick={() => onEditScheduled(s)}
                            className="flex-shrink-0 p-1 rounded text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors opacity-0 group-hover:opacity-100" title="Edit">
                            <Pencil className="w-3 h-3" />
                          </button>
                        )}
                        {s.recurrence === 'none' && !outcome && (
                          <button onClick={() => onRemoveScheduled(s.id)}
                            className="flex-shrink-0 p-1 rounded text-slate-400 hover:text-red-600 transition-colors opacity-0 group-hover:opacity-100" title="Remove">
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </React.Fragment>
                  );
                })}
                {showLine && lineInjectIdx === items.length && (
                  <div className="flex items-center gap-2 py-1">
                    <div className="w-12 text-[10px] font-mono tabular-nums text-red-500 font-semibold">
                      {new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                    </div>
                    <div className="flex-1 h-px bg-red-500" />
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ============================================================================
// Analytics
// ============================================================================
const AnalyticsView: React.FC<{ state: AppState }> = ({ state }) => {
  const now = Date.now();
  const sevenDaysAgo = now - 7 * 86400000;
  const thirtyDaysAgo = now - 30 * 86400000;

  const weekData = useMemo(() => Array.from({ length: 7 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (6 - i));
    const dk = dateKey(d.getTime());
    const dayTasks = state.history.filter((t) => dateKey(t.completedAt) === dk);
    return {
      label: d.toLocaleDateString(undefined, { weekday: 'short' }),
      total: dayTasks.length,
      success: dayTasks.filter((t) => t.outcome === 'success').length,
      failure: dayTasks.filter((t) => t.outcome === 'failure' || t.outcome === 'abandoned').length,
    };
  }), [state.history]);

  const maxDay = Math.max(1, ...weekData.map((d) => d.total));

  const monthData = useMemo(() => Array.from({ length: 30 }, (_, i) => {
    const d = new Date(); d.setDate(d.getDate() - (29 - i));
    const dk = dateKey(d.getTime());
    const dayTasks = state.history.filter((t) => dateKey(t.completedAt) === dk);
    return {
      date: d.getDate(),
      day: d,
      total: dayTasks.length,
      success: dayTasks.filter((t) => t.outcome === 'success').length,
    };
  }), [state.history]);

  const maxMonth = Math.max(1, ...monthData.map((d) => d.total));

  const mostFailed = useMemo(() => {
    const failsByName: Record<string, number> = {};
    state.history
      .filter((t) => (t.outcome === 'failure' || t.outcome === 'abandoned') && t.completedAt >= thirtyDaysAgo)
      .forEach((t) => { failsByName[t.name] = (failsByName[t.name] || 0) + 1; });
    const entries = Object.entries(failsByName).filter(([, v]) => v >= 2);
    if (entries.length === 0) return null;
    entries.sort((a, b) => b[1] - a[1]);
    return { name: entries[0][0], count: entries[0][1] };
  }, [state.history, thirtyDaysAgo]);

  const categoryStats = useMemo(() => {
    const byCat: Record<string, { count: number; totalDur: number; durCount: number; name: string; color: string }> = {};
    const noCat = { count: 0, totalDur: 0, durCount: 0, name: 'Uncategorized', color: '#94a3b8' };
    state.history.filter((t) => t.outcome === 'success').forEach((t) => {
      if (t.categoryId) {
        const cat = state.categories.find((c) => c.id === t.categoryId);
        if (!cat) return;
        if (!byCat[t.categoryId]) byCat[t.categoryId] = { count: 0, totalDur: 0, durCount: 0, name: cat.name, color: cat.color };
        byCat[t.categoryId].count++;
        if (t.type === 'timed' && t.actualSeconds && t.actualSeconds > 0) {
          byCat[t.categoryId].totalDur += t.actualSeconds;
          byCat[t.categoryId].durCount++;
        }
      } else {
        noCat.count++;
        if (t.type === 'timed' && t.actualSeconds && t.actualSeconds > 0) {
          noCat.totalDur += t.actualSeconds;
          noCat.durCount++;
        }
      }
    });
    const arr = Object.values(byCat);
    if (noCat.count > 0) arr.push(noCat);
    return arr.sort((a, b) => b.count - a.count);
  }, [state.history, state.categories]);

  const weekCompare = useMemo(() => {
    const thisWeek = state.history.filter((t) => t.completedAt >= sevenDaysAgo);
    const prevWeek = state.history.filter((t) => t.completedAt >= sevenDaysAgo - 7 * 86400000 && t.completedAt < sevenDaysAgo);
    return {
      this: thisWeek.filter((t) => t.outcome === 'success').length,
      prev: prevWeek.filter((t) => t.outcome === 'success').length,
    };
  }, [state.history, sevenDaysAgo]);

  const delta = weekCompare.this - weekCompare.prev;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 ring-1 ring-slate-200/70 dark:ring-slate-800">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider">This week</div>
          <div className="font-mono text-2xl font-bold text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">{weekCompare.this}</div>
          <div className={`text-xs font-medium mt-1 ${delta > 0 ? 'text-emerald-600 dark:text-emerald-400' : delta < 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`}>
            {delta > 0 ? '↑' : delta < 0 ? '↓' : '—'} {Math.abs(delta)} vs last
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 ring-1 ring-slate-200/70 dark:ring-slate-800">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 uppercase tracking-wider">Last 30 days</div>
          <div className="font-mono text-2xl font-bold text-slate-900 dark:text-slate-100 mt-0.5 tabular-nums">
            {state.history.filter((t) => t.completedAt >= thirtyDaysAgo && t.outcome === 'success').length}
          </div>
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-1">done</div>
        </div>
      </div>

      {mostFailed && (
        <div className="bg-red-50 dark:bg-red-500/10 rounded-2xl p-4 ring-1 ring-red-200 dark:ring-red-500/30">
          <div className="text-[11px] font-semibold text-red-600 dark:text-red-400 uppercase tracking-wider">You keep missing this one</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-base font-semibold text-slate-900 dark:text-slate-100">{mostFailed.name}</span>
            <span className="text-sm text-red-600 dark:text-red-400 font-mono tabular-nums">{mostFailed.count}× this month</span>
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 ring-1 ring-slate-200/70 dark:ring-slate-800">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Last 7 days</h3>
          <BarChart3 className="w-4 h-4 text-slate-400 dark:text-slate-500" />
        </div>
        <div className="flex items-end justify-between gap-2 h-36">
          {weekData.map((d, i) => {
            const totalH = (d.total / maxDay) * 100;
            const sH = d.total > 0 ? (d.success / d.total) * totalH : 0;
            const fH = totalH - sH;
            return (
              <div key={i} className="flex-1 flex flex-col items-center gap-1 h-full">
                <div className="text-[10px] font-mono font-semibold text-slate-700 dark:text-slate-300 tabular-nums h-4">{d.total || ''}</div>
                <div className="w-full flex-1 flex flex-col justify-end">
                  <div className="w-full rounded-t-sm bg-red-500" style={{ height: `${fH}%` }} />
                  <div className={`w-full bg-slate-900 dark:bg-slate-100 ${fH === 0 ? 'rounded-t-sm' : ''}`} style={{ height: `${sH}%` }} />
                </div>
                <div className="text-[10px] text-slate-500 dark:text-slate-400 font-medium">{d.label}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 ring-1 ring-slate-200/70 dark:ring-slate-800">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">Last 30 days</h3>
        <div className="flex items-end justify-between gap-0.5 h-24">
          {monthData.map((d, i) => {
            const totalH = (d.total / maxMonth) * 100;
            const sH = d.total > 0 ? (d.success / d.total) * totalH : 0;
            const fH = totalH - sH;
            return (
              <div key={i} className="flex-1 flex flex-col justify-end h-full" title={`${d.day.toLocaleDateString()} — ${d.total} tasks`}>
                {d.total > 0 ? (
                  <>
                    <div className="w-full rounded-t-sm bg-red-500" style={{ height: `${fH}%` }} />
                    <div className={`w-full bg-slate-900 dark:bg-slate-100 ${fH === 0 ? 'rounded-t-sm' : ''}`} style={{ height: `${sH}%` }} />
                  </>
                ) : (
                  <div className="w-full h-0.5 bg-slate-200 dark:bg-slate-700 rounded-full" />
                )}
              </div>
            );
          })}
        </div>
        <div className="flex justify-between mt-2 text-[10px] text-slate-400 dark:text-slate-500 font-mono tabular-nums">
          <span>{monthData[0]?.day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
          <span>{monthData[monthData.length - 1]?.day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
        </div>
      </div>

      {categoryStats.length > 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 ring-1 ring-slate-200/70 dark:ring-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">By category</h3>
          <div className="space-y-2">
            {categoryStats.map((c) => {
              const avg = c.durCount > 0 ? c.totalDur / c.durCount : 0;
              return (
                <div key={c.name} className="flex items-center gap-3">
                  <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: c.color }} />
                  <div className="flex-1 text-sm text-slate-900 dark:text-slate-100">{c.name}</div>
                  <div className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">{c.count}</div>
                  {avg > 0 && <div className="font-mono text-xs text-slate-400 dark:text-slate-500 tabular-nums w-16 text-right">{formatDuration(Math.floor(avg))}</div>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 ring-1 ring-slate-200/70 dark:ring-slate-800">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Unlocked</h3>
          <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">{state.badges.length} / {BADGES.length}</span>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
          {BADGES.map((b) => {
            const has = state.badges.includes(b.id);
            return (
              <div key={b.id} title={`${b.name} — ${b.description}`}
                className={`flex flex-col items-center gap-1.5 p-2.5 rounded-xl transition-all ${has ? 'bg-slate-100 dark:bg-slate-800' : 'opacity-30'}`}>
                <div className={`w-9 h-9 rounded-full flex items-center justify-center ${has ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'bg-slate-200 dark:bg-slate-700 text-slate-400 dark:text-slate-500'}`}>{b.icon}</div>
                <div className="text-[10px] font-semibold text-center text-slate-700 dark:text-slate-300 leading-tight">{b.name}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// History Item — expandable, hold-to-delete
// ============================================================================
const HistoryItem: React.FC<{
  task: Task;
  category?: Category;
  onReuse: (t: Task) => void;
  onAddFailNote: (id: string, note: string) => void;
  onDelete: (id: string) => void;
}> = ({ task, category, onReuse, onAddFailNote, onDelete }) => {
  const [expanded, setExpanded] = useState(false);
  const [failNoteDraft, setFailNoteDraft] = useState('');
  const [editingFailNote, setEditingFailNote] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [holdProgress, setHoldProgress] = useState(0);
  const rafRef = useRef<number | null>(null);
  const holdStart = useRef(0);
  const isSuccess = task.outcome === 'success';
  const isAbandoned = task.outcome === 'abandoned';
  const isFailure = task.outcome === 'failure';
  const hasDetail = !!task.why || !!task.note || !!task.failNote || (isFailure || isAbandoned);

  // Hold (~900ms) on the row to delete. Visual fill grows from left.
  const HOLD_MS = 900;
  const startHold = (e: React.MouseEvent | React.TouchEvent) => {
    if (confirming) return;
    holdStart.current = Date.now();
    const tick = () => {
      const p = Math.min(1, (Date.now() - holdStart.current) / HOLD_MS);
      setHoldProgress(p);
      if (p >= 1) {
        rafRef.current = null;
        setHoldProgress(0);
        setConfirming(true);
        setTimeout(() => setConfirming(false), 4000);
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };
  const cancelHold = () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (holdProgress < 1) setHoldProgress(0);
  };
  useEffect(() => () => { if (rafRef.current !== null) cancelAnimationFrame(rafRef.current); }, []);

  const saveFailNote = () => {
    if (failNoteDraft.trim()) onAddFailNote(task.id, failNoteDraft.trim());
    setEditingFailNote(false);
    setFailNoteDraft('');
  };

  return (
    <div className={`relative bg-white dark:bg-slate-900 rounded-2xl ring-1 transition-all group overflow-hidden ${
      confirming ? 'ring-red-400 dark:ring-red-500/50' : 'ring-slate-200/70 dark:ring-slate-800 hover:ring-slate-300 dark:hover:ring-slate-700'
    }`}>
      {/* Long-press fill indicator */}
      {holdProgress > 0 && (
        <div className="absolute inset-y-0 left-0 bg-red-500/15 pointer-events-none transition-none"
          style={{ width: `${holdProgress * 100}%` }} />
      )}

      <div
        className="flex items-center gap-3 p-4 relative"
        onMouseDown={startHold}
        onMouseUp={cancelHold}
        onMouseLeave={cancelHold}
        onTouchStart={startHold}
        onTouchEnd={cancelHold}
        onTouchCancel={cancelHold}
      >
        <div className={`flex-shrink-0 w-9 h-9 rounded-full flex items-center justify-center ${
          isSuccess ? 'bg-emerald-500 text-white'
            : isAbandoned ? 'bg-slate-400 text-white dark:bg-slate-600'
            : 'bg-red-500 text-white'
        }`}>
          {isSuccess ? <Check className="w-5 h-5" strokeWidth={3} /> : <X className="w-5 h-5" strokeWidth={3} />}
        </div>
        <div className="flex-1 min-w-0 cursor-pointer" onClick={() => hasDetail && !confirming && setExpanded(!expanded)}>
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{task.name}</span>
            {category && <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: category.color }} />}
            {task.priority === 'urgent' && <Flag className="w-3 h-3 text-red-500 fill-red-500" />}
            {isAbandoned && <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400 italic">gave up</span>}
            {hasDetail && <Chevron className={`w-3 h-3 text-slate-400 dark:text-slate-500 transition-transform ${expanded ? 'rotate-90' : ''}`} />}
          </div>
          <div className="flex items-center gap-2 mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {task.type === 'timed' && task.actualSeconds && task.actualSeconds > 0 && isSuccess && (
              <>
                <span className="font-mono tabular-nums">done in {formatTime(task.actualSeconds)}</span>
                {task.actualSeconds < task.durationSeconds && (
                  <span className="text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                    · {formatTime(task.durationSeconds - task.actualSeconds)} to spare
                  </span>
                )}
                <span className="text-slate-300 dark:text-slate-700">·</span>
              </>
            )}
            {task.type === 'timed' && task.durationSeconds > 0 && !isSuccess && (
              <>
                <span className="font-mono tabular-nums">{formatDuration(task.durationSeconds)}</span>
                <span className="text-slate-300 dark:text-slate-700">·</span>
              </>
            )}
            <span>{formatRelative(task.completedAt)}</span>
            {task.xpDelta !== 0 && (
              <>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className={`font-mono font-semibold tabular-nums ${task.xpDelta > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                  {task.xpDelta > 0 ? '+' : ''}{task.xpDelta}
                </span>
              </>
            )}
          </div>
        </div>
        {!confirming && task.type === 'timed' && (
          <button onClick={(e) => { e.stopPropagation(); onReuse(task); }}
            className="flex-shrink-0 p-2 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors opacity-0 group-hover:opacity-100"
            title="Run it again">
            <RotateCcw className="w-4 h-4" />
          </button>
        )}
        {confirming && (
          <div className="flex-shrink-0 flex items-center gap-1.5">
            <button onClick={() => onDelete(task.id)}
              className="px-2.5 py-1 rounded-md bg-red-500 text-white text-xs font-semibold hover:bg-red-600 transition-colors">
              Delete
            </button>
            <button onClick={() => setConfirming(false)}
              className="px-2 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors">
              Keep
            </button>
          </div>
        )}
      </div>

      {expanded && !confirming && (
        <div className="px-4 pb-4 pt-1 space-y-2 border-t border-slate-100 dark:border-slate-800 text-sm animate-fade-in">
          {task.why && (
            <div className="text-slate-600 dark:text-slate-400 italic">— {task.why}</div>
          )}
          {task.note && (
            <div className="text-slate-700 dark:text-slate-300">
              <span className="text-xs uppercase tracking-wider text-slate-400 dark:text-slate-500 font-semibold block mb-0.5">Notes</span>
              {task.note}
            </div>
          )}
          {task.failNote && (
            <div className="text-slate-700 dark:text-slate-300">
              <span className="text-xs uppercase tracking-wider text-slate-400 dark:text-slate-500 font-semibold block mb-0.5">What went wrong</span>
              {task.failNote}
            </div>
          )}
          {(isFailure || isAbandoned) && !task.failNote && (
            <div>
              {editingFailNote ? (
                <div className="space-y-2">
                  <span className="text-xs uppercase tracking-wider text-slate-400 dark:text-slate-500 font-semibold block">What went wrong?</span>
                  <input type="text" value={failNoteDraft} onChange={(e) => setFailNoteDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveFailNote(); if (e.key === 'Escape') setEditingFailNote(false); }}
                    maxLength={200} autoFocus
                    className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-100" />
                  <div className="flex gap-2 justify-end">
                    <button onClick={() => setEditingFailNote(false)} className="text-xs text-slate-500 dark:text-slate-400">Skip</button>
                    <button onClick={saveFailNote} className="text-xs font-semibold text-slate-900 dark:text-slate-100">Save</button>
                  </div>
                </div>
              ) : (
                <button onClick={() => setEditingFailNote(true)}
                  className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 transition-colors italic">
                  + add a note about what went wrong
                </button>
              )}
            </div>
          )}
          <div className="text-[10px] text-slate-400 dark:text-slate-600 italic pt-1">
            Press and hold this row to delete.
          </div>
        </div>
      )}
    </div>
  );
};

// ============================================================================
// History
// ============================================================================
const HistoryView: React.FC<{
  history: Task[]; categories: Category[];
  onReuse: (t: Task) => void;
  onAddFailNote: (id: string, note: string) => void;
  onDelete: (id: string) => void;
}> = ({ history, categories, onReuse, onAddFailNote, onDelete }) => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'success' | 'failure'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string | 'all'>('all');

  const filtered = useMemo(() => {
    return history
      .filter((t) => {
        if (filter === 'all') return true;
        if (filter === 'success') return t.outcome === 'success';
        return t.outcome === 'failure' || t.outcome === 'abandoned';
      })
      .filter((t) => categoryFilter === 'all' || t.categoryId === categoryFilter)
      .filter((t) => t.name.toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => b.completedAt - a.completedAt);
  }, [history, search, filter, categoryFilter]);

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search..."
          className="w-full pl-11 pr-4 py-3 rounded-xl bg-white dark:bg-slate-900 ring-1 ring-slate-200/70 dark:ring-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-100" />
      </div>

      <div className="flex gap-1 text-xs flex-wrap">
        {(['all', 'success', 'failure'] as const).map((k) => (
          <button key={k} onClick={() => setFilter(k)}
            className={`px-3 py-1.5 rounded-md font-medium transition-all ${
              filter === k ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}>
            {k === 'all' ? 'All' : k === 'success' ? 'Won' : 'Lost'}
          </button>
        ))}
        <div className="w-px bg-slate-200 dark:bg-slate-700 mx-2" />
        <button onClick={() => setCategoryFilter('all')}
          className={`px-3 py-1.5 rounded-md font-medium transition-all ${
            categoryFilter === 'all' ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
          }`}>Any</button>
        {categories.map((c) => (
          <button key={c.id} onClick={() => setCategoryFilter(c.id)}
            style={categoryFilter === c.id ? { backgroundColor: c.color, color: 'white' } : {}}
            className={`px-3 py-1.5 rounded-md font-medium transition-all flex items-center gap-1.5 ${
              categoryFilter === c.id ? '' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}>
            {categoryFilter !== c.id && <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: c.color }} />}
            {c.name}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl py-14 text-center ring-1 ring-slate-200/70 dark:ring-slate-800">
          <div className="text-sm text-slate-500 dark:text-slate-400 italic">
            {history.length === 0 ? "Nothing here. What are you putting off?" : "Nothing matches that."}
          </div>
        </div>
      ) : (
        <>
          <div className="text-[11px] text-slate-400 dark:text-slate-600 italic px-1">
            Tip — press and hold any row to delete it.
          </div>
          <div className="space-y-2">
            {filtered.map((task) => (
              <HistoryItem key={task.id} task={task} category={categories.find((c) => c.id === task.categoryId)}
                onReuse={onReuse} onAddFailNote={onAddFailNote} onDelete={onDelete} />
            ))}
          </div>
        </>
      )}
    </div>
  );
};

// ============================================================================
// Weekly Review — surfaces last week's record, asks for next week's focus
// ============================================================================
interface WeeklyReviewProps {
  open: boolean;
  history: Task[];
  categories: Category[];
  onClose: () => void;
}

const WeeklyReview: React.FC<WeeklyReviewProps> = ({ open, history, categories, onClose }) => {
  const [focus, setFocus] = useState('');

  const data = useMemo(() => {
    const now = Date.now();
    const lastWeekStart = startOfWeek(new Date(now - 7 * 86400000)).getTime();
    const lastWeekEnd = lastWeekStart + 7 * 86400000;

    const tasks = history.filter((t) => t.completedAt >= lastWeekStart && t.completedAt < lastWeekEnd);
    const success = tasks.filter((t) => t.outcome === 'success').length;
    const failure = tasks.filter((t) => t.outcome === 'failure').length;
    const abandoned = tasks.filter((t) => t.outcome === 'abandoned').length;
    const total = tasks.length;
    const rate = total > 0 ? Math.round((success / total) * 100) : 0;

    // Best day
    const byDay: Record<string, number> = {};
    tasks.filter((t) => t.outcome === 'success').forEach((t) => {
      const dk = dateKey(t.completedAt);
      byDay[dk] = (byDay[dk] || 0) + 1;
    });
    const bestDayEntry = Object.entries(byDay).sort((a, b) => b[1] - a[1])[0];
    const bestDay = bestDayEntry ? {
      label: new Date(parseInt(bestDayEntry[0].split('-')[0]), parseInt(bestDayEntry[0].split('-')[1]), parseInt(bestDayEntry[0].split('-')[2]))
        .toLocaleDateString(undefined, { weekday: 'long' }),
      count: bestDayEntry[1],
    } : null;

    // Most-failed task
    const failsByName: Record<string, number> = {};
    tasks.filter((t) => t.outcome === 'failure' || t.outcome === 'abandoned')
      .forEach((t) => { failsByName[t.name] = (failsByName[t.name] || 0) + 1; });
    const failEntries = Object.entries(failsByName).filter(([, v]) => v >= 2);
    failEntries.sort((a, b) => b[1] - a[1]);
    const mostMissed = failEntries[0] ? { name: failEntries[0][0], count: failEntries[0][1] } : null;

    // Top category
    const byCat: Record<string, number> = {};
    tasks.filter((t) => t.outcome === 'success' && t.categoryId).forEach((t) => {
      byCat[t.categoryId!] = (byCat[t.categoryId!] || 0) + 1;
    });
    const topCatEntry = Object.entries(byCat).sort((a, b) => b[1] - a[1])[0];
    const topCat = topCatEntry ? {
      cat: categories.find((c) => c.id === topCatEntry[0]),
      count: topCatEntry[1],
    } : null;

    return { tasks, success, failure, abandoned, total, rate, bestDay, mostMissed, topCat, lastWeekStart, lastWeekEnd };
  }, [history, categories]);

  // Compare to previous week
  const compareData = useMemo(() => {
    const now = Date.now();
    const twoWeeksAgo = startOfWeek(new Date(now - 14 * 86400000)).getTime();
    const oneWeekAgo = twoWeeksAgo + 7 * 86400000;
    const prev = history.filter((t) => t.completedAt >= twoWeeksAgo && t.completedAt < oneWeekAgo && t.outcome === 'success').length;
    return { delta: data.success - prev, prev };
  }, [history, data.success]);

  if (!open) return null;

  const handleClose = () => {
    setFocus('');
    onClose();
  };

  // Tone of the headline based on results
  const headline =
    data.total === 0 ? "Quiet week." :
    data.rate >= 75 ? "Strong week." :
    data.rate >= 50 ? "Solid week." :
    "Tough week.";

  const subhead =
    data.total === 0 ? "Nothing logged. Reset starts now." :
    compareData.delta > 0 ? `${compareData.delta} more wins than the week before.` :
    compareData.delta < 0 ? `${Math.abs(compareData.delta)} fewer wins than the week before.` :
    "Same pace as the week before.";

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4 animate-fade-in" onClick={handleClose}>
      <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 w-full max-w-md shadow-2xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-slate-900 dark:text-slate-100" />
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Weekly review</span>
          </div>
          <button onClick={handleClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 p-1 -m-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-2">{headline}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">{subhead}</p>

        {/* Big numbers */}
        <div className="grid grid-cols-3 gap-2 mt-6">
          <div>
            <div className="font-mono text-3xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">{data.success}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">done</div>
          </div>
          <div>
            <div className="font-mono text-3xl font-bold text-red-500 tabular-nums">{data.failure + data.abandoned}</div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">missed</div>
          </div>
          <div>
            <div className="font-mono text-3xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">{data.rate}<span className="text-lg">%</span></div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">rate</div>
          </div>
        </div>

        {/* Insights */}
        <div className="mt-6 space-y-3 text-sm">
          {data.bestDay && (
            <div className="flex items-start gap-2">
              <span className="text-slate-400 dark:text-slate-500 font-mono text-xs mt-0.5">·</span>
              <div className="text-slate-700 dark:text-slate-300">
                Best day was <span className="font-semibold text-slate-900 dark:text-slate-100">{data.bestDay.label}</span> with <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">{data.bestDay.count}</span> done.
              </div>
            </div>
          )}
          {data.topCat && data.topCat.cat && (
            <div className="flex items-start gap-2">
              <span className="text-slate-400 dark:text-slate-500 font-mono text-xs mt-0.5">·</span>
              <div className="text-slate-700 dark:text-slate-300">
                Most time on{' '}
                <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: data.topCat.cat.color }} />
                  {data.topCat.cat.name}
                </span>
                {' '}— <span className="font-mono tabular-nums">{data.topCat.count}</span> tasks.
              </div>
            </div>
          )}
          {data.mostMissed && (
            <div className="flex items-start gap-2">
              <span className="text-red-500 font-mono text-xs mt-0.5">·</span>
              <div className="text-slate-700 dark:text-slate-300">
                You kept missing <span className="font-semibold text-slate-900 dark:text-slate-100">{data.mostMissed.name}</span> — <span className="font-mono tabular-nums text-red-600 dark:text-red-400">{data.mostMissed.count}×</span>. What's blocking it?
              </div>
            </div>
          )}
          {!data.mostMissed && data.failure + data.abandoned === 0 && data.total > 0 && (
            <div className="flex items-start gap-2">
              <span className="text-emerald-500 font-mono text-xs mt-0.5">·</span>
              <div className="text-slate-700 dark:text-slate-300">
                Zero misses. Don't get cocky.
              </div>
            </div>
          )}
        </div>

        {/* Next-week focus */}
        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-slate-800">
          <label className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-2">
            What's next week about?
          </label>
          <input type="text" value={focus} onChange={(e) => setFocus(e.target.value)}
            placeholder="One thing." maxLength={120}
            className="w-full px-4 py-3 rounded-xl bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-slate-900 dark:focus:ring-slate-100 text-sm" />
          <div className="text-[11px] text-slate-400 dark:text-slate-500 italic mt-2">
            This is just for you — write it, look at it, mean it.
          </div>
        </div>

        <button onClick={handleClose}
          className="w-full mt-5 py-3 rounded-xl font-semibold bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 transition-opacity">
          Start the week
        </button>
      </div>
    </div>
  );
};

// ============================================================================
// Keyboard Shortcuts Help
// ============================================================================
const ShortcutsHelp: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  if (!open) return null;
  const shortcuts = [
    { keys: ['N'], label: 'Focus the new-task field' },
    { keys: ['Space'], label: 'Pause / resume the focused timer' },
    { keys: ['Esc'], label: 'Close any open dialog' },
    { keys: ['1', '–', '4'], label: 'Switch tabs (Today, Calendar, Stats, Log)' },
    { keys: ['?'], label: 'Show this help' },
  ];
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4 animate-fade-in" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-6 w-full max-w-sm shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4" />
            <h3 className="font-semibold text-slate-900 dark:text-slate-100">Keyboard shortcuts</h3>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="space-y-2 text-sm">
          {shortcuts.map((s, i) => (
            <div key={i} className="flex items-center justify-between gap-3">
              <span className="text-slate-700 dark:text-slate-300">{s.label}</span>
              <div className="flex items-center gap-1">
                {s.keys.map((k, j) => (
                  k === '–' ? <span key={j} className="text-slate-400">–</span> :
                  <kbd key={j} className="px-2 py-0.5 rounded font-mono text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 ring-1 ring-slate-200 dark:ring-slate-700 min-w-[24px] text-center">
                    {k}
                  </kbd>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// Settings
// ============================================================================
const SettingsMenu: React.FC<{
  settings: AppState['settings'];
  onUpdate: (s: Partial<AppState['settings']>) => void;
  onRequestNotifications: () => void;
}> = ({ settings, onUpdate, onRequestNotifications }) => (
  <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 ring-1 ring-slate-200/70 dark:ring-slate-800 space-y-4">
    <h3 className="font-semibold text-slate-900 dark:text-slate-100">Settings</h3>

    <div className="flex items-center justify-between">
      <div>
        <div className="text-sm font-medium text-slate-900 dark:text-slate-100">Sound</div>
        <div className="text-xs text-slate-500 dark:text-slate-400">Tone on win or loss</div>
      </div>
      <button onClick={() => onUpdate({ sound: !settings.sound })}
        className={`w-11 h-6 rounded-full transition-all relative ${settings.sound ? 'bg-slate-900 dark:bg-slate-100' : 'bg-slate-300 dark:bg-slate-600'}`}>
        <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white dark:bg-slate-900 transition-transform ${settings.sound ? 'translate-x-5' : 'translate-x-0.5'}`} />
      </button>
    </div>

    <div className="flex items-center justify-between">
      <div>
        <div className="text-sm font-medium text-slate-900 dark:text-slate-100">Browser notifications</div>
        <div className="text-xs text-slate-500 dark:text-slate-400">So you notice when time runs out</div>
      </div>
      <button onClick={() => {
        if (!settings.notifications) onRequestNotifications();
        else onUpdate({ notifications: false });
      }}
        className={`w-11 h-6 rounded-full transition-all relative ${settings.notifications ? 'bg-slate-900 dark:bg-slate-100' : 'bg-slate-300 dark:bg-slate-600'}`}>
        <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white dark:bg-slate-900 transition-transform ${settings.notifications ? 'translate-x-5' : 'translate-x-0.5'}`} />
      </button>
    </div>

    <div>
      <div className="flex items-center justify-between mb-1.5">
        <div>
          <div className="text-sm font-medium text-slate-900 dark:text-slate-100">Grace period</div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Minutes before a missed task is counted</div>
        </div>
        <div className="font-mono text-sm tabular-nums text-slate-900 dark:text-slate-100">
          {settings.gracePeriodMin} min
        </div>
      </div>
      <input type="range" min={0} max={30} step={5} value={settings.gracePeriodMin}
        onChange={(e) => onUpdate({ gracePeriodMin: parseInt(e.target.value) })}
        className="w-full accent-slate-900 dark:accent-slate-100" />
    </div>

    <div>
      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 mb-1.5">Weekly review</div>
      <div className="text-xs text-slate-500 dark:text-slate-400 mb-2">When you open the app on this day, you'll see last week's recap</div>
      <div className="flex gap-1 flex-wrap">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, i) => (
          <button key={i} onClick={() => onUpdate({ weeklyReviewDay: i })}
            className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all ${
              settings.weeklyReviewDay === i ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}>{day}</button>
        ))}
      </div>
    </div>
  </div>
);

// ============================================================================
// Main App
// ============================================================================
export default function App() {
  const [state, setState] = useState<AppState>(emptyState);
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState<'dashboard' | 'calendar' | 'analytics' | 'history'>('dashboard');
  const [reuseTask, setReuseTask] = useState<any>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [toast, setToast] = useState<{ text: string; icon: React.ReactNode } | null>(null);
  const [newlyMissedCount, setNewlyMissedCount] = useState(0);
  const [editing, setEditing] = useState<{ kind: 'pending' | 'scheduled'; task: PendingTask | ScheduledTask } | null>(null);
  const [showWeeklyReview, setShowWeeklyReview] = useState(false);
  const [weeklyReviewKey, setWeeklyReviewKey] = useState(0);
  const openWeeklyReview = useCallback(() => {
    setWeeklyReviewKey((k) => k + 1);
    setShowWeeklyReview(true);
  }, []);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const taskInputRef = useRef<HTMLInputElement>(null);

  // Snapshot stash for undo: when you complete/fail/abandon, we stash the last
  // state so you can undo within 5 seconds.
  const [undo, setUndo] = useState<{ snapshot: AppState; label: string; expiresAt: number } | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  useEffect(() => { loadState().then((s) => { setState(s); setLoaded(true); }); }, []);
  useEffect(() => { if (loaded) saveState(state); }, [state, loaded]);

  // Auto-fail sweep respects grace period
  const runAutoFailSweep = useCallback(() => {
    setState((prev) => {
      const now = Date.now();
      const graceMs = prev.settings.gracePeriodMin * 60 * 1000;
      const lookback = now - 30 * 86400000;
      const newlyFailed: Array<{ s: ScheduledTask; instanceAt: number }> = [];
      const marked = { ...prev.autoFailedInstances };

      const recorded = new Set<string>();
      for (const h of prev.history) {
        if (h.scheduledId) recorded.add(`${h.scheduledId}|${dateKey(h.completedAt)}`);
      }

      for (const s of prev.scheduled) {
        if (!s.active) continue;
        const instances: number[] = [];

        if (s.recurrence === 'none') {
          if (s.dueAt + graceMs <= now && s.dueAt >= Math.min(lookback, s.createdAt)) {
            instances.push(s.dueAt);
          }
        } else {
          const startTs = Math.max(s.createdAt, lookback);
          const cursor = new Date(startTs);
          cursor.setHours(0, 0, 0, 0);
          const endDay = new Date(now);
          endDay.setHours(23, 59, 59, 999);

          const dueH = new Date(s.dueAt).getHours();
          const dueM = new Date(s.dueAt).getMinutes();
          const dueDow = new Date(s.dueAt).getDay();

          while (cursor.getTime() <= endDay.getTime()) {
            const instance = new Date(cursor);
            instance.setHours(dueH, dueM, 0, 0);
            const iTs = instance.getTime();
            if (iTs + graceMs <= now && iTs >= s.createdAt) {
              const dow = cursor.getDay();
              const valid =
                s.recurrence === 'daily' ? true :
                s.recurrence === 'weekdays' ? (dow >= 1 && dow <= 5) :
                s.recurrence === 'weekly' ? (dow === dueDow) : false;
              if (valid) instances.push(iTs);
            }
            cursor.setDate(cursor.getDate() + 1);
          }
        }

        for (const iTs of instances) {
          const key = `${s.id}|${iTs}`;
          const dayKey = `${s.id}|${dateKey(iTs)}`;
          if (marked[key]) continue;
          if (recorded.has(dayKey)) continue;
          newlyFailed.push({ s, instanceAt: iTs });
          marked[key] = true;
        }
      }

      if (newlyFailed.length === 0) return prev;

      let xp = prev.xp;
      const newHistory: Task[] = [...prev.history];
      for (const { s, instanceAt } of newlyFailed) {
        const xpDelta = -3;
        xp = Math.max(0, xp + xpDelta);
        newHistory.unshift({
          id: uid(),
          name: s.name, why: s.why,
          categoryId: s.categoryId, priority: s.priority,
          durationSeconds: 0,
          outcome: 'failure',
          completedAt: instanceAt,
          xpDelta,
          scheduledId: s.id,
          type: 'scheduled',
        });
      }

      const newScheduled = prev.scheduled.filter((s) => {
        if (s.recurrence !== 'none') return true;
        const key = `${s.id}|${s.dueAt}`;
        return !marked[key];
      });

      const recentMisses = newlyFailed.filter(({ instanceAt }) => now - instanceAt < 86400000).length;
      if (recentMisses > 0) setNewlyMissedCount((c) => c + recentMisses);

      return {
        ...prev,
        history: newHistory, xp,
        scheduled: newScheduled,
        autoFailedInstances: marked,
        missedAcknowledged: recentMisses > 0 ? false : prev.missedAcknowledged,
      };
    });
  }, []);

  useEffect(() => {
    if (!loaded) return;
    runAutoFailSweep();
    const interval = setInterval(runAutoFailSweep, 60 * 1000);
    return () => clearInterval(interval);
  }, [loaded, runAutoFailSweep]);

  // ---- Weekly Review trigger ----
  // Fires once per week on the user's chosen day if they haven't already seen it this week.
  useEffect(() => {
    if (!loaded) return;
    const now = new Date();
    const currentWeek = weekIdentifier(now);
    const isReviewDay = now.getDay() === state.settings.weeklyReviewDay;
    if (isReviewDay && state.lastWeeklyReviewWeek !== currentWeek) {
      // Only trigger if the user actually has data from last week (avoids showing a review on day 1)
      const lastWeekStart = startOfWeek(new Date(now.getTime() - 7 * 86400000)).getTime();
      const lastWeekEnd = lastWeekStart + 7 * 86400000;
      const hasData = state.history.some((t) => t.completedAt >= lastWeekStart && t.completedAt < lastWeekEnd);
      if (hasData) openWeeklyReview();
      // Mark as seen even if no data, so we don't keep checking all day
      setState((prev) => ({ ...prev, lastWeeklyReviewWeek: currentWeek }));
    }
  }, [loaded, state.settings.weeklyReviewDay, state.lastWeeklyReviewWeek, state.history, openWeeklyReview]);

  // ---- Keyboard shortcuts ----
  useEffect(() => {
    if (!loaded) return;
    const handler = (e: KeyboardEvent) => {
      // Robust check: skip when ANY input/textarea/contenteditable is focused
      const active = document.activeElement as HTMLElement | null;
      const isTyping = !!active && (
        active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        (active as any).isContentEditable === true
      );

      // ESC always works — closes any modal
      if (e.key === 'Escape') {
        if (editing) { setEditing(null); e.preventDefault(); return; }
        if (showWeeklyReview) { setShowWeeklyReview(false); e.preventDefault(); return; }
        if (showShortcuts) { setShowShortcuts(false); e.preventDefault(); return; }
        if (showSettings) { setShowSettings(false); e.preventDefault(); return; }
        if (active && active.blur) active.blur();
        return;
      }

      if (isTyping) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      switch (e.key.toLowerCase()) {
        case 'n':
          e.preventDefault();
          setView('dashboard');
          setTimeout(() => taskInputRef.current?.focus(), 50);
          break;
        case ' ': {
          if (state.activeTasks.length === 0) return;
          e.preventDefault();
          const focused = state.activeTasks[0];
          setState((prev) => ({
            ...prev,
            activeTasks: prev.activeTasks.map((t) => {
              if (t.id !== focused.id) return t;
              if (t.pausedAt === null) return { ...t, pausedAt: Date.now() };
              return { ...t, pauseOffset: t.pauseOffset + (Date.now() - (t.pausedAt || Date.now())), pausedAt: null };
            }),
          }));
          break;
        }
        case '1': e.preventDefault(); setView('dashboard'); break;
        case '2': e.preventDefault(); setView('calendar'); break;
        case '3': e.preventDefault(); setView('analytics'); break;
        case '4': e.preventDefault(); setView('history'); break;
        case '?': e.preventDefault(); setShowShortcuts((v) => !v); break;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [loaded, editing, showWeeklyReview, showShortcuts, showSettings, state.activeTasks]);

  // Dark mode: we can't rely on Tailwind's `dark:` variant in this artifact
  // environment. Instead we apply CSS variables and a manual `[data-theme="dark"]`
  // override at the wrapper level. The wrapper class is set in the JSX below.
  useEffect(() => {
    if (!loaded) return;
    const root = document.documentElement;
    const body = document.body;
    if (state.settings.theme === 'dark') {
      root.classList.add('dark');
      body.classList.add('dark');
      body.style.colorScheme = 'dark';
      body.style.backgroundColor = '#020617'; // slate-950
    } else {
      root.classList.remove('dark');
      body.classList.remove('dark');
      body.style.colorScheme = 'light';
      body.style.backgroundColor = '#f8fafc'; // slate-50
    }
    return () => {
      root.classList.remove('dark');
      body.classList.remove('dark');
      body.style.colorScheme = '';
      body.style.backgroundColor = '';
    };
  }, [state.settings.theme, loaded]);

  const isDark = state.settings.theme === 'dark';

  const showToast = (text: string, icon: React.ReactNode) => {
    setToast({ text, icon });
    setTimeout(() => setToast(null), 2500);
  };

  const computeXpDelta = (outcome: Outcome, priority: Priority, isFirstOfDay: boolean, currentStreak: number): number => {
    if (outcome === 'failure') return -3;
    if (outcome === 'abandoned') return -1;
    let xp = 5;
    if (priority === 'urgent') xp += 3;
    if (isFirstOfDay) xp += 2;
    xp += Math.min(10, currentStreak);
    return xp;
  };

  const checkBadges = (next: AppState): { updated: AppState; earned: Badge[] } => {
    const earned: Badge[] = [];
    const newBadges = [...next.badges];
    for (const b of BADGES) {
      if (!newBadges.includes(b.id) && b.check(next)) {
        newBadges.push(b.id);
        earned.push(b);
      }
    }
    return { updated: { ...next, badges: newBadges }, earned };
  };

  const handleStartNow = useCallback((p: any, opts?: { pendingId?: string }) => {
    setState((prev) => ({
      ...prev,
      activeTasks: [
        {
          id: uid(),
          name: p.name, why: p.why,
          categoryId: p.categoryId, priority: p.priority,
          durationSeconds: p.durationSeconds, originalDuration: p.durationSeconds,
          startedAt: Date.now(), pauseOffset: 0, pausedAt: null,
          pendingId: opts?.pendingId,
        },
        ...prev.activeTasks,
      ],
      pending: opts?.pendingId ? prev.pending.filter((t) => t.id !== opts.pendingId) : prev.pending,
      lastDuration: p.durationSeconds,
    }));
    setReuseTask(null);
  }, []);

  const handleAddPending = useCallback((p: any) => {
    setState((prev) => {
      // Place new task at the end of order
      const maxOrder = prev.pending.reduce((m, t) => Math.max(m, t.order ?? 0), 0);
      return {
        ...prev,
        pending: [...prev.pending, { id: uid(), ...p, createdAt: Date.now(), order: maxOrder + 1 }],
        lastDuration: p.durationSeconds,
      };
    });
    showToast('Saved', <Plus className="w-4 h-4" />);
    setReuseTask(null);
  }, []);

  const handleTogglePinPending = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      pending: prev.pending.map((t) => t.id === id ? { ...t, pinned: !t.pinned } : t),
    }));
  }, []);

  const handleReorderPending = useCallback((orderedIds: string[]) => {
    setState((prev) => {
      const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]));
      return {
        ...prev,
        pending: prev.pending.map((t) => ({
          ...t,
          order: orderMap.has(t.id) ? orderMap.get(t.id)! : t.order,
        })),
      };
    });
  }, []);

  const handleDeleteHistory = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      history: prev.history.filter((t) => t.id !== id),
    }));
    showToast('Deleted', <Trash2 className="w-4 h-4" />);
  }, []);

  const handleSetIntention = useCallback((text: string) => {
    setState((prev) => ({ ...prev, dailyIntention: { text, date: dateKey(Date.now()) } }));
  }, []);

  const handleClearIntention = useCallback(() => {
    setState((prev) => ({ ...prev, dailyIntention: null }));
  }, []);

  const handleReorderActive = useCallback((orderedIds: string[]) => {
    setState((prev) => {
      const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]));
      return {
        ...prev,
        activeTasks: prev.activeTasks.map((t) => ({
          ...t,
          order: orderMap.has(t.id) ? orderMap.get(t.id)! : t.order,
        })),
      };
    });
  }, []);

  const handleStartPending = useCallback((t: PendingTask) => {
    handleStartNow({
      name: t.name, why: t.why, durationSeconds: t.durationSeconds,
      categoryId: t.categoryId, priority: t.priority,
    }, { pendingId: t.id });
  }, [handleStartNow]);

  const handleRemovePending = useCallback((id: string) => {
    setState((prev) => ({ ...prev, pending: prev.pending.filter((t) => t.id !== id) }));
  }, []);

  const handleSchedule = useCallback((p: any) => {
    setState((prev) => ({
      ...prev,
      scheduled: [...prev.scheduled, { id: uid(), ...p, createdAt: Date.now(), active: true }],
    }));
    showToast('On the calendar', <Calendar className="w-4 h-4" />);
    setView('calendar');
  }, []);

  const handleExtend = useCallback((id: string, seconds: number) => {
    setState((prev) => ({
      ...prev,
      activeTasks: prev.activeTasks.map((t) => t.id === id ? { ...t, durationSeconds: t.durationSeconds + seconds } : t),
    }));
    showToast(`+${seconds / 60} min`, <Plus className="w-4 h-4" />);
  }, []);

  const handlePauseActive = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      activeTasks: prev.activeTasks.map((t) => t.id === id && t.pausedAt === null ? { ...t, pausedAt: Date.now() } : t),
    }));
  }, []);

  const handleResumeActive = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      activeTasks: prev.activeTasks.map((t) => {
        if (t.id === id && t.pausedAt !== null) {
          return { ...t, pauseOffset: t.pauseOffset + (Date.now() - t.pausedAt), pausedAt: null };
        }
        return t;
      }),
    }));
  }, []);

  // Stash current state for potential undo, then schedule auto-clear after 5s
  const stashUndo = useCallback((label: string) => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setState((prev) => {
      setUndo({ snapshot: prev, label, expiresAt: Date.now() + 5000 });
      return prev;
    });
    undoTimerRef.current = window.setTimeout(() => {
      setUndo(null);
      undoTimerRef.current = null;
    }, 5000);
  }, []);

  const performUndo = useCallback(() => {
    if (!undo) return;
    setState(undo.snapshot);
    setUndo(null);
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    showToast('Undone', <RotateCcw className="w-4 h-4" />);
  }, [undo]);

  const finalizeActive = useCallback((activeId: string, outcome: Outcome, note?: string) => {
    // Snapshot before mutating
    let labelText = '';
    if (outcome === 'success') labelText = 'Marked done';
    else if (outcome === 'failure') labelText = 'Marked failed';
    else labelText = 'Gave up';
    stashUndo(labelText);

    setState((prev) => {
      const active = prev.activeTasks.find((t) => t.id === activeId);
      if (!active) return prev;

      const actualSeconds = Math.floor((Date.now() - active.startedAt - active.pauseOffset) / 1000);

      const today = dateKey(Date.now());
      const isFirstOfDay = outcome === 'success' && prev.firstTaskDate !== today;

      let newStreak = prev.streak;
      if (outcome === 'success') {
        const yesterday = dateKey(Date.now() - 86400000);
        if (prev.streak.lastSuccessDate === today) newStreak = prev.streak;
        else if (prev.streak.lastSuccessDate === yesterday) newStreak = { count: prev.streak.count + 1, lastSuccessDate: today };
        else newStreak = { count: 1, lastSuccessDate: today };
      }

      const xpDelta = computeXpDelta(outcome, active.priority, isFirstOfDay, Math.max(0, newStreak.count - 1));
      const newXp = Math.max(0, prev.xp + xpDelta);

      const task: Task = {
        id: uid(),
        name: active.name, why: active.why,
        note: outcome === 'success' ? note : undefined,
        failNote: (outcome === 'failure' || outcome === 'abandoned') ? note : undefined,
        categoryId: active.categoryId, priority: active.priority,
        durationSeconds: active.originalDuration,
        actualSeconds,
        outcome,
        completedAt: Date.now(),
        xpDelta,
        scheduledId: active.scheduledId,
        type: 'timed',
      };

      const oldLevel = levelFromXp(prev.xp);
      const newLevel = levelFromXp(newXp);

      const intermediate: AppState = {
        ...prev,
        activeTasks: prev.activeTasks.filter((t) => t.id !== activeId),
        history: [task, ...prev.history],
        streak: newStreak,
        xp: newXp,
        firstTaskDate: outcome === 'success' ? today : prev.firstTaskDate,
      };

      const { updated, earned } = checkBadges(intermediate);

      setTimeout(() => {
        if (newLevel > oldLevel) showToast(levelTitle(newLevel), <Star className="w-4 h-4" fill="currentColor" />);
        earned.forEach((b, i) => setTimeout(() => showToast(b.name, b.icon), 1200 + i * 1000));
      }, 100);

      return updated;
    });
  }, [stashUndo]);

  const handleComplete = useCallback((id: string, note?: string) => finalizeActive(id, 'success', note), [finalizeActive]);
  const handleFail = useCallback((id: string, note?: string) => finalizeActive(id, 'failure', note), [finalizeActive]);
  const handleAbandon = useCallback((id: string, note?: string) => finalizeActive(id, 'abandoned', note), [finalizeActive]);

  const handleMarkScheduled = useCallback((scheduledId: string, instanceAt: number) => {
    stashUndo('Marked done');
    setState((prev) => {
      const s = prev.scheduled.find((x) => x.id === scheduledId);
      if (!s) return prev;

      const today = dateKey(Date.now());
      const isFirstOfDay = prev.firstTaskDate !== today;

      let newStreak = prev.streak;
      const yesterday = dateKey(Date.now() - 86400000);
      if (prev.streak.lastSuccessDate === today) newStreak = prev.streak;
      else if (prev.streak.lastSuccessDate === yesterday) newStreak = { count: prev.streak.count + 1, lastSuccessDate: today };
      else newStreak = { count: 1, lastSuccessDate: today };

      const xpDelta = computeXpDelta('success', s.priority, isFirstOfDay, Math.max(0, newStreak.count - 1));
      const newXp = Math.max(0, prev.xp + xpDelta);

      const task: Task = {
        id: uid(),
        name: s.name, why: s.why,
        categoryId: s.categoryId, priority: s.priority,
        durationSeconds: 0,
        outcome: 'success',
        completedAt: instanceAt,
        xpDelta,
        scheduledId: s.id,
        type: 'scheduled',
      };

      const oldLevel = levelFromXp(prev.xp);
      const newLevel = levelFromXp(newXp);

      const newScheduled = s.recurrence === 'none' ? prev.scheduled.filter((x) => x.id !== s.id) : prev.scheduled;
      const newAutoFailed = { ...prev.autoFailedInstances, [`${s.id}|${instanceAt}`]: true as const };

      const intermediate: AppState = {
        ...prev,
        history: [task, ...prev.history],
        streak: newStreak, xp: newXp,
        scheduled: newScheduled,
        autoFailedInstances: newAutoFailed,
        firstTaskDate: today,
      };

      const { updated, earned } = checkBadges(intermediate);

      setTimeout(() => {
        if (newLevel > oldLevel) showToast(levelTitle(newLevel), <Star className="w-4 h-4" fill="currentColor" />);
        earned.forEach((b, i) => setTimeout(() => showToast(b.name, b.icon), 1200 + i * 1000));
      }, 100);

      return updated;
    });
  }, [stashUndo]);

  // Snooze — push a missed instance to tomorrow at same time. The miss stays on the record.
  const handleSnoozeScheduled = useCallback((scheduledId: string, instanceAt: number) => {
    setState((prev) => {
      const s = prev.scheduled.find((x) => x.id === scheduledId);
      if (!s) return prev;

      // Tomorrow at same time-of-day as original
      const orig = new Date(instanceAt);
      const tomorrow = new Date(orig);
      tomorrow.setDate(tomorrow.getDate() + 1);
      const newDueAt = tomorrow.getTime();

      if (s.recurrence === 'none') {
        // One-time: just move the dueAt, but only if the miss is still recorded
        return {
          ...prev,
          scheduled: prev.scheduled.map((x) => x.id === scheduledId ? { ...x, dueAt: newDueAt } : x),
        };
      } else {
        // Recurring: add a new one-time task to catch up on this specific day
        const clone: ScheduledTask = {
          id: uid(),
          name: s.name, why: s.why,
          categoryId: s.categoryId, priority: s.priority,
          dueAt: newDueAt,
          recurrence: 'none',
          createdAt: Date.now(),
          active: true,
        };
        return { ...prev, scheduled: [...prev.scheduled, clone] };
      }
    });
    showToast('Pushed to tomorrow', <Calendar className="w-4 h-4" />);
  }, []);

  const handleRemoveScheduled = useCallback((id: string) => {
    setState((prev) => ({ ...prev, scheduled: prev.scheduled.filter((s) => s.id !== id) }));
  }, []);

  const handleSavePending = useCallback((id: string, updates: Partial<PendingTask>) => {
    setState((prev) => ({
      ...prev,
      pending: prev.pending.map((t) => t.id === id ? { ...t, ...updates } : t),
    }));
  }, []);

  const handleSaveScheduled = useCallback((id: string, updates: Partial<ScheduledTask>) => {
    setState((prev) => ({
      ...prev,
      scheduled: prev.scheduled.map((s) => s.id === id ? { ...s, ...updates } : s),
    }));
  }, []);

  const handleAddFailNote = useCallback((taskId: string, note: string) => {
    setState((prev) => ({
      ...prev,
      history: prev.history.map((t) => t.id === taskId ? { ...t, failNote: note } : t),
    }));
  }, []);

  const handleReuse = useCallback((task: Task) => {
    setReuseTask({
      name: task.name, why: task.why,
      durationSeconds: task.durationSeconds > 0 ? task.durationSeconds : state.lastDuration,
      categoryId: task.categoryId, priority: task.priority,
    });
    setView('dashboard');
  }, [state.lastDuration]);

  const handleToggleTheme = () => {
    setState((prev) => ({
      ...prev,
      settings: { ...prev.settings, theme: prev.settings.theme === 'dark' ? 'light' : 'dark' },
    }));
  };

  const handleRequestNotifications = async () => {
    if (!('Notification' in window)) {
      showToast('Not supported in this browser', <BellOff className="w-4 h-4" />);
      return;
    }
    try {
      // Permission already granted
      if (Notification.permission === 'granted') {
        setState((prev) => ({ ...prev, settings: { ...prev.settings, notifications: true } }));
        showToast('Notifications on', <Bell className="w-4 h-4" />);
        return;
      }
      // Permission denied at OS/browser level
      if (Notification.permission === 'denied') {
        showToast("Blocked — enable in browser settings", <BellOff className="w-4 h-4" />);
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        setState((prev) => ({ ...prev, settings: { ...prev.settings, notifications: true } }));
        showToast('Notifications on', <Bell className="w-4 h-4" />);
      } else if (perm === 'denied') {
        showToast("Blocked — enable in browser settings", <BellOff className="w-4 h-4" />);
      } else {
        showToast('Permission dismissed', <BellOff className="w-4 h-4" />);
      }
    } catch (err) {
      // Iframe sandbox or other restriction
      showToast("Can't request here — try the deployed app", <BellOff className="w-4 h-4" />);
    }
  };

  const handleDismissMissed = () => {
    setNewlyMissedCount(0);
    setState((prev) => ({ ...prev, missedAcknowledged: true }));
  };

  const tabs = [
    { key: 'dashboard' as const, label: 'Today', icon: LayoutDashboard },
    { key: 'calendar' as const, label: 'Calendar', icon: Calendar },
    { key: 'analytics' as const, label: 'Stats', icon: BarChart3 },
    { key: 'history' as const, label: 'Log', icon: HistoryIcon },
  ];

  return (
    <div className={isDark ? 'dark' : ''}>
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 antialiased transition-colors" style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif' }}>
        <style>{`
          @keyframes pop { 0% { transform: scale(0.6); opacity: 0; } 60% { transform: scale(1.08); opacity: 1; } 100% { transform: scale(1); opacity: 1; } }
          @keyframes fade-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }
          @keyframes toast-in { from { opacity: 0; transform: translateY(20px) scale(0.95); } to { opacity: 1; transform: translateY(0) scale(1); } }
          .animate-pop { animation: pop 0.45s cubic-bezier(0.34, 1.56, 0.64, 1) both; }
          .animate-fade-in { animation: fade-in 0.25s ease-out both; }
          .animate-toast-in { animation: toast-in 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) both; }
          .font-mono { font-family: 'SF Mono', 'JetBrains Mono', Menlo, Consolas, Monaco, 'Courier New', monospace; font-feature-settings: 'tnum' 1; }
          .line-clamp-1 { display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }

          /* ========================================================================
             Dark-mode CSS overrides. We can't rely on Tailwind's dark: variant in
             the artifact iframe, so we replicate them here manually via descendant
             selectors anchored at the .dark wrapper.
             ======================================================================== */
          .dark { color-scheme: dark; }

          /* Backgrounds */
          .dark .bg-slate-50 { background-color: rgb(2 6 23) !important; }      /* page bg */
          .dark .bg-white { background-color: rgb(15 23 42) !important; }        /* slate-900 cards */
          .dark .bg-slate-100 { background-color: rgb(30 41 59) !important; }    /* slate-800 chips */
          .dark .bg-slate-200 { background-color: rgb(51 65 85) !important; }    /* slate-700 toggles */
          .dark .bg-slate-200\\/60 { background-color: rgba(30, 41, 59, 0.6) !important; }
          .dark .bg-slate-300 { background-color: rgb(71 85 105) !important; }
          .dark .bg-slate-900 { background-color: rgb(241 245 249) !important; } /* swap to light for inverted buttons */

          /* Text */
          .dark .text-slate-900 { color: rgb(241 245 249) !important; }
          .dark .text-slate-700 { color: rgb(203 213 225) !important; }
          .dark .text-slate-600 { color: rgb(148 163 184) !important; }
          .dark .text-slate-500 { color: rgb(148 163 184) !important; }
          .dark .text-slate-400 { color: rgb(100 116 139) !important; }
          .dark .text-slate-300 { color: rgb(71 85 105) !important; }
          .dark .text-white { color: rgb(15 23 42) !important; }                  /* inverted */

          /* Rings & borders */
          .dark .ring-slate-200 { --tw-ring-color: rgb(30 41 59) !important; }
          .dark .ring-slate-200\\/70 { --tw-ring-color: rgba(30, 41, 59, 0.7) !important; }
          .dark .ring-slate-100 { --tw-ring-color: rgb(30 41 59) !important; }
          .dark .border-slate-200 { border-color: rgb(30 41 59) !important; }
          .dark .border-slate-100 { border-color: rgb(30 41 59) !important; }
          .dark .divide-slate-100 > * + * { border-color: rgb(30 41 59) !important; }
          .dark .border-slate-200\\/70 { border-color: rgba(30, 41, 59, 0.7) !important; }

          /* Hover variants we use a lot */
          .dark .hover\\:bg-slate-100:hover { background-color: rgb(30 41 59) !important; }
          .dark .hover\\:bg-slate-200:hover { background-color: rgb(51 65 85) !important; }
          .dark .hover\\:bg-slate-50:hover { background-color: rgba(30, 41, 59, 0.5) !important; }
          .dark .hover\\:text-slate-900:hover { color: rgb(241 245 249) !important; }

          /* Strokes for SVG circles */
          .dark .stroke-slate-100 { stroke: rgb(30 41 59) !important; }
          .dark .stroke-slate-900 { stroke: rgb(241 245 249) !important; }

          /* Inputs */
          .dark input::placeholder, .dark textarea::placeholder { color: rgb(100 116 139); }
          .dark input[type="date"], .dark input[type="time"], .dark input[type="datetime-local"] { color-scheme: dark; }

          /* Active progress fill on hold buttons stays visible in dark */
          .dark .bg-slate-300 { background-color: rgb(71 85 105) !important; }
        `}</style>

        <div className="max-w-2xl mx-auto px-4 sm:px-6 pt-6 sm:pt-10 pb-24">
          <header className="flex items-center justify-between mb-6">
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">Mastery</h1>
            <div className="flex gap-1">
              <button onClick={() => setShowShortcuts(true)}
                className="hidden sm:inline-flex p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-slate-500 dark:text-slate-400" title="Keyboard shortcuts (?)">
                <Keyboard className="w-4 h-4" />
              </button>
              <button onClick={openWeeklyReview}
                className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-slate-500 dark:text-slate-400" title="Weekly review">
                <Sparkles className="w-4 h-4" />
              </button>
              <button onClick={() => setShowSettings((v) => !v)}
                className={`p-2 rounded-lg transition-colors ${showSettings ? 'bg-slate-200 dark:bg-slate-800' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`} title="Settings">
                {state.settings.sound ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
              </button>
              <button onClick={handleToggleTheme}
                className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" title="Toggle theme">
                {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </header>

          {showSettings && (
            <div className="mb-4 animate-fade-in">
              <SettingsMenu settings={state.settings}
                onUpdate={(s) => setState((prev) => ({ ...prev, settings: { ...prev.settings, ...s } }))}
                onRequestNotifications={handleRequestNotifications} />
            </div>
          )}

          <div className="flex gap-1 mb-6 border-b border-slate-200 dark:border-slate-800">
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = view === t.key;
              return (
                <button key={t.key} onClick={() => setView(t.key)}
                  className={`flex items-center gap-1.5 px-3 sm:px-4 py-2.5 text-sm font-medium transition-all whitespace-nowrap border-b-2 -mb-px ${
                    active ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-slate-100' : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}>
                  <Icon className="w-4 h-4" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {!loaded ? (
            <div className="flex items-center justify-center py-20">
              <div className="w-6 h-6 rounded-full border-2 border-slate-200 dark:border-slate-800 border-t-slate-900 dark:border-t-slate-100 animate-spin" />
            </div>
          ) : view === 'dashboard' ? (
            <Dashboard
              state={state} reuseTask={reuseTask}
              onStartNow={handleStartNow}
              onAddPending={handleAddPending}
              onSchedule={handleSchedule}
              onComplete={handleComplete}
              onFail={handleFail}
              onAbandon={handleAbandon}
              onExtend={handleExtend}
              onPause={handlePauseActive}
              onResume={handleResumeActive}
              onStartPending={handleStartPending}
              onRemovePending={handleRemovePending}
              onEditPending={(t) => setEditing({ kind: 'pending', task: t })}
              onTogglePinPending={handleTogglePinPending}
              onReorderPending={handleReorderPending}
              onMarkScheduled={handleMarkScheduled}
              onSnoozeScheduled={handleSnoozeScheduled}
              onClearReuse={() => setReuseTask(null)}
              onDismissMissed={handleDismissMissed}
              missedCount={newlyMissedCount}
              taskInputRef={taskInputRef}
              onSetIntention={handleSetIntention}
              onClearIntention={handleClearIntention}
              onReorderActive={handleReorderActive}
            />
          ) : view === 'calendar' ? (
            <CalendarView
              scheduled={state.scheduled} history={state.history} categories={state.categories}
              gracePeriodMin={state.settings.gracePeriodMin}
              onMarkScheduled={handleMarkScheduled}
              onSnoozeScheduled={handleSnoozeScheduled}
              onRemoveScheduled={handleRemoveScheduled}
              onEditScheduled={(s) => setEditing({ kind: 'scheduled', task: s })}
            />
          ) : view === 'analytics' ? (
            <AnalyticsView state={state} />
          ) : (
            <HistoryView
              history={state.history} categories={state.categories}
              onReuse={handleReuse}
              onAddFailNote={handleAddFailNote}
              onDelete={handleDeleteHistory}
            />
          )}
        </div>

        {/* Edit modal */}
        <EditModal
          open={!!editing}
          onClose={() => setEditing(null)}
          categories={state.categories}
          task={editing?.task ?? null}
          kind={editing?.kind ?? null}
          onSavePending={handleSavePending}
          onSaveScheduled={handleSaveScheduled}
        />

        {/* Weekly review — fresh data on each open via openCount key */}
        {showWeeklyReview && (
          <WeeklyReview
            key={`weekly-${weeklyReviewKey}`}
            open={showWeeklyReview}
            history={state.history}
            categories={state.categories}
            onClose={() => setShowWeeklyReview(false)}
          />
        )}

        {/* Shortcuts help */}
        <ShortcutsHelp open={showShortcuts} onClose={() => setShowShortcuts(false)} />

        {/* Undo toast — shown after Done/Fail/Abandon */}
        <UndoToast
          visible={!!undo}
          label={undo?.label ?? ''}
          onUndo={performUndo}
          onDismiss={() => setUndo(null)}
        />

        {toast && !undo && (
          <div className="fixed bottom-6 left-1/2 -translate-x-1/2 animate-toast-in z-50">
            <div className="bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-2 rounded-full shadow-xl flex items-center gap-2 text-sm font-medium">
              {toast.icon}
              {toast.text}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
