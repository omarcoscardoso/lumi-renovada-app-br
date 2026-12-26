import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Circle,
  Play,
  Clock,
  BookOpen,
  Award,
  ChevronRight,
  ChevronLeft,
  Sparkles,
  ExternalLink,
  Users,
  GraduationCap,
  Info,
  ListVideo,
  FileText,
  Share2,
  Lock,
  Unlock,
  ShieldCheck,
  AlertTriangle,
  Check,
  Link as LinkIcon,
  SkipForward,
  X,
} from 'lucide-react';
import { Training, TrainingLesson, UserCertificate, VerificationMethod } from '../../types/training';
import { BookSummary } from '../../data/bookTypes';
import { ReaderTheme } from '../Navbar';
import {
  getEmbedVideoUrl,
  getGoogleDriveStreamUrl,
  isDirectVideoUrl,
} from '../../utils/videoEmbed';
import {
  AUTOPLAY_COUNTDOWN_SECONDS,
  advanceNativeVideoWatchTick,
  getNextLesson,
  getStoredAutoplayPreference,
  hasLessonReachedFullWatch,
  setStoredAutoplayPreference,
  shouldCountDwellTime,
  shouldStartAutoplayCountdown,
  shouldTriggerAutoComplete,
  shouldUnlockOnNativeVideoEnded,
} from '../../utils/lessonAutoplay';
import { useAuth } from '../../context/AuthContext';
import { formatWorkload } from '../../utils/workloadFormat';
import { getTrainingShareUrl } from '../../utils/trainingShare';

function loadYouTubeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if ((window as any).YT && (window as any).YT.Player) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const existing = document.getElementById('youtube-iframe-api');
    if (existing) {
      if ((window as any).YT && (window as any).YT.Player) {
        resolve();
      } else {
        const prev = (window as any).onYouTubeIframeAPIReady;
        (window as any).onYouTubeIframeAPIReady = () => {
          if (prev) prev();
          resolve();
        };
      }
      return;
    }
    const tag = document.createElement('script');
    tag.id = 'youtube-iframe-api';
    tag.src = 'https://www.youtube.com/iframe_api';
    (window as any).onYouTubeIframeAPIReady = () => {
      resolve();
    };
    document.head.appendChild(tag);
  });
}

interface LmsTrainingPlayerProps {
  training: Training;
  onBack: () => void;
  onToggleLessonProgress: (
    lessonId: string,
    audit?: {
      secondsWatched?: number;
      durationSeconds?: number;
      watchPercent?: number;
      verifiedVia?: VerificationMethod | string;
    }
  ) => Promise<{ isCompleted: boolean; certificate?: UserCertificate | null }>;
  onOpenBook: (bookId: string) => void;
  onOpenCertificates: () => void;
  books?: BookSummary[];
  theme?: ReaderTheme;
}

export const LmsTrainingPlayer: React.FC<LmsTrainingPlayerProps> = ({
  training,
  onBack,
  onToggleLessonProgress,
  onOpenBook,
  onOpenCertificates,
  books = [],
  theme = 'dark',
}) => {
  const isLight = theme === 'light';
  const { isAdmin } = useAuth();
  const [currentTraining, setCurrentTraining] = useState<Training>(training);
  const [activeLessonId, setActiveLessonId] = useState<string>('');
  const [isUpdating, setIsUpdating] = useState(false);
  const [issuedCert, setIssuedCert] = useState<UserCertificate | null>(null);
  const [sidebarTab, setSidebarTab] = useState<'lessons' | 'about'>('lessons');
  const [shareCopied, setShareCopied] = useState(false);
  const shareResetTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Audit & Watch Tracking States
  const [watchPercent, setWatchPercent] = useState<number>(0);
  const [dwellSeconds, setDwellSeconds] = useState<number>(0);
  const [isUnlocked, setIsUnlocked] = useState<boolean>(false);
  const [isPausedByInactivity, setIsPausedByInactivity] = useState<boolean>(false);
  const [hasDrivePlaybackStarted, setHasDrivePlaybackStarted] = useState<boolean>(false);
  const [driveStreamFailedLessonId, setDriveStreamFailedLessonId] = useState<string | null>(null);
  const [hasNativeVideoStarted, setHasNativeVideoStarted] = useState<boolean>(false);
  const [isNativeVideoPaused, setIsNativeVideoPaused] = useState<boolean>(false);
  const [reachedFullWatchLessonId, setReachedFullWatchLessonId] = useState<string | null>(null);
  const [autoplayEnabled, setAutoplayEnabled] = useState<boolean>(() => getStoredAutoplayPreference());
  const [autoplayCountdown, setAutoplayCountdown] = useState<number | null>(null);
  const [shouldAutoplayVideo, setShouldAutoplayVideo] = useState<boolean>(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastVideoTimeRef = useRef<number>(0);
  const ytPlayerRef = useRef<any>(null);
  const ytApiConnectedRef = useRef<boolean>(false);
  const watchSecondsRef = useRef<number>(0);
  const intervalRef = useRef<any>(null);
  const autoCompleteRequestedLessonIdRef = useRef<string | null>(null);

  // Sincroniza estado se o objeto training mudar externamente
  useEffect(() => {
    setCurrentTraining(training);
  }, [training]);

  // Se o treinamento não tiver aulas preenchidas, busca detalhes completos via API
  useEffect(() => {
    let isMounted = true;
    if (!currentTraining.lessons || currentTraining.lessons.length === 0) {
      fetch(`/api/trainings/${encodeURIComponent(currentTraining.id)}`, {
        credentials: 'include',
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (isMounted && data?.training) {
            setCurrentTraining(data.training);
          }
        })
        .catch((err) => console.warn('Erro ao carregar lições do treinamento:', err));
    }
    return () => {
      isMounted = false;
    };
  }, [currentTraining.id]);

  const lessons = currentTraining.lessons || [];

  // Seleciona a primeira aula não concluída ou a primeira da lista
  useEffect(() => {
    if (lessons.length > 0) {
      if (!activeLessonId || !lessons.some((l) => l.id === activeLessonId)) {
        const firstIncomplete = lessons.find((l) => !l.isCompleted);
        setActiveLessonId(firstIncomplete?.id || lessons[0]?.id || '');
      }
    }
  }, [lessons, activeLessonId]);

  const activeLesson = lessons.find((l) => l.id === activeLessonId) || lessons[0];
  const activeLessonIndex = lessons.findIndex((l) => l.id === activeLesson?.id);
  const nextLesson = useMemo(
    () => (activeLesson ? getNextLesson(lessons, activeLesson.id) : null),
    [lessons, activeLesson?.id]
  );

  // Reseta estado de autoplay e conclusão automática ao trocar de aula
  useEffect(() => {
    setReachedFullWatchLessonId(null);
    setAutoplayCountdown(null);
    setHasDrivePlaybackStarted(false);
    setDriveStreamFailedLessonId(null);
    setHasNativeVideoStarted(false);
    setIsNativeVideoPaused(false);
    autoCompleteRequestedLessonIdRef.current = null;
  }, [activeLesson?.id]);

  const isDirect = activeLesson ? isDirectVideoUrl(activeLesson.videoUrl) : false;
  const driveStreamUrl =
    activeLesson && activeLesson.videoType === 'google_drive' && !isDirect
      ? getGoogleDriveStreamUrl(activeLesson.videoUrl)
      : null;
  const useDriveNativeStream = Boolean(
    activeLesson &&
      activeLesson.videoType === 'google_drive' &&
      driveStreamUrl &&
      driveStreamFailedLessonId !== activeLesson.id
  );
  const useNativeVideo = isDirect || useDriveNativeStream;

  const handleNativeVideoTimeUpdate = (video: HTMLVideoElement) => {
    if (!activeLesson || activeLesson.isCompleted) return;
    if (video.paused || video.ended) {
      lastVideoTimeRef.current = video.currentTime;
      return;
    }

    if (document.hidden) {
      setIsPausedByInactivity(true);
      lastVideoTimeRef.current = video.currentTime;
      return;
    }

    setIsPausedByInactivity(false);
    setHasNativeVideoStarted(true);
    setIsNativeVideoPaused(false);

    const tick = advanceNativeVideoWatchTick({
      currentTime: video.currentTime,
      previousTime: lastVideoTimeRef.current,
      duration: video.duration,
      watchedSeconds: watchSecondsRef.current,
      playbackRate: video.playbackRate,
      isPlaying: !video.paused && !video.ended,
      isDocumentHidden: document.hidden,
    });

    lastVideoTimeRef.current = tick.nextPreviousTime;
    if (!tick.shouldAdvance) return;

    watchSecondsRef.current = tick.nextWatchedSeconds;
    setWatchPercent((prev) => Math.max(prev, tick.effectivePct));

    if (tick.shouldUnlock) {
      setIsUnlocked(true);
    }

    if (tick.reachedFullWatch) {
      setWatchPercent(100);
      setIsUnlocked(true);
      setReachedFullWatchLessonId(activeLesson.id);
    }
  };

  // Target dwell time: e.g. 50% da duração da aula (clamped entre 20s e 300s)
  const targetDwellSeconds = useMemo(() => {
    const mins = activeLesson?.durationMinutes || 5;
    return Math.max(20, Math.min(Math.round(mins * 60 * 0.5), 300));
  }, [activeLesson?.durationMinutes]);

  // Auditoria e Rastreamento de Visualização / Presença Ativa
  useEffect(() => {
    if (!activeLesson) return;

    if (activeLesson.isCompleted) {
      setIsUnlocked(true);
      setWatchPercent(100);
      setDwellSeconds(targetDwellSeconds);
      return;
    }

    setIsUnlocked(false);
    setWatchPercent(0);
    setDwellSeconds(0);
    setIsPausedByInactivity(false);
    setHasDrivePlaybackStarted(false);
    setHasNativeVideoStarted(false);
    setIsNativeVideoPaused(false);
    watchSecondsRef.current = 0;
    lastVideoTimeRef.current = 0;
    ytApiConnectedRef.current = false;

    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }

    // Vídeos diretos (MP4/WebM) e streams do Google Drive via <video> nativo
    // são rastreados em tempo real pelos eventos onPlay / onPause / onEnded da tag <video>
    if (useNativeVideo) {
      const handleNativeVisibility = () => {
        const video = videoRef.current;
        if (video && !video.paused && !video.ended) {
          setIsPausedByInactivity(document.hidden);
        } else if (!document.hidden) {
          setIsPausedByInactivity(false);
        }
      };

      document.addEventListener('visibilitychange', handleNativeVisibility);
      return () => {
        document.removeEventListener('visibilitychange', handleNativeVisibility);
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
      };
    }

    // 1. YouTube Tracking via IFrame Player API
    if (activeLesson.videoType === 'youtube') {
      let isSubscribed = true;
      let fallbackTimer: ReturnType<typeof setInterval> | null = null;
      let fallbackSeconds = 0;
      const fallbackTargetSeconds = Math.max(
        20,
        Math.round((activeLesson.durationMinutes || 5) * 60 * 0.8)
      );

      const stopFallbackTimer = () => {
        if (fallbackTimer) {
          clearInterval(fallbackTimer);
          fallbackTimer = null;
        }
      };

      loadYouTubeApi().then(() => {
        if (!isSubscribed) return;
        const iframeId = `yt-player-${activeLesson.id}`;

        try {
          // Não chamamos destroy() em iframes gerenciados pelo React pois o YT API
          // substitui o nó <iframe> no DOM, causando NotFoundError no unmount do React.
          ytPlayerRef.current = null;

          ytPlayerRef.current = new (window as any).YT.Player(iframeId, {
            events: {
              onReady: () => {
                if (!isSubscribed) return;
                ytApiConnectedRef.current = true;
                stopFallbackTimer();
              },
              onStateChange: (event: any) => {
                if (!isSubscribed) return;
                ytApiConnectedRef.current = true;
                stopFallbackTimer();

                // 1 = PLAYING
                if (event.data === 1) {
                  setIsPausedByInactivity(false);
                  if (!intervalRef.current) {
                    intervalRef.current = setInterval(() => {
                      if (!isSubscribed || !ytPlayerRef.current || typeof ytPlayerRef.current.getCurrentTime !== 'function') return;
                      const total = Number(ytPlayerRef.current.getDuration?.() || 0);
                      // Aguarda metadados reais do vídeo antes de calcular percentual
                      if (!Number.isFinite(total) || total <= 0) return;

                      const current = Number(ytPlayerRef.current.getCurrentTime?.() || 0);
                      const rate = Math.min(2, Math.max(0.5, Number(ytPlayerRef.current.getPlaybackRate?.() || 1)));
                      watchSecondsRef.current += rate;

                      const positionPct = Math.min(100, Math.round((current / total) * 100));
                      const watchedPct = Math.min(100, Math.round((watchSecondsRef.current / total) * 100));
                      const effectivePct = Math.min(positionPct, watchedPct);

                      setWatchPercent((prev) => Math.max(prev, effectivePct));

                      // Desbloqueia somente ao atingir 80% de visualização real (anti-scrubbing)
                      if (
                        effectivePct >= 80 ||
                        (total > 10 && current >= total - 5 && watchedPct >= 75)
                      ) {
                        setIsUnlocked(true);
                      }

                      // Ao atingir 100% de visualização, aciona fluxo de conclusão/autoplay
                      if (effectivePct >= 100) {
                        setWatchPercent(100);
                        setIsUnlocked(true);
                        setReachedFullWatchLessonId(activeLesson.id);
                      }
                    }, 1000);
                  }
                } else {
                  if (intervalRef.current) {
                    clearInterval(intervalRef.current);
                    intervalRef.current = null;
                  }
                  if (event.data === 0) {
                    // 0 = ENDED: valida tempo real assistido antes de concluir
                    const total = Number(ytPlayerRef.current?.getDuration?.() || 0);
                    const watchedPct = total > 0 ? Math.round((watchSecondsRef.current / total) * 100) : 0;
                    if (total > 0 && (watchedPct >= 75 || total <= 10)) {
                      setWatchPercent(100);
                      setIsUnlocked(true);
                      setReachedFullWatchLessonId(activeLesson.id);
                    }
                  }
                }
              },
            },
          });
        } catch (err) {
          console.warn('[YT API] Instanciação do player:', err);
        }
      });

      // Fallback de segurança ativado SOMENTE se a YouTube IFrame API não conectar após 10s
      const fallbackDelay = setTimeout(() => {
        if (!isSubscribed || ytApiConnectedRef.current) return;
        fallbackTimer = setInterval(() => {
          if (ytApiConnectedRef.current) {
            stopFallbackTimer();
            return;
          }
          if (!document.hidden) {
            setIsPausedByInactivity(false);
            fallbackSeconds += 1;
            watchSecondsRef.current = fallbackSeconds;
            const pct = Math.min(100, Math.round((fallbackSeconds / fallbackTargetSeconds) * 100));
            setWatchPercent((prev) => Math.max(prev, pct));
            if (pct >= 80) {
              setIsUnlocked(true);
            }
            if (pct >= 100) {
              stopFallbackTimer();
              setReachedFullWatchLessonId(activeLesson.id);
            }
          } else {
            setIsPausedByInactivity(true);
          }
        }, 1000);
      }, 10000);

      return () => {
        isSubscribed = false;
        clearTimeout(fallbackDelay);
        stopFallbackTimer();
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
        // Libera apenas a referência sem mutar o DOM do <iframe> gerenciado pelo React
        ytPlayerRef.current = null;
      };
    }

    // 2. Google Drive / Outros (Presença Ativa com detecção de play no iframe e foco da página)
    const requiresPlayInteraction =
      activeLesson.videoType === 'google_drive' && Boolean(activeLesson.videoUrl?.trim());
    let hasStartedPlayback = !requiresPlayInteraction;
    let blurCheckTimeout: ReturnType<typeof setTimeout> | null = null;

    if (!requiresPlayInteraction) {
      setHasDrivePlaybackStarted(true);
    }

    const markDrivePlaybackStarted = () => {
      if (hasStartedPlayback || document.hidden) return;
      if (iframeRef.current && document.activeElement === iframeRef.current) {
        hasStartedPlayback = true;
        setHasDrivePlaybackStarted(true);
      }
    };

    const handleWindowBlur = () => {
      if (hasStartedPlayback || document.hidden) return;
      markDrivePlaybackStarted();
      // Alguns navegadores atualizam document.activeElement no próximo tick após o blur
      blurCheckTimeout = setTimeout(markDrivePlaybackStarted, 0);
    };

    const handleVisibility = () => {
      if (hasStartedPlayback) {
        setIsPausedByInactivity(document.hidden);
      }
    };

    if (requiresPlayInteraction) {
      window.addEventListener('blur', handleWindowBlur);
    }
    document.addEventListener('visibilitychange', handleVisibility);

    intervalRef.current = setInterval(() => {
      if (requiresPlayInteraction && !hasStartedPlayback) {
        return;
      }

      if (
        !shouldCountDwellTime({
          requiresPlayInteraction,
          hasStartedPlayback,
          isDocumentHidden: document.hidden,
        })
      ) {
        setIsPausedByInactivity(true);
        return;
      }
      setIsPausedByInactivity(false);

      setDwellSeconds((prev) => {
        const next = prev + 1;
        const pct = Math.min(100, Math.round((next / targetDwellSeconds) * 100));
        setWatchPercent(pct);
        if (next >= targetDwellSeconds) {
          setIsUnlocked(true);
          setReachedFullWatchLessonId(activeLesson.id);
          if (intervalRef.current) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
          }
        }
        return next;
      });
    }, 1000);

    return () => {
      if (requiresPlayInteraction) {
        window.removeEventListener('blur', handleWindowBlur);
      }
      if (blurCheckTimeout) {
        clearTimeout(blurCheckTimeout);
      }
      document.removeEventListener('visibilitychange', handleVisibility);
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [activeLesson?.id, activeLesson?.isCompleted, activeLesson?.videoType, activeLesson?.videoUrl, activeLesson?.durationMinutes, targetDwellSeconds, useNativeVideo]);

  const handleToggleComplete = async (
    lessonId: string,
    bypass = false,
    options?: { forceUnlocked?: boolean; watchPercentOverride?: number }
  ) => {
    if (isUpdating) return;
    const target = lessons.find((l) => l.id === lessonId);
    if (!target) return;

    const effectivelyUnlocked = isUnlocked || Boolean(options?.forceUnlocked);
    const effectiveWatchPercent = options?.watchPercentOverride ?? watchPercent;

    if (!target.isCompleted && !effectivelyUnlocked && !isAdmin && !bypass) {
      return;
    }

    setIsUpdating(true);
    try {
      const verifiedVia: VerificationMethod = isAdmin && bypass
        ? 'admin_manual'
        : target.videoType === 'youtube' && effectiveWatchPercent >= 80
        ? 'youtube_api'
        : useNativeVideo && effectiveWatchPercent >= 80
        ? 'html5_video_api'
        : 'active_dwell_timer';

      const nativeDuration =
        useNativeVideo && videoRef.current && Number.isFinite(videoRef.current.duration) && videoRef.current.duration > 0
          ? Math.round(videoRef.current.duration)
          : null;
      const durationSeconds = nativeDuration ?? (target.durationMinutes || 10) * 60;
      const secondsWatched =
        target.videoType === 'youtube' || useNativeVideo
          ? Math.round(watchSecondsRef.current || (durationSeconds * (effectiveWatchPercent / 100)))
          : Math.max(dwellSeconds, Math.round(watchSecondsRef.current || 0));

      const res = await onToggleLessonProgress(lessonId, {
        secondsWatched,
        durationSeconds,
        watchPercent:
          effectivelyUnlocked || target.isCompleted
            ? Math.max(effectiveWatchPercent, 80)
            : effectiveWatchPercent,
        verifiedVia,
      });

      // Atualiza estado local imediatamente para feedback reativo instantâneo
      setCurrentTraining((prev) => {
        const updatedLessons = (prev.lessons || []).map((l) =>
          l.id === lessonId ? { ...l, isCompleted: res.isCompleted } : l
        );
        const completedCount = updatedLessons.filter((l) => l.isCompleted).length;
        const total = updatedLessons.length;
        const progressPercent = total > 0 ? Math.round((completedCount / total) * 100) : 0;
        return {
          ...prev,
          lessons: updatedLessons,
          completedLessonsCount: completedCount,
          progressPercent,
          isCompleted: total > 0 && completedCount === total,
        };
      });

      if (res.certificate) {
        setIssuedCert(res.certificate);
      }
    } finally {
      setIsUpdating(false);
    }
  };

  // Autoplay: ao atingir 100% de exibição da aula ATUAL, marca como concluída e inicia contador de 5s
  useEffect(() => {
    if (!activeLesson || !hasLessonReachedFullWatch(reachedFullWatchLessonId, activeLesson.id)) {
      return;
    }

    if (
      shouldTriggerAutoComplete({
        watchPercent: 100,
        isCompleted: Boolean(activeLesson.isCompleted),
        autoplayEnabled,
        alreadyTriggered: autoCompleteRequestedLessonIdRef.current === activeLesson.id,
      })
    ) {
      autoCompleteRequestedLessonIdRef.current = activeLesson.id;
      void handleToggleComplete(activeLesson.id, false, {
        forceUnlocked: true,
        watchPercentOverride: 100,
      });
    }

    if (
      shouldStartAutoplayCountdown({
        autoplayEnabled,
        reachedFullWatch: true,
        nextLesson,
      })
    ) {
      setAutoplayCountdown(AUTOPLAY_COUNTDOWN_SECONDS);
    }
  }, [reachedFullWatchLessonId, activeLesson?.id, autoplayEnabled, nextLesson?.id]);

  // Contador regressivo de 5 segundos para avançar automaticamente à próxima aula
  useEffect(() => {
    if (autoplayCountdown === null) return;

    if (!autoplayEnabled || !nextLesson) {
      setAutoplayCountdown(null);
      return;
    }

    if (autoplayCountdown <= 0) {
      setAutoplayCountdown(null);
      setReachedFullWatchLessonId(null);
      setShouldAutoplayVideo(true);
      setActiveLessonId(nextLesson.id);
      return;
    }

    const timer = setTimeout(() => {
      setAutoplayCountdown((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);

    return () => clearTimeout(timer);
  }, [autoplayCountdown, autoplayEnabled, nextLesson?.id]);

  const handleToggleAutoplay = () => {
    setAutoplayEnabled((prev) => {
      const next = !prev;
      setStoredAutoplayPreference(next);
      if (!next) {
        setAutoplayCountdown(null);
      }
      return next;
    });
  };

  const handleAdvanceNow = () => {
    if (!nextLesson) return;
    setAutoplayCountdown(null);
    setReachedFullWatchLessonId(null);
    setShouldAutoplayVideo(true);
    setActiveLessonId(nextLesson.id);
  };

  const handleCancelAutoplayCountdown = () => {
    setAutoplayCountdown(null);
  };

  useEffect(() => {
    return () => {
      if (shareResetTimeoutRef.current) {
        clearTimeout(shareResetTimeoutRef.current);
      }
    };
  }, []);

  const handleShareCourse = async () => {
    const shareUrl = getTrainingShareUrl(currentTraining.id);
    const isMobileTouch =
      typeof navigator !== 'undefined' &&
      navigator.maxTouchPoints > 0 &&
      /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || '');

    if (isMobileTouch && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: currentTraining.title,
          text: `Confira o curso "${currentTraining.title}" no Lumi:`,
          url: shareUrl,
        });
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          return;
        }
      }
    }

    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareUrl);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = shareUrl;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setShareCopied(true);
      if (shareResetTimeoutRef.current) {
        clearTimeout(shareResetTimeoutRef.current);
      }
      shareResetTimeoutRef.current = setTimeout(() => {
        setShareCopied(false);
      }, 2500);
    }
  };

  const handleSelectLesson = (lessonId: string) => {
    setAutoplayCountdown(null);
    setReachedFullWatchLessonId(null);
    setShouldAutoplayVideo(false);
    setActiveLessonId(lessonId);
  };

  const handleNextLesson = () => {
    if (activeLessonIndex < lessons.length - 1) {
      setAutoplayCountdown(null);
      setReachedFullWatchLessonId(null);
      setShouldAutoplayVideo(false);
      setActiveLessonId(lessons[activeLessonIndex + 1].id);
    }
  };

  const handlePrevLesson = () => {
    if (activeLessonIndex > 0) {
      setAutoplayCountdown(null);
      setReachedFullWatchLessonId(null);
      setShouldAutoplayVideo(false);
      setActiveLessonId(lessons[activeLessonIndex - 1].id);
    }
  };

  const embedUrl = activeLesson
    ? getEmbedVideoUrl(activeLesson.videoUrl, activeLesson.videoType, {
        autoplay: shouldAutoplayVideo,
      })
    : '';
  const nativeVideoSrc = isDirect ? embedUrl : useDriveNativeStream ? driveStreamUrl! : '';

  const totalCompleted = lessons.filter((l) => l.isCompleted).length;
  const progressPercent =
    lessons.length > 0 ? Math.round((totalCompleted / lessons.length) * 100) : currentTraining.progressPercent || 0;
  const isAllCompleted = progressPercent === 100 || currentTraining.isCompleted;

  // Informações do Livro Complementar vinculado à aula ativa
  const activeLessonBook = useMemo(() => {
    if (!activeLesson?.complementaryBookId) return null;
    return books.find((b) => b.id === activeLesson.complementaryBookId) || null;
  }, [activeLesson?.complementaryBookId, books]);

  // Livros complementares vinculados às aulas deste curso (para a aba "Sobre o Curso")
  const courseBooks = useMemo(() => {
    const bookIds = new Set<string>();
    for (const lesson of lessons) {
      if (lesson.complementaryBookId) {
        bookIds.add(lesson.complementaryBookId);
      }
    }
    return Array.from(bookIds)
      .map((id) => books.find((b) => b.id === id))
      .filter((b): b is BookSummary => Boolean(b));
  }, [lessons, books]);

  // Se o curso estiver bloqueado por pré-requisito e não for administrador, impede a exibição das aulas
  if (currentTraining.isLockedByPrerequisite && !isAdmin) {
    const isCoursePrereq = currentTraining.prerequisiteReason === 'course' || Boolean(currentTraining.prerequisiteTrainingTitle);

    return (
      <div className="max-w-xl mx-auto py-16 px-4 text-center space-y-6">
        <div className="w-20 h-20 mx-auto rounded-3xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 shadow-xl shadow-amber-500/10">
          <Lock className="w-10 h-10" />
        </div>

        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold font-outfit uppercase tracking-wider bg-amber-500/15 text-amber-400 border border-amber-500/30">
            <AlertTriangle className="w-3.5 h-3.5" />
            Pré-requisito Necessário
          </div>
          <h1 className={`text-2xl sm:text-3xl font-extrabold font-outfit ${isLight ? 'text-slate-900' : 'text-white'}`}>
            Treinamento Bloqueado
          </h1>
          <p className={`text-sm max-w-md mx-auto leading-relaxed ${isLight ? 'text-slate-600' : 'text-slate-300'}`}>
            {isCoursePrereq ? (
              <>
                Para cursar <strong>{currentTraining.title}</strong>, é necessário ter concluído todas as aulas do curso pré-requisito:
              </>
            ) : (
              <>
                Para cursar <strong>{currentTraining.title}</strong> (categoria <strong>{currentTraining.category}</strong>), é necessário ter concluído todos os treinamentos da categoria pré-requisito:
              </>
            )}
          </p>
        </div>

        <div
          className={`p-4 rounded-2xl border max-w-md mx-auto flex items-center justify-center gap-3 ${
            isLight
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-amber-950/20 border-amber-500/30 text-amber-200'
          }`}
        >
          <GraduationCap className="w-6 h-6 text-amber-400 shrink-0" />
          <span className="font-bold font-outfit text-base">
            {currentTraining.prerequisiteTrainingTitle || currentTraining.prerequisiteCategoryName || 'Pré-requisito Pendente'}
          </span>
        </div>

        <div className="pt-4 flex items-center justify-center gap-4">
          <button
            onClick={onBack}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white font-bold font-outfit text-sm shadow-lg shadow-blue-600/30 transition-all cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Voltar aos Treinamentos</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-20 max-w-7xl mx-auto w-full min-w-0 overflow-x-hidden">
      {/* Aviso de Administrador quando bloqueado por pré-requisito */}
      {currentTraining.isLockedByPrerequisite && (
        <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-500/40 text-amber-300 text-xs sm:text-sm flex items-center gap-3">
          <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0" />
          <span>
            <strong>Modo Administrador:</strong> Este treinamento requer a conclusão prévia de{' '}
            <strong>{currentTraining.prerequisiteTrainingTitle ? `curso "${currentTraining.prerequisiteTrainingTitle}"` : `categoria "${currentTraining.prerequisiteCategoryName}"`}</strong>. O acesso foi liberado porque você possui perfil de Administrador.
          </span>
        </div>
      )}

      {/* 1. Top Header com Navegação e Progresso do Curso */}
      <div
        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b pb-4 ${
          isLight ? 'border-slate-200' : 'border-slate-800'
        }`}
      >
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-outfit font-semibold transition-all cursor-pointer shadow-sm active:scale-95 ${
              isLight
                ? 'bg-white hover:bg-slate-100 border-slate-200 text-slate-700'
                : 'bg-slate-800/80 hover:bg-slate-700/80 border-slate-700/70 text-slate-200 hover:text-white'
            }`}
          >
            <ArrowLeft className="w-4 h-4 text-blue-500" />
            <span>Voltar aos Treinamentos</span>
          </button>

          <span
            className={`hidden sm:inline-block w-1 h-1 rounded-full ${
              isLight ? 'bg-slate-300' : 'bg-slate-700'
            }`}
          />

          <div className="flex items-center gap-2">
            <span
              className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold font-outfit uppercase tracking-wider ${
                isLight
                  ? 'bg-blue-100 text-blue-700 border border-blue-200'
                  : 'bg-blue-500/15 text-blue-300 border border-blue-500/30'
              }`}
            >
              {currentTraining.category}
            </span>
            {currentTraining.isRequired && (
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-bold font-outfit uppercase tracking-wider ${
                  isLight
                    ? 'bg-amber-100 text-amber-800 border border-amber-200'
                    : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                }`}
              >
                Obrigatório
              </span>
            )}
          </div>
        </div>

        {/* Barra de Progresso Rápida */}
        <div
          className={`flex items-center gap-3 px-4 py-2 rounded-2xl shadow-sm border ${
            isLight
              ? 'bg-white border-slate-200 text-slate-700'
              : 'bg-[#171B38]/80 border-slate-700/60'
          }`}
        >
          <span className={`text-xs font-sans ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>
            Progresso Geral:
          </span>
          <div
            className={`w-24 sm:w-32 h-2 rounded-full overflow-hidden ${
              isLight ? 'bg-slate-200' : 'bg-slate-800'
            }`}
          >
            <div
              className="h-full bg-gradient-to-r from-blue-500 via-indigo-500 to-emerald-400 transition-all duration-500"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <span className="text-xs font-mono font-bold text-emerald-500">
            {progressPercent}%
          </span>
          {isAllCompleted && (
            <button
              onClick={onOpenCertificates}
              className={`ml-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold font-outfit transition-all cursor-pointer ${
                isLight
                  ? 'bg-emerald-100 border border-emerald-300 text-emerald-800 hover:bg-emerald-200'
                  : 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/30'
              }`}
            >
              <Award className="w-3.5 h-3.5 text-emerald-500" />
              <span>Certificado</span>
            </button>
          )}
        </div>
      </div>

      {/* 2. Grid Principal: Vídeo na Esquerda, Informações do Curso + Playlist na Direita */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Coluna Esquerda: Player de Vídeo e Informações da Aula (8 colunas) */}
        <div className="lg:col-span-8 space-y-5">
          {/* Box de Vídeo 16:9 */}
          <div
            className={`relative w-full aspect-video rounded-3xl overflow-hidden border bg-black shadow-2xl ${
              isLight ? 'border-slate-300' : 'border-slate-700/80'
            }`}
          >
            {activeLesson ? (
              useNativeVideo && nativeVideoSrc ? (
                <video
                  ref={videoRef}
                  key={nativeVideoSrc}
                  src={nativeVideoSrc}
                  controls
                  playsInline
                  preload="metadata"
                  autoPlay={shouldAutoplayVideo}
                  className="w-full h-full object-contain bg-black"
                  onPlay={(e) => {
                    lastVideoTimeRef.current = e.currentTarget.currentTime;
                    setHasNativeVideoStarted(true);
                    setIsNativeVideoPaused(false);
                    setIsPausedByInactivity(false);
                  }}
                  onPlaying={(e) => {
                    lastVideoTimeRef.current = e.currentTarget.currentTime;
                    setHasNativeVideoStarted(true);
                    setIsNativeVideoPaused(false);
                    setIsPausedByInactivity(false);
                  }}
                  onPause={(e) => {
                    const video = e.currentTarget;
                    lastVideoTimeRef.current = video.currentTime;
                    if (!video.ended && !activeLesson.isCompleted) {
                      setIsNativeVideoPaused(true);
                    }
                  }}
                  onSeeking={(e) => {
                    lastVideoTimeRef.current = e.currentTarget.currentTime;
                  }}
                  onTimeUpdate={(e) => {
                    handleNativeVideoTimeUpdate(e.currentTarget);
                  }}
                  onEnded={(e) => {
                    const video = e.currentTarget;
                    setIsNativeVideoPaused(false);
                    // Contabiliza eventual fração final entre o último timeupdate e o fim do vídeo
                    if (!document.hidden && Number.isFinite(video.duration) && video.duration > 0) {
                      const rate = Math.min(2, Math.max(0.5, video.playbackRate || 1));
                      const finalDelta = video.duration - lastVideoTimeRef.current;
                      if (finalDelta > 0 && finalDelta <= Math.max(2.5, rate * 2.5)) {
                        watchSecondsRef.current = Math.min(video.duration, watchSecondsRef.current + finalDelta);
                      }
                    }
                    lastVideoTimeRef.current = video.duration || video.currentTime;
                    if (
                      shouldUnlockOnNativeVideoEnded({
                        duration: video.duration,
                        watchedSeconds: watchSecondsRef.current,
                      })
                    ) {
                      setWatchPercent(100);
                      setIsUnlocked(true);
                      setReachedFullWatchLessonId(activeLesson.id);
                    }
                  }}
                  onError={() => {
                    if (useDriveNativeStream && activeLesson) {
                      setDriveStreamFailedLessonId(activeLesson.id);
                    }
                  }}
                >
                  Seu navegador não suporta reprodução direta deste vídeo.
                </video>
              ) : embedUrl ? (
                <div key={embedUrl} className="w-full h-full">
                  <iframe
                    ref={iframeRef}
                    id={`yt-player-${activeLesson.id}`}
                    src={embedUrl}
                    title={activeLesson.title}
                    className="w-full h-full border-0"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    allowFullScreen
                  />
                </div>
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 p-6 text-center space-y-3">
                  <Play className="w-12 h-12 text-slate-500 stroke-[1.5]" />
                  <p className="text-sm font-outfit font-semibold text-white">
                    Link de vídeo não configurado para esta aula.
                  </p>
                  <p className="text-xs text-slate-400 max-w-sm">
                    Você pode marcar esta aula como concluída após estudar o conteúdo ou livro complementar.
                  </p>
                </div>
              )
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 p-6 text-center space-y-2">
                <Play className="w-12 h-12 text-slate-500 stroke-[1.5]" />
                <p className="text-sm font-outfit font-semibold text-white">
                  Selecione uma aula na coluna ao lado para iniciar.
                </p>
              </div>
            )}

            {/* Overlay de Autoplay com Contador Regressivo de 5 segundos */}
            {autoplayCountdown !== null && nextLesson && (
              <div
                role="dialog"
                aria-live="polite"
                aria-label="Próxima aula em contagem regressiva"
                className="absolute inset-0 z-20 flex flex-col items-center justify-center p-4 sm:p-6 bg-slate-950/90 backdrop-blur-md text-white text-center animate-fade-in"
              >
                <div className="max-w-md w-full space-y-4">
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold font-outfit uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Aula concluída!</span>
                  </div>

                  {/* Indicador circular de contagem regressiva */}
                  <div className="relative w-20 h-20 mx-auto flex items-center justify-center">
                    <svg className="w-20 h-20 -rotate-90" viewBox="0 0 80 80">
                      <circle
                        cx="40"
                        cy="40"
                        r="34"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="5"
                        className="text-slate-700/70"
                      />
                      <circle
                        cx="40"
                        cy="40"
                        r="34"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="5"
                        strokeLinecap="round"
                        strokeDasharray={2 * Math.PI * 34}
                        strokeDashoffset={
                          2 *
                          Math.PI *
                          34 *
                          (1 - Math.max(0, autoplayCountdown) / AUTOPLAY_COUNTDOWN_SECONDS)
                        }
                        className="text-blue-400 transition-all duration-700 ease-linear"
                      />
                    </svg>
                    <span className="absolute text-2xl font-mono font-extrabold text-white">
                      {autoplayCountdown}
                    </span>
                  </div>

                  <div className="space-y-1">
                    <p className="text-xs font-outfit font-semibold uppercase tracking-wider text-blue-300">
                      Próxima aula em {autoplayCountdown}s
                    </p>
                    <h3 className="text-base sm:text-lg font-extrabold font-outfit text-white line-clamp-2">
                      {activeLessonIndex + 2}. {nextLesson.title}
                    </h3>
                    <p className="text-[11px] text-slate-400 font-sans">
                      Aula {activeLessonIndex + 2} de {lessons.length} • {nextLesson.durationMinutes} min
                    </p>
                  </div>

                  <div className="flex items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={handleCancelAutoplayCountdown}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold font-outfit bg-slate-800/90 hover:bg-slate-700 text-slate-200 border border-slate-600/70 transition-all cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Cancelar</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleAdvanceNow}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold font-outfit bg-blue-600 hover:bg-blue-500 text-white shadow-lg shadow-blue-600/30 transition-all cursor-pointer active:scale-95"
                    >
                      <SkipForward className="w-3.5 h-3.5" />
                      <span>Assistir agora</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Barra de Ação Rápida e Informações da Aula Atual (Otimizado para Mobile e Tablet) */}
          {activeLesson && (
            <div
              className={`p-4 sm:p-5 md:p-6 rounded-3xl border shadow-xl space-y-4 max-w-full overflow-hidden ${
                isLight
                  ? 'bg-white border-slate-200 text-slate-900 shadow-slate-200/50'
                  : 'bg-[#171B38] border-slate-700/80 shadow-xl text-white'
              }`}
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4 min-w-0">
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs flex-wrap">
                    <span
                      className={`font-outfit font-bold uppercase tracking-wider ${
                        isLight ? 'text-blue-600' : 'text-blue-400'
                      }`}
                    >
                      Aula {activeLessonIndex + 1} de {lessons.length}
                    </span>
                    <span className={isLight ? 'text-slate-300' : 'text-slate-500'}>•</span>
                    <span
                      className={`flex items-center gap-1 font-sans ${
                        isLight ? 'text-slate-600' : 'text-slate-400'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      {activeLesson.durationMinutes} minutos
                    </span>
                    <span className={isLight ? 'text-slate-300' : 'text-slate-500'}>•</span>
                    <span
                      className={`uppercase text-[10px] font-mono ${
                        isLight ? 'text-slate-500' : 'text-slate-400'
                      }`}
                    >
                      {activeLesson.videoType === 'google_drive' ? 'Google Drive' : 'YouTube'}
                    </span>
                  </div>

                  <h2
                    className={`text-lg sm:text-xl md:text-2xl font-extrabold font-outfit tracking-tight leading-snug break-words ${
                      isLight ? 'text-slate-900' : 'text-white'
                    }`}
                  >
                    {activeLesson.title}
                  </h2>
                </div>

                <div className="flex items-center gap-2 flex-wrap w-full md:w-auto justify-start md:justify-end pt-1 md:pt-0">
                  {/* Botão de Conclusão com Auditoria e Trava de Segurança */}
                  {activeLesson.isCompleted ? (
                    <button
                      onClick={() => isAdmin && handleToggleComplete(activeLesson.id, true)}
                      disabled={!isAdmin || isUpdating}
                      className={`inline-flex items-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl sm:rounded-2xl text-xs font-bold font-outfit transition-all shadow-lg ${
                        isLight
                          ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                          : 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                      } ${isAdmin ? 'cursor-pointer hover:bg-emerald-500/30' : 'cursor-default'}`}
                      title={isAdmin ? 'Clique para desmarcar (Privilégio Administrador)' : 'Aula concluída e auditada'}
                    >
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 stroke-[3] shrink-0" />
                      <span>Aula Concluída ✓</span>
                    </button>
                  ) : (
                    <>
                      {isAdmin && (
                        <button
                          onClick={() => handleToggleComplete(activeLesson.id, true)}
                          disabled={isUpdating}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl sm:rounded-2xl border text-xs font-outfit font-bold bg-amber-500/15 border-amber-500/30 text-amber-400 hover:bg-amber-500/25 transition-all cursor-pointer"
                          title="Aprovação imediata de auditoria (Privilégio Administrador)"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                          <span className="hidden sm:inline">Liberar (Admin)</span>
                        </button>
                      )}

                      <button
                        onClick={() => handleToggleComplete(activeLesson.id)}
                        disabled={!isUnlocked || isUpdating}
                        className={`inline-flex items-center justify-center gap-2 px-3.5 sm:px-4 md:px-5 py-2.5 rounded-xl sm:rounded-2xl text-xs font-bold font-outfit transition-all shadow-lg max-w-full ${
                          isUnlocked
                            ? 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-emerald-950/40 active:scale-95 cursor-pointer ring-2 ring-emerald-400/50'
                            : isLight
                            ? 'bg-slate-200 text-slate-400 border border-slate-300 cursor-not-allowed opacity-80'
                            : 'bg-slate-800/80 text-slate-500 border border-slate-700/60 cursor-not-allowed opacity-80'
                        }`}
                        title={isUnlocked ? 'Clique para concluir esta aula!' : 'Assista ao vídeo ou cumpra o tempo de aula para liberar'}
                      >
                        {isUnlocked ? (
                          <>
                            <Check className="w-4 h-4 stroke-[3] shrink-0" />
                            <span>Concluir Aula</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-4 h-4 text-amber-500/80 shrink-0" />
                            {/* Texto adaptativo para mobile e tablet sem cortar */}
                            <span className="inline sm:hidden">Aguardando ({watchPercent}%)</span>
                            <span className="hidden sm:inline md:hidden lg:inline">Aguardando Visualização ({watchPercent}%)</span>
                            <span className="hidden md:inline lg:hidden">Aguardando ({watchPercent}%)</span>
                          </>
                        )}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Box de Auditoria e Progresso de Visualização */}
              {activeLesson.isCompleted ? (
                <div
                  className={`p-3 rounded-2xl border flex items-center justify-between text-xs ${
                    isLight
                      ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                      : 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <div className="p-1.5 rounded-xl bg-emerald-500/20 text-emerald-500">
                      <ShieldCheck className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="font-bold font-outfit">Aula Auditada & Validada ✓</p>
                      <p className="text-[11px] opacity-80">
                        {activeLesson.auditInfo
                          ? `Verificação via ${
                              activeLesson.auditInfo.verifiedVia === 'youtube_api'
                                ? 'YouTube Player API'
                                : activeLesson.auditInfo.verifiedVia === 'html5_video_api'
                                ? 'Player de Vídeo HTML5'
                                : activeLesson.auditInfo.verifiedVia === 'admin_manual'
                                ? 'Liberação Manual (Admin)'
                                : 'Presença Ativa'
                            } (${activeLesson.auditInfo.watchPercent}%)`
                          : 'Visualização completa registrada com sucesso no sistema.'}
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className={`p-3 sm:p-3.5 rounded-2xl border space-y-2.5 max-w-full overflow-hidden ${
                    isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#131735] border-slate-700/70'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 text-xs min-w-0">
                    <div className="flex items-start sm:items-center gap-2 min-w-0">
                      <div
                        className={`p-1.5 rounded-xl shrink-0 ${
                          isUnlocked
                            ? 'bg-emerald-500/20 text-emerald-400'
                            : 'bg-amber-500/20 text-amber-400'
                        }`}
                      >
                        {isUnlocked ? <Unlock className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold font-outfit truncate">
                          {isUnlocked ? 'Requisito de Visualização Atingido!' : 'Auditoria de Visualização Obrigatória'}
                        </p>
                        <p className={`text-[11px] line-clamp-2 sm:line-clamp-none ${isLight ? 'text-slate-500' : 'text-slate-400'}`}>
                          {activeLesson.videoType === 'youtube'
                            ? 'Assista ao vídeo no player acima (mínimo 80%) para liberar a conclusão.'
                            : useNativeVideo
                            ? !hasNativeVideoStarted
                              ? 'Dê play no vídeo acima para iniciar a contagem da auditoria de visualização.'
                              : isNativeVideoPaused
                              ? 'Vídeo pausado. Retome a reprodução para continuar a auditoria (mínimo 80%).'
                              : 'Assista ao vídeo no player acima (mínimo 80%) para liberar a conclusão.'
                            : activeLesson.videoType === 'google_drive' && !hasDrivePlaybackStarted && Boolean(embedUrl)
                            ? 'Dê play no vídeo acima para iniciar a contagem da auditoria de visualização.'
                            : 'Mantenha a aula aberta e ativa nesta aba para liberar a conclusão.'}
                        </p>
                      </div>
                    </div>

                    <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-start pt-1.5 sm:pt-0 border-t sm:border-0 border-current/10 shrink-0">
                      <span
                        className={`text-sm font-mono font-extrabold ${
                          isUnlocked ? 'text-emerald-500' : 'text-amber-500'
                        }`}
                      >
                        {watchPercent}%
                      </span>
                      <p
                        className={`text-[10px] uppercase font-bold font-outfit ${
                          isLight ? 'text-slate-400' : 'text-slate-500'
                        }`}
                      >
                        {isUnlocked
                          ? 'Desbloqueado'
                          : useNativeVideo && !hasNativeVideoStarted
                          ? 'Aguardando Play'
                          : useNativeVideo && isNativeVideoPaused
                          ? 'Pausado'
                          : activeLesson.videoType === 'google_drive' && !hasDrivePlaybackStarted && Boolean(embedUrl)
                          ? 'Aguardando Play'
                          : 'Mínimo 80%'}
                      </p>
                    </div>
                  </div>

                  {/* Barra de progresso da auditoria */}
                  <div
                    className={`w-full h-2 rounded-full overflow-hidden ${
                      isLight ? 'bg-slate-200' : 'bg-slate-800'
                    }`}
                  >
                    <div
                      className={`h-full transition-all duration-300 ${
                        isUnlocked
                          ? 'bg-gradient-to-r from-emerald-500 to-teal-400'
                          : 'bg-gradient-to-r from-amber-500 to-orange-400'
                      }`}
                      style={{ width: `${Math.min(100, Math.max(watchPercent, isUnlocked ? 100 : 0))}%` }}
                    />
                  </div>

                  {/* Aviso se o vídeo nativo estiver pausado */}
                  {useNativeVideo && isNativeVideoPaused && !isPausedByInactivity && (
                    <div className="flex items-center gap-2 text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/20 px-3 py-1.5 rounded-xl">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>Vídeo pausado. A contagem da auditoria está parada até você retomar o vídeo.</span>
                    </div>
                  )}

                  {/* Aviso se a aba estiver em segundo plano */}
                  {isPausedByInactivity && (
                    <div className="flex items-center gap-2 text-[11px] text-amber-400 bg-amber-500/10 border border-amber-500/20 px-3 py-1.5 rounded-xl">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>Aba em segundo plano ou inativa. A contagem de permanência está pausada.</span>
                    </div>
                  )}
                </div>
              )}

              {activeLesson.description && (
                <div
                  className={`border-t pt-3 ${
                    isLight ? 'border-slate-100 text-slate-600' : 'border-slate-700/60 text-slate-300'
                  }`}
                >
                  <p className="text-xs sm:text-sm leading-relaxed font-sans">
                    {activeLesson.description}
                  </p>
                </div>
              )}

              {/* Lista de Links de Referência & Materiais Externos */}
              {activeLesson.referenceLinks && activeLesson.referenceLinks.length > 0 && (
                <div
                  className={`border-t pt-3.5 space-y-2.5 ${
                    isLight ? 'border-slate-100' : 'border-slate-700/60'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <LinkIcon className={`w-3.5 h-3.5 ${isLight ? 'text-blue-600' : 'text-blue-400'}`} />
                    <h4
                      className={`text-xs font-bold font-outfit uppercase tracking-wider ${
                        isLight ? 'text-slate-700' : 'text-slate-300'
                      }`}
                    >
                      Referências & Materiais Complementares
                    </h4>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {activeLesson.referenceLinks.map((ref, idx) => (
                      <a
                        key={ref.id || idx}
                        href={ref.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`p-3 rounded-2xl border transition-all flex items-start justify-between gap-3 group ${
                          isLight
                            ? 'bg-slate-50/90 hover:bg-blue-50/60 border-slate-200 hover:border-blue-300 text-slate-800 shadow-xs'
                            : 'bg-[#121630]/80 hover:bg-[#1A2146] border-slate-700/70 hover:border-blue-500/50 text-slate-100'
                        }`}
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div
                            className={`p-1.5 rounded-xl shrink-0 mt-0.5 transition-colors ${
                              isLight
                                ? 'bg-blue-100/80 text-blue-600 group-hover:bg-blue-600 group-hover:text-white'
                                : 'bg-blue-500/15 text-blue-400 group-hover:bg-blue-600 group-hover:text-white'
                            }`}
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </div>
                          <div className="min-w-0">
                            <p
                              className={`font-outfit font-bold text-xs truncate transition-colors ${
                                isLight
                                  ? 'text-slate-900 group-hover:text-blue-700'
                                  : 'text-white group-hover:text-blue-300'
                              }`}
                            >
                              {ref.title}
                            </p>
                            {ref.description ? (
                              <p
                                className={`text-[11px] font-sans line-clamp-2 mt-0.5 ${
                                  isLight ? 'text-slate-500' : 'text-slate-400'
                                }`}
                              >
                                {ref.description}
                              </p>
                            ) : (
                              <p
                                className={`text-[10px] font-mono truncate mt-0.5 ${
                                  isLight ? 'text-slate-400' : 'text-slate-500'
                                }`}
                              >
                                {ref.url}
                              </p>
                            )}
                          </div>
                        </div>
                        <ChevronRight
                          className={`w-4 h-4 shrink-0 mt-1 transition-transform group-hover:translate-x-0.5 ${
                            isLight ? 'text-slate-400 group-hover:text-blue-600' : 'text-slate-500 group-hover:text-blue-400'
                          }`}
                        />
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {/* Navegação Entre Aulas (Anterior / Autoplay / Próxima) */}
              <div
                className={`pt-2 flex flex-wrap items-center justify-between gap-2 border-t text-xs ${
                  isLight ? 'border-slate-100' : 'border-slate-700/60'
                }`}
              >
                <button
                  onClick={handlePrevLesson}
                  disabled={activeLessonIndex <= 0}
                  className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer ${
                    isLight
                      ? 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Aula Anterior</span>
                </button>

                <div className="flex items-center gap-3">
                  <span
                    className={`text-[11px] font-mono hidden md:inline ${
                      isLight ? 'text-slate-500' : 'text-slate-400'
                    }`}
                  >
                    {activeLessonIndex + 1} de {lessons.length} aulas
                  </span>

                  {/* Toggle de Autoplay */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoplayEnabled}
                    onClick={handleToggleAutoplay}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-[11px] font-outfit font-bold transition-all cursor-pointer ${
                      autoplayEnabled
                        ? isLight
                          ? 'bg-blue-50 border-blue-200 text-blue-700'
                          : 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                        : isLight
                        ? 'bg-slate-100 border-slate-200 text-slate-500'
                        : 'bg-slate-800/70 border-slate-700 text-slate-400'
                    }`}
                    title={
                      autoplayEnabled
                        ? 'Autoplay ativado: ao concluir 100%, marca a aula e avança em 5s'
                        : 'Autoplay desativado'
                    }
                  >
                    <span>Autoplay</span>
                    <span
                      className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                        autoplayEnabled
                          ? 'bg-blue-600'
                          : isLight
                          ? 'bg-slate-300'
                          : 'bg-slate-600'
                      }`}
                    >
                      <span
                        className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${
                          autoplayEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                        }`}
                      />
                    </span>
                  </button>
                </div>

                <button
                  onClick={handleNextLesson}
                  disabled={activeLessonIndex >= lessons.length - 1}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl font-bold font-outfit disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer ${
                    isLight
                      ? 'bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200'
                      : 'bg-blue-600/20 text-blue-300 hover:bg-blue-600/30 border border-blue-500/30'
                  }`}
                >
                  <span>Próxima Aula</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Banner de Livro Complementar da Aula Integrado com a Biblioteca LUMI */}
          {activeLesson?.complementaryBookId && (
            <div
              className={`p-5 rounded-3xl border shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                isLight
                  ? 'bg-gradient-to-r from-emerald-50 via-teal-50 to-emerald-50/50 border-emerald-300/80 shadow-emerald-950/5'
                  : 'bg-gradient-to-r from-[#171B38] via-[#1A2248] to-[#121B3A] border-emerald-500/30 shadow-xl'
              }`}
            >
              <div className="flex items-center gap-4">
                <div
                  className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 border ${
                    isLight
                      ? 'bg-emerald-100 text-emerald-700 border-emerald-300 shadow-sm'
                      : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400 shadow-lg shadow-emerald-950/40'
                  }`}
                >
                  <BookOpen className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider border ${
                        isLight
                          ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                          : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      Leitura da Aula
                    </span>
                    <span
                      className={`text-xs font-semibold font-outfit ${
                        isLight ? 'text-emerald-700' : 'text-emerald-400'
                      }`}
                    >
                      Biblioteca LUMI
                    </span>
                  </div>
                  <h4
                    className={`font-outfit font-bold text-sm sm:text-base mt-0.5 ${
                      isLight ? 'text-slate-900' : 'text-white'
                    }`}
                  >
                    {activeLessonBook ? activeLessonBook.titlePt : 'Livro Complementar da Aula'}
                  </h4>
                  <p
                    className={`text-[11px] font-sans line-clamp-1 ${
                      isLight ? 'text-slate-600' : 'text-slate-300'
                    }`}
                  >
                    {activeLessonBook
                      ? `Por ${activeLessonBook.author} • Recomendado para consolidar os ensinamentos desta aula.`
                      : 'Aprofunde seus estudos lendo a obra oficial vinculada a esta aula na Biblioteca Digital.'}
                  </p>
                </div>
              </div>

              <button
                onClick={() => onOpenBook(activeLesson.complementaryBookId!)}
                className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold font-outfit text-xs shrink-0 shadow-lg shadow-emerald-950/40 transition-all cursor-pointer transform hover:scale-[1.02] active:scale-95"
              >
                <BookOpen className="w-4 h-4" />
                <span>Ler na Biblioteca</span>
              </button>
            </div>
          )}
        </div>

        {/* Coluna Direita: Informações do Curso & Grade de Aulas (4 colunas) */}
        <div className="lg:col-span-4 space-y-4">
          {/* Card de Apresentação e Informações do Curso */}
          <div
            className={`rounded-3xl border shadow-2xl overflow-hidden ${
              isLight ? 'bg-white border-slate-200 shadow-slate-200/50' : 'bg-[#171B38] border-slate-700/80 shadow-2xl'
            }`}
          >
            {/* Header com Capa e Gradiente */}
            <div className={`relative h-28 w-full overflow-hidden ${isLight ? 'bg-slate-100' : 'bg-slate-900'}`}>
              <img
                src={currentTraining.coverImageUrl || currentTraining.bannerImageUrl}
                alt={currentTraining.title}
                className="w-full h-full object-cover opacity-60"
              />
              <div
                className={`absolute inset-0 ${
                  isLight
                    ? 'bg-gradient-to-t from-white via-white/50 to-transparent'
                    : 'bg-gradient-to-t from-[#171B38] via-[#171B38]/60 to-transparent'
                }`}
              />
              <div className="absolute top-3 left-3 flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-full text-[10px] font-bold font-outfit uppercase tracking-wider bg-black/60 backdrop-blur-md text-white border border-white/20">
                  {currentTraining.category}
                </span>
                {isAllCompleted && (
                  <span className="px-2.5 py-1 rounded-full text-[10px] font-bold font-outfit uppercase tracking-wider bg-emerald-500/80 backdrop-blur-md text-slate-950 border border-emerald-400">
                    Aprovado ✓
                  </span>
                )}
              </div>

              {/* Botão circular de compartilhamento do curso no topo direito */}
              <div className="absolute top-3 right-3 z-20 flex items-center gap-2">
                {shareCopied && (
                  <span
                    role="status"
                    aria-live="polite"
                    className="px-2.5 py-1 rounded-full text-[10px] font-bold font-outfit bg-emerald-500/95 text-slate-950 shadow-lg border border-emerald-300 whitespace-nowrap"
                  >
                    Link copiado!
                  </span>
                )}
                <button
                  type="button"
                  onClick={handleShareCourse}
                  aria-label="Compartilhar link deste curso"
                  title={shareCopied ? 'Link do curso copiado!' : 'Compartilhar curso'}
                  className={`w-9 h-9 rounded-full flex items-center justify-center backdrop-blur-md border shadow-lg transition-all cursor-pointer active:scale-95 ${
                    shareCopied
                      ? 'bg-emerald-500/90 border-emerald-300 text-slate-950'
                      : 'bg-black/60 hover:bg-blue-600/90 text-white border-white/25 hover:border-blue-400/70'
                  }`}
                >
                  {shareCopied ? (
                    <Check className="w-4 h-4 stroke-[3]" />
                  ) : (
                    <Share2 className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {/* Conteúdo do Card de Informações */}
            <div className="p-5 space-y-4 -mt-3 relative z-10">
              <div>
                <h3
                  className={`font-outfit font-black text-lg tracking-tight leading-tight ${
                    isLight ? 'text-slate-900' : 'text-white'
                  }`}
                >
                  {currentTraining.title}
                </h3>
                <p
                  className={`text-xs font-sans mt-1.5 leading-relaxed line-clamp-3 ${
                    isLight ? 'text-slate-600' : 'text-slate-300'
                  }`}
                >
                  {currentTraining.description}
                </p>
              </div>

              {/* Metadados Rápidos do Curso */}
              <div className="grid grid-cols-2 gap-2 text-xs pt-1">
                <div
                  className={`p-2.5 rounded-2xl border ${
                    isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#1F254B]/70 border-slate-700/60'
                  }`}
                >
                  <div
                    className={`flex items-center gap-1.5 mb-0.5 ${
                      isLight ? 'text-slate-500' : 'text-slate-400'
                    }`}
                  >
                    <Clock className="w-3.5 h-3.5 text-blue-500" />
                    <span className="text-[10px] uppercase font-bold font-outfit">Carga Horária</span>
                  </div>
                  <p
                    className={`font-outfit font-bold text-xs ${
                      isLight ? 'text-slate-900' : 'text-white'
                    }`}
                  >
                    {formatWorkload(currentTraining.workloadHours, { style: 'long' })}
                  </p>
                </div>

                <div
                  className={`p-2.5 rounded-2xl border ${
                    isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#1F254B]/70 border-slate-700/60'
                  }`}
                >
                  <div
                    className={`flex items-center gap-1.5 mb-0.5 ${
                      isLight ? 'text-slate-500' : 'text-slate-400'
                    }`}
                  >
                    <ListVideo className="w-3.5 h-3.5 text-indigo-500" />
                    <span className="text-[10px] uppercase font-bold font-outfit">Aulas</span>
                  </div>
                  <p
                    className={`font-outfit font-bold text-xs ${
                      isLight ? 'text-slate-900' : 'text-white'
                    }`}
                  >
                    {lessons.length} videoaulas
                  </p>
                </div>

                <div
                  className={`col-span-2 p-2.5 rounded-2xl border ${
                    isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#1F254B]/70 border-slate-700/60'
                  }`}
                >
                  <div
                    className={`flex items-center gap-1.5 mb-0.5 ${
                      isLight ? 'text-slate-500' : 'text-slate-400'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5 text-emerald-500" />
                    <span className="text-[10px] uppercase font-bold font-outfit">Público-Alvo</span>
                  </div>
                  <p
                    className={`font-outfit font-semibold text-xs ${
                      isLight ? 'text-slate-800' : 'text-slate-200'
                    }`}
                  >
                    {currentTraining.targetAudience}
                  </p>
                </div>
              </div>

              {/* Barra de Progresso do Aluno */}
              <div
                className={`p-3.5 rounded-2xl border space-y-2 ${
                  isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#141834] border-slate-700/80'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-outfit">
                  <span className={`font-bold ${isLight ? 'text-slate-700' : 'text-slate-300'}`}>
                    Seu Progresso
                  </span>
                  <span
                    className={`font-extrabold font-mono ${
                      isLight ? 'text-emerald-700' : 'text-emerald-400'
                    }`}
                  >
                    {totalCompleted} de {lessons.length} aulas ({progressPercent}%)
                  </span>
                </div>
                <div
                  className={`w-full h-2 rounded-full overflow-hidden ${
                    isLight ? 'bg-slate-200' : 'bg-slate-800'
                  }`}
                >
                  <div
                    className="h-full bg-gradient-to-r from-blue-500 via-indigo-500 to-emerald-400 transition-all duration-500"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
                {isAllCompleted && (
                  <div className="pt-1">
                    <button
                      onClick={onOpenCertificates}
                      className="w-full py-2 px-3 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold font-outfit text-xs flex items-center justify-center gap-2 shadow-md shadow-emerald-950/40 cursor-pointer"
                    >
                      <Award className="w-4 h-4" />
                      <span>Ver Meu Certificado Oficial</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Seletor de Abas da Direita (Grade de Aulas / Sobre o Curso) */}
          <div
            className={`rounded-3xl border shadow-2xl overflow-hidden p-4 space-y-3 ${
              isLight ? 'bg-white border-slate-200 shadow-slate-200/50' : 'bg-[#171B38] border-slate-700/80 shadow-2xl'
            }`}
          >
            <div
              className={`flex items-center p-1 rounded-2xl border ${
                isLight ? 'bg-slate-100 border-slate-200' : 'bg-[#121630] border-slate-800'
              }`}
            >
              <button
                onClick={() => setSidebarTab('lessons')}
                className={`flex-1 py-2 rounded-xl text-xs font-outfit font-bold transition-all flex items-center justify-center gap-2 cursor-pointer ${
                  sidebarTab === 'lessons'
                    ? 'bg-blue-600 text-white shadow-md shadow-blue-900/40'
                    : isLight
                    ? 'text-slate-600 hover:text-slate-900'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <ListVideo className="w-3.5 h-3.5" />
                <span>Grade de Aulas ({lessons.length})</span>
              </button>

              <button
                onClick={() => setSidebarTab('about')}
                className={`flex-1 py-2 rounded-xl text-xs font-outfit font-bold transition-all flex items-center justify-center gap-2 cursor-pointer ${
                  sidebarTab === 'about'
                    ? 'bg-blue-600 text-white shadow-md shadow-blue-900/40'
                    : isLight
                    ? 'text-slate-600 hover:text-slate-900'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Info className="w-3.5 h-3.5" />
                <span>Sobre o Curso</span>
              </button>
            </div>

            {/* Conteúdo da Aba Selecionada */}
            {sidebarTab === 'lessons' ? (
              <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
                {lessons.length === 0 ? (
                  <div
                    className={`p-6 text-center text-xs space-y-2 ${
                      isLight ? 'text-slate-500' : 'text-slate-400'
                    }`}
                  >
                    <ListVideo className="w-8 h-8 text-slate-400 mx-auto" />
                    <p>Nenhuma aula cadastrada ainda para este curso.</p>
                  </div>
                ) : (
                  lessons.map((lesson, idx) => {
                    const isActive = lesson.id === activeLesson?.id;
                    return (
                      <div
                        key={lesson.id}
                        onClick={() => handleSelectLesson(lesson.id)}
                        className={`p-3.5 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 group ${
                          isActive
                            ? isLight
                              ? 'bg-blue-50/90 border-blue-500 shadow-md ring-1 ring-blue-400/50'
                              : 'bg-gradient-to-r from-blue-600/25 to-indigo-600/20 border-blue-500 shadow-lg shadow-blue-950/40 ring-1 ring-blue-500/50'
                            : isLight
                            ? 'bg-slate-50/80 hover:bg-slate-100/90 border-slate-200'
                            : 'bg-[#1E2548]/50 hover:bg-[#1E2548] border-slate-700/60'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {/* Indicador de Status com Auditoria */}
                          {isAdmin ? (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleComplete(lesson.id, true);
                              }}
                              className={`shrink-0 cursor-pointer transition-colors p-0.5 ${
                                isLight
                                  ? 'text-slate-400 hover:text-emerald-600'
                                  : 'text-slate-400 hover:text-emerald-400'
                              }`}
                              title={lesson.isCompleted ? 'Concluída (Admin: clique para desmarcar)' : 'Admin: Liberar conclusão imediata'}
                            >
                              {lesson.isCompleted ? (
                                <CheckCircle2
                                  className={`w-5 h-5 stroke-[2.5] ${
                                    isLight ? 'text-emerald-600 fill-emerald-100' : 'text-emerald-400 fill-emerald-400/20'
                                  }`}
                                />
                              ) : (
                                <Circle className="w-5 h-5 text-amber-500/70 hover:text-emerald-500" />
                              )}
                            </button>
                          ) : (
                            <div
                              className={`shrink-0 p-0.5 flex items-center justify-center ${
                                lesson.isCompleted
                                  ? isLight
                                    ? 'text-emerald-600'
                                    : 'text-emerald-400'
                                  : isActive
                                  ? 'text-blue-500'
                                  : 'text-slate-400'
                              }`}
                              title={
                                lesson.isCompleted
                                  ? 'Aula Concluída e Auditada ✓'
                                  : isActive
                                  ? 'Aula em Andamento'
                                  : 'Aula Pendente (Requer visualização no player)'
                              }
                            >
                              {lesson.isCompleted ? (
                                <CheckCircle2
                                  className={`w-5 h-5 stroke-[2.5] ${
                                    isLight ? 'text-emerald-600 fill-emerald-100' : 'text-emerald-400 fill-emerald-400/20'
                                  }`}
                                />
                              ) : isActive ? (
                                <div className="w-5 h-5 rounded-full border-2 border-blue-500 flex items-center justify-center">
                                  <span className="w-2 h-2 rounded-full bg-blue-500 animate-ping" />
                                </div>
                              ) : (
                                <Lock className="w-4 h-4 text-slate-400/70" />
                              )}
                            </div>
                          )}

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`text-[10px] font-mono font-bold ${
                                  isLight ? 'text-slate-500' : 'text-slate-400'
                                }`}
                              >
                                {idx + 1}.
                              </span>
                              <p
                                className={`font-outfit text-xs font-bold truncate ${
                                  isActive
                                    ? isLight
                                      ? 'text-blue-900 font-extrabold'
                                      : 'text-white'
                                    : lesson.isCompleted
                                    ? isLight
                                      ? 'text-slate-500'
                                      : 'text-slate-300'
                                    : isLight
                                    ? 'text-slate-800'
                                    : 'text-slate-100'
                                }`}
                              >
                                {lesson.title}
                              </p>
                            </div>

                            <div
                              className={`flex items-center gap-2 mt-1 text-[10px] ${
                                isLight ? 'text-slate-500' : 'text-slate-400'
                              }`}
                            >
                              <span className="flex items-center gap-1">
                                <Clock className="w-3 h-3 text-slate-400" />
                                <span>{lesson.durationMinutes}m</span>
                              </span>
                              <span>•</span>
                              <span className="uppercase text-[9px] font-mono">
                                {lesson.videoType === 'google_drive' ? 'Drive' : 'YouTube'}
                              </span>
                              {lesson.complementaryBookId && (
                                <>
                                  <span>•</span>
                                  <span
                                    className={`inline-flex items-center gap-0.5 font-semibold ${
                                      isLight ? 'text-emerald-600' : 'text-emerald-400'
                                    }`}
                                    title="Possui livro complementar da biblioteca"
                                  >
                                    <BookOpen className="w-2.5 h-2.5" />
                                  </span>
                                </>
                              )}
                              {lesson.referenceLinks && lesson.referenceLinks.length > 0 && (
                                <>
                                  <span>•</span>
                                  <span
                                    className={`inline-flex items-center gap-0.5 font-semibold ${
                                      isLight ? 'text-indigo-600' : 'text-indigo-400'
                                    }`}
                                    title={`${lesson.referenceLinks.length} link(s) de referência`}
                                  >
                                    <LinkIcon className="w-2.5 h-2.5" />
                                    <span>{lesson.referenceLinks.length}</span>
                                  </span>
                                </>
                              )}
                              {isActive && (
                                <>
                                  <span>•</span>
                                  <span
                                    className={`font-bold font-outfit flex items-center gap-1 ${
                                      isLight ? 'text-blue-600' : 'text-blue-400'
                                    }`}
                                  >
                                    <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />
                                    Tocando agora
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Indicador de reprodução ou play hover */}
                        <div className="shrink-0">
                          {isActive ? (
                            <span className="p-1.5 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-md shadow-blue-900/40">
                              <Play className="w-3.5 h-3.5 fill-white" />
                            </span>
                          ) : (
                            <span
                              className={`p-1.5 rounded-xl transition-all flex items-center justify-center ${
                                isLight
                                  ? 'text-slate-400 group-hover:text-blue-600 group-hover:bg-blue-50'
                                  : 'text-slate-500 group-hover:text-white group-hover:bg-slate-700/60'
                              }`}
                            >
                              <Play className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            ) : (
              /* Aba Sobre o Curso */
              <div
                className={`space-y-4 p-2 text-xs font-sans max-h-[460px] overflow-y-auto ${
                  isLight ? 'text-slate-600' : 'text-slate-300'
                }`}
              >
                <div className="space-y-1">
                  <h4
                    className={`font-outfit font-bold text-xs uppercase tracking-wider ${
                      isLight ? 'text-blue-700' : 'text-blue-400'
                    }`}
                  >
                    Visão & Objetivo
                  </h4>
                  <p className="leading-relaxed">
                    {currentTraining.description}
                  </p>
                </div>

                <div
                  className={`p-3 rounded-2xl border space-y-2 ${
                    isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#1E2548]/50 border-slate-700/60'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <GraduationCap className={`w-4 h-4 ${isLight ? 'text-emerald-600' : 'text-emerald-400'}`} />
                    <h5
                      className={`font-outfit font-bold text-xs ${
                        isLight ? 'text-slate-900' : 'text-white'
                      }`}
                    >
                      Certificação Digital Oficial
                    </h5>
                  </div>
                  <p
                    className={`text-[11px] leading-relaxed ${
                      isLight ? 'text-slate-600' : 'text-slate-400'
                    }`}
                  >
                    Ao completar 100% de todas as aulas em vídeo, seu certificado oficial da Igreja Presbiteriana Renovada é emitido imediatamente, contendo código hash antifraude para validação pastoral.
                  </p>
                </div>

                {courseBooks.length > 0 && (
                  <div
                    className={`p-3 rounded-2xl border space-y-2.5 ${
                      isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#1E2548]/50 border-slate-700/60'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <BookOpen className={`w-4 h-4 ${isLight ? 'text-emerald-600' : 'text-emerald-400'}`} />
                      <h5
                        className={`font-outfit font-bold text-xs ${
                          isLight ? 'text-slate-900' : 'text-white'
                        }`}
                      >
                        {courseBooks.length === 1 ? 'Leitura Recomendada' : 'Leituras Recomendadas nas Aulas'}
                      </h5>
                    </div>
                    <div className="space-y-2">
                      {courseBooks.map((book) => (
                        <div key={book.id} className="space-y-1.5">
                          <p
                            className={`text-[11px] leading-relaxed ${
                              isLight ? 'text-slate-600' : 'text-slate-400'
                            }`}
                          >
                            <strong>{book.titlePt}</strong>, de {book.author}.
                          </p>
                          <button
                            onClick={() => onOpenBook(book.id)}
                            className={`w-full py-1.5 rounded-xl font-bold font-outfit text-[11px] border transition-colors cursor-pointer ${
                              isLight
                                ? 'bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-200'
                                : 'bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border-blue-500/30'
                            }`}
                          >
                            Acessar Livro na Biblioteca
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 3. Modal de Celebração de Emissão do Certificado */}
      {issuedCert && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-fade-in">
          <div className="max-w-md w-full rounded-3xl bg-gradient-to-b from-[#171B38] to-[#0F1224] border-2 border-emerald-500 p-6 sm:p-8 shadow-2xl text-center space-y-5">
            <div className="w-20 h-20 mx-auto rounded-full bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center shadow-lg shadow-emerald-950/60">
              <Award className="w-10 h-10 text-emerald-400" />
            </div>

            <div className="space-y-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold font-outfit uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                <Sparkles className="w-3.5 h-3.5" /> Treinamento Concluído!
              </span>
              <h3 className="text-xl sm:text-2xl font-extrabold font-outfit text-white tracking-tight">
                {currentTraining.title}
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed font-sans">
                Parabéns! Você assistiu e concluiu todas as aulas deste treinamento. Seu <strong>Certificado Oficial</strong> já foi registrado e emitido em seu perfil.
              </p>
            </div>

            <div className="p-3 rounded-2xl bg-slate-900/80 border border-slate-700/80 text-[11px] font-mono text-slate-400">
              Código de Validação: <strong className="text-emerald-400">{issuedCert.validationCode}</strong>
            </div>

            <div className="pt-2 flex flex-col sm:flex-row gap-3">
              <button
                onClick={() => {
                  setIssuedCert(null);
                  onOpenCertificates();
                }}
                className="flex-1 py-3 px-4 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold font-outfit text-xs shadow-lg shadow-emerald-950/60 cursor-pointer"
              >
                Visualizar Meu Certificado
              </button>
              <button
                onClick={() => setIssuedCert(null)}
                className="py-3 px-4 rounded-2xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold font-outfit text-xs border border-slate-700 cursor-pointer"
              >
                Continuar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
