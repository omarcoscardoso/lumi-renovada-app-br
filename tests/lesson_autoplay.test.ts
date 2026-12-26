import { describe, it, expect, afterEach } from 'vitest';
import {
  AUTOPLAY_COUNTDOWN_SECONDS,
  AUTOPLAY_STORAGE_KEY,
  advanceNativeVideoWatchTick,
  getNextLesson,
  getStoredAutoplayPreference,
  hasLessonReachedFullWatch,
  setStoredAutoplayPreference,
  shouldCountDwellTime,
  shouldStartAutoplayCountdown,
  shouldTriggerAutoComplete,
  shouldUnlockOnNativeVideoEnded,
} from '../src/utils/lessonAutoplay';
import {
  extractGoogleDriveFileId,
  getEmbedVideoUrl,
  getGoogleDriveStreamUrl,
} from '../src/utils/videoEmbed';
import { TrainingLesson } from '../src/types/training';

const mockLessons: TrainingLesson[] = [
  {
    id: 'lesson-1',
    trainingId: 'trn-1',
    title: 'Aula 1: Introdução',
    videoType: 'youtube',
    videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    durationMinutes: 10,
    orderIndex: 1,
    isCompleted: false,
  },
  {
    id: 'lesson-2',
    trainingId: 'trn-1',
    title: 'Aula 2: Desenvolvimento',
    videoType: 'youtube',
    videoUrl: 'https://www.youtube.com/watch?v=9bZkp7q19f0',
    durationMinutes: 15,
    orderIndex: 2,
    isCompleted: false,
  },
  {
    id: 'lesson-3',
    trainingId: 'trn-1',
    title: 'Aula 3: Conclusão',
    videoType: 'google_drive',
    videoUrl: 'https://drive.google.com/file/d/abc123/view',
    durationMinutes: 12,
    orderIndex: 3,
    isCompleted: false,
  },
];

describe('Autoplay de Aulas (LmsTrainingPlayer)', () => {
  afterEach(() => {
    delete (globalThis as any).window;
  });

  it('deve configurar o contador regressivo padrão para 5 segundos', () => {
    expect(AUTOPLAY_COUNTDOWN_SECONDS).toBe(5);
  });

  it('deve retornar a próxima aula corretamente e null na última aula', () => {
    expect(getNextLesson(mockLessons, 'lesson-1')?.id).toBe('lesson-2');
    expect(getNextLesson(mockLessons, 'lesson-2')?.id).toBe('lesson-3');
    expect(getNextLesson(mockLessons, 'lesson-3')).toBeNull();
    expect(getNextLesson(mockLessons, 'inexistente')).toBeNull();
    expect(getNextLesson([], 'lesson-1')).toBeNull();
  });

  it('deve disparar conclusão automática apenas ao atingir 100% com autoplay ativo e aula ainda não concluída', () => {
    expect(
      shouldTriggerAutoComplete({
        watchPercent: 100,
        isCompleted: false,
        autoplayEnabled: true,
        alreadyTriggered: false,
      })
    ).toBe(true);

    // Abaixo de 100% não conclui automaticamente
    expect(
      shouldTriggerAutoComplete({
        watchPercent: 99,
        isCompleted: false,
        autoplayEnabled: true,
        alreadyTriggered: false,
      })
    ).toBe(false);

    // Aula já concluída não dispara toggle novamente (evita desmarcar)
    expect(
      shouldTriggerAutoComplete({
        watchPercent: 100,
        isCompleted: true,
        autoplayEnabled: true,
        alreadyTriggered: false,
      })
    ).toBe(false);

    // Já disparado na sessão atual não dispara duplicado
    expect(
      shouldTriggerAutoComplete({
        watchPercent: 100,
        isCompleted: false,
        autoplayEnabled: true,
        alreadyTriggered: true,
      })
    ).toBe(false);

    // Autoplay desativado não dispara conclusão automática
    expect(
      shouldTriggerAutoComplete({
        watchPercent: 100,
        isCompleted: false,
        autoplayEnabled: false,
        alreadyTriggered: false,
      })
    ).toBe(false);
  });

  it('deve iniciar o contador regressivo apenas quando houver próxima aula, 100% atingido e autoplay ativo', () => {
    expect(
      shouldStartAutoplayCountdown({
        autoplayEnabled: true,
        reachedFullWatch: true,
        nextLesson: mockLessons[1],
      })
    ).toBe(true);

    expect(
      shouldStartAutoplayCountdown({
        autoplayEnabled: true,
        reachedFullWatch: true,
        nextLesson: null,
      })
    ).toBe(false);

    expect(
      shouldStartAutoplayCountdown({
        autoplayEnabled: false,
        reachedFullWatch: true,
        nextLesson: mockLessons[1],
      })
    ).toBe(false);

    expect(
      shouldStartAutoplayCountdown({
        autoplayEnabled: true,
        reachedFullWatch: false,
        nextLesson: mockLessons[1],
      })
    ).toBe(false);
  });

  it('deve persistir e recuperar a preferência de autoplay no localStorage com padrão true', () => {
    // Sem window (SSR/Node), padrão é true
    expect(getStoredAutoplayPreference()).toBe(true);

    const store = new Map<string, string>();
    (globalThis as any).window = {
      localStorage: {
        getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
        setItem: (key: string, value: string) => store.set(key, value),
      },
    };

    expect(getStoredAutoplayPreference()).toBe(true);

    setStoredAutoplayPreference(false);
    expect(store.get(AUTOPLAY_STORAGE_KEY)).toBe('false');
    expect(getStoredAutoplayPreference()).toBe(false);

    setStoredAutoplayPreference(true);
    expect(store.get(AUTOPLAY_STORAGE_KEY)).toBe('true');
    expect(getStoredAutoplayPreference()).toBe(true);
  });

  it('deve validar que o sinal de 100% pertence estritamente à aula ativa (evita vazar conclusão para a próxima aula)', () => {
    expect(hasLessonReachedFullWatch('lesson-1', 'lesson-1')).toBe(true);
    expect(hasLessonReachedFullWatch('lesson-1', 'lesson-2')).toBe(false);
    expect(hasLessonReachedFullWatch(null, 'lesson-2')).toBe(false);
    expect(hasLessonReachedFullWatch('lesson-1', null)).toBe(false);
  });

  it('deve aguardar o play em vídeos do Google Drive antes de iniciar a contagem de auditoria', () => {
    // Antes de dar play: não conta
    expect(
      shouldCountDwellTime({
        requiresPlayInteraction: true,
        hasStartedPlayback: false,
        isDocumentHidden: false,
      })
    ).toBe(false);

    // Após dar play com aba visível: conta normalmente
    expect(
      shouldCountDwellTime({
        requiresPlayInteraction: true,
        hasStartedPlayback: true,
        isDocumentHidden: false,
      })
    ).toBe(true);

    // Após dar play, mas aba em segundo plano: pausa contagem
    expect(
      shouldCountDwellTime({
        requiresPlayInteraction: true,
        hasStartedPlayback: true,
        isDocumentHidden: true,
      })
    ).toBe(false);

    // Aula sem vídeo embarcado (não exige play): conta quando aba visível
    expect(
      shouldCountDwellTime({
        requiresPlayInteraction: false,
        hasStartedPlayback: false,
        isDocumentHidden: false,
      })
    ).toBe(true);
  });

  it('deve adicionar autoplay=1 na URL de embed do YouTube somente quando solicitado', () => {
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

    const defaultEmbed = getEmbedVideoUrl(url, 'youtube');
    expect(defaultEmbed).not.toContain('autoplay=1');

    const autoplayEmbed = getEmbedVideoUrl(url, 'youtube', { autoplay: true });
    expect(autoplayEmbed).toContain('/embed/dQw4w9WgXcQ');
    expect(autoplayEmbed).toContain('autoplay=1');
  });

  it('deve pausar imediatamente a auditoria do vídeo nativo quando o vídeo estiver pausado ou aba oculta', () => {
    const pausedTick = advanceNativeVideoWatchTick({
      currentTime: 30,
      duration: 100,
      watchedSeconds: 30,
      isPlaying: false,
      isDocumentHidden: false,
    });
    expect(pausedTick.shouldAdvance).toBe(false);
    expect(pausedTick.nextWatchedSeconds).toBe(30);

    const hiddenTick = advanceNativeVideoWatchTick({
      currentTime: 30,
      duration: 100,
      watchedSeconds: 30,
      isPlaying: true,
      isDocumentHidden: true,
    });
    expect(hiddenTick.shouldAdvance).toBe(false);
    expect(hiddenTick.nextWatchedSeconds).toBe(30);

    const playingTick = advanceNativeVideoWatchTick({
      currentTime: 31,
      duration: 100,
      watchedSeconds: 30,
      isPlaying: true,
      isDocumentHidden: false,
    });
    expect(playingTick.shouldAdvance).toBe(true);
    expect(playingTick.nextWatchedSeconds).toBe(31);
    expect(playingTick.effectivePct).toBe(31);
    expect(playingTick.shouldUnlock).toBe(false);
  });

  it('deve aplicar anti-scrubbing na auditoria do vídeo nativo e liberar somente após 80% assistidos', () => {
    // Usuário adiantou para 95s tendo assistido apenas 10s
    const scrubbed = advanceNativeVideoWatchTick({
      currentTime: 95,
      duration: 100,
      watchedSeconds: 10,
      isPlaying: true,
      isDocumentHidden: false,
    });
    expect(scrubbed.effectivePct).toBe(11);
    expect(scrubbed.shouldUnlock).toBe(false);
    expect(shouldUnlockOnNativeVideoEnded({ duration: 100, watchedSeconds: 11 })).toBe(false);

    // Usuário assistiu realmente 80s de 100s
    const unlocked = advanceNativeVideoWatchTick({
      currentTime: 80,
      duration: 100,
      watchedSeconds: 79,
      isPlaying: true,
      isDocumentHidden: false,
    });
    expect(unlocked.effectivePct).toBe(80);
    expect(unlocked.shouldUnlock).toBe(true);
    expect(unlocked.reachedFullWatch).toBe(false);

    // Usuário atingiu 100%
    const full = advanceNativeVideoWatchTick({
      currentTime: 100,
      duration: 100,
      watchedSeconds: 99,
      isPlaying: true,
      isDocumentHidden: false,
    });
    expect(full.effectivePct).toBe(100);
    expect(full.reachedFullWatch).toBe(true);
    expect(shouldUnlockOnNativeVideoEnded({ duration: 100, watchedSeconds: 80 })).toBe(true);
  });

  it('deve manter sincronia 1:1 com o vídeo via delta de onTimeUpdate mesmo com pausas/buffering e ignorar saltos', () => {
    const duration = 60;
    let watched = 0;
    let prevTime = 0;
    let maxPct = 0;

    // Simula reprodução contínua de 0s a 60s em eventos de 0.25s (4Hz)
    for (let t = 0.25; t <= duration; t += 0.25) {
      const tick = advanceNativeVideoWatchTick({
        currentTime: t,
        previousTime: prevTime,
        duration,
        watchedSeconds: watched,
        isPlaying: true,
        isDocumentHidden: false,
      });
      watched = tick.nextWatchedSeconds;
      prevTime = tick.nextPreviousTime;
      maxPct = Math.max(maxPct, tick.effectivePct);

      if (t === 30) {
        expect(maxPct).toBe(50);
      }
      if (t === 48) {
        expect(maxPct).toBe(80);
        expect(tick.shouldUnlock).toBe(true);
      }
    }

    expect(watched).toBeCloseTo(60, 2);
    expect(maxPct).toBe(100);

    // Simula salto (scrubbing) de 5s direto para 55s: delta de 50s é ignorado
    const scrubTick = advanceNativeVideoWatchTick({
      currentTime: 55,
      previousTime: 5,
      duration,
      watchedSeconds: 5,
      isPlaying: true,
      isDocumentHidden: false,
    });
    expect(scrubTick.nextWatchedSeconds).toBe(5);
    expect(scrubTick.effectivePct).toBe(8);
    expect(scrubTick.shouldUnlock).toBe(false);
  });

  it('deve extrair corretamente o fileId e gerar URL de stream do Google Drive', () => {
    const fileId = '1A2b3C4d5E6f7G8h9I0jK';
    expect(extractGoogleDriveFileId(`https://drive.google.com/file/d/${fileId}/view?usp=sharing`)).toBe(fileId);
    expect(extractGoogleDriveFileId(`https://drive.google.com/file/d/${fileId}/preview`)).toBe(fileId);
    expect(extractGoogleDriveFileId(`https://drive.google.com/open?id=${fileId}`)).toBe(fileId);
    expect(getGoogleDriveStreamUrl(`https://drive.google.com/file/d/${fileId}/view`)).toBe(
      `/api/trainings/drive-stream/${fileId}`
    );

    // URLs inválidas ou IDs curtos/maliciosos retornam null
    expect(extractGoogleDriveFileId('https://drive.google.com/file/d/short/view')).toBeNull();
    expect(getGoogleDriveStreamUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
  });
});
