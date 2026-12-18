import { describe, it, expect, afterEach } from 'vitest';
import {
  AUTOPLAY_COUNTDOWN_SECONDS,
  AUTOPLAY_STORAGE_KEY,
  getNextLesson,
  getStoredAutoplayPreference,
  hasLessonReachedFullWatch,
  setStoredAutoplayPreference,
  shouldCountDwellTime,
  shouldStartAutoplayCountdown,
  shouldTriggerAutoComplete,
} from '../src/utils/lessonAutoplay';
import { getEmbedVideoUrl } from '../src/utils/videoEmbed';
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
});
