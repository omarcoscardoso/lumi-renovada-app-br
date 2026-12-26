import { TrainingLesson } from '../types/training';

export const AUTOPLAY_COUNTDOWN_SECONDS = 5;
export const AUTOPLAY_STORAGE_KEY = 'lumi_lms_autoplay_enabled';

/**
 * Reads the persisted Autoplay preference from localStorage.
 * Defaults to `true` when unavailable or unset.
 */
export function getStoredAutoplayPreference(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return true;
    }
    const stored = window.localStorage.getItem(AUTOPLAY_STORAGE_KEY);
    if (stored === null) return true;
    return stored === 'true';
  } catch {
    return true;
  }
}

/**
 * Persists the user's Autoplay preference in localStorage.
 */
export function setStoredAutoplayPreference(enabled: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(AUTOPLAY_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage quota or private mode errors
  }
}

/**
 * Returns the next lesson in sequence after `activeLessonId`, or `null` if none exists.
 */
export function getNextLesson(
  lessons: TrainingLesson[],
  activeLessonId: string
): TrainingLesson | null {
  if (!lessons || lessons.length === 0 || !activeLessonId) return null;
  const currentIndex = lessons.findIndex((lesson) => lesson.id === activeLessonId);
  if (currentIndex < 0 || currentIndex >= lessons.length - 1) {
    return null;
  }
  return lessons[currentIndex + 1];
}

/**
 * Verifies that the 100% completion signal belongs strictly to the currently active lesson,
 * preventing stale completion state from leaking into the next lesson during transitions.
 */
export function hasLessonReachedFullWatch(
  reachedFullWatchLessonId: string | null,
  activeLessonId?: string | null
): boolean {
  return Boolean(
    reachedFullWatchLessonId &&
    activeLessonId &&
    reachedFullWatchLessonId === activeLessonId
  );
}

/**
 * Determines whether a lesson should be automatically marked as completed
 * upon reaching 100% playback/display during the active session.
 */
export function shouldTriggerAutoComplete(params: {
  watchPercent: number;
  isCompleted: boolean;
  autoplayEnabled: boolean;
  alreadyTriggered: boolean;
}): boolean {
  return (
    params.autoplayEnabled &&
    params.watchPercent >= 100 &&
    !params.isCompleted &&
    !params.alreadyTriggered
  );
}

/**
 * Determines whether the 5-second countdown to the next lesson should start.
 */
export function shouldStartAutoplayCountdown(params: {
  autoplayEnabled: boolean;
  reachedFullWatch: boolean;
  nextLesson: TrainingLesson | null;
}): boolean {
  return Boolean(
    params.autoplayEnabled &&
    params.reachedFullWatch &&
    params.nextLesson
  );
}

/**
 * Determines whether the active dwell timer (used for Google Drive / non-YT embeds)
 * should advance on the current tick. Requires the user to initiate playback first
 * when a video player is embedded, and pauses when the browser tab is hidden.
 */
export function shouldCountDwellTime(params: {
  requiresPlayInteraction: boolean;
  hasStartedPlayback: boolean;
  isDocumentHidden: boolean;
}): boolean {
  if (params.isDocumentHidden) return false;
  if (params.requiresPlayInteraction && !params.hasStartedPlayback) return false;
  return true;
}

export interface NativeVideoWatchTickInput {
  currentTime: number;
  previousTime?: number;
  duration: number;
  watchedSeconds: number;
  playbackRate?: number;
  isPlaying: boolean;
  isDocumentHidden: boolean;
}

export interface NativeVideoWatchTickResult {
  shouldAdvance: boolean;
  nextWatchedSeconds: number;
  nextPreviousTime: number;
  effectivePct: number;
  shouldUnlock: boolean;
  reachedFullWatch: boolean;
}

/**
 * Advances real watch-time auditing for HTML5 <video> elements (direct videos and
 * proxied Google Drive streams). Strictly halts when paused, ended, or hidden,
 * computes exact elapsed playback from `currentTime - previousTime` (immune to
 * buffering/timer drift), and applies anti-scrubbing by ignoring jumps and taking
 * min(positionPct, watchedPct).
 */
export function advanceNativeVideoWatchTick(
  input: NativeVideoWatchTickInput
): NativeVideoWatchTickResult {
  const {
    currentTime,
    previousTime,
    duration,
    watchedSeconds,
    playbackRate = 1,
    isPlaying,
    isDocumentHidden,
  } = input;

  const safeCurrentTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0;

  if (
    !isPlaying ||
    isDocumentHidden ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isFinite(currentTime) ||
    currentTime < 0
  ) {
    return {
      shouldAdvance: false,
      nextWatchedSeconds: watchedSeconds,
      nextPreviousTime: safeCurrentTime,
      effectivePct: 0,
      shouldUnlock: false,
      reachedFullWatch: false,
    };
  }

  const rate = Math.min(2, Math.max(0.5, Number.isFinite(playbackRate) ? playbackRate : 1));

  let increment = rate;
  if (previousTime !== undefined && Number.isFinite(previousTime)) {
    const delta = currentTime - previousTime;
    const maxValidDelta = Math.max(2.5, rate * 2.5);
    increment = delta > 0 && delta <= maxValidDelta ? delta : 0;
  }

  const nextWatchedSeconds = Math.min(duration, watchedSeconds + increment);
  const positionPct = Math.min(100, Math.round((currentTime / duration) * 100));
  const watchedPct = Math.min(100, Math.round((nextWatchedSeconds / duration) * 100));
  const effectivePct = Math.min(positionPct, watchedPct);

  const shouldUnlock =
    effectivePct >= 80 ||
    (duration > 10 && currentTime >= duration - 5 && watchedPct >= 75);
  const reachedFullWatch = effectivePct >= 100;

  return {
    shouldAdvance: true,
    nextWatchedSeconds,
    nextPreviousTime: safeCurrentTime,
    effectivePct,
    shouldUnlock,
    reachedFullWatch,
  };
}

/**
 * Validates whether an HTML5 <video> `ended` event has enough real watched time
 * to unlock/complete the lesson (anti-scrubbing).
 */
export function shouldUnlockOnNativeVideoEnded(params: {
  duration: number;
  watchedSeconds: number;
}): boolean {
  const { duration, watchedSeconds } = params;
  if (!Number.isFinite(duration) || duration <= 0) return false;
  if (duration <= 10) return true;
  const watchedPct = Math.round((watchedSeconds / duration) * 100);
  return watchedPct >= 75;
}
