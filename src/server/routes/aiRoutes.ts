import { Router } from 'express';
import { GeminiConversionService } from '../services/geminiConversionService';
import { aiRateLimiter } from '../middleware/rateLimitMiddleware';

export function createAiRouter(
  conversionService: GeminiConversionService,
  auth?: {
    requireAuth: (req: any, res: any, next: any) => void;
  }
): Router {
  const router = Router();
  const requireAuth = auth?.requireAuth || ((_req, _res, next) => next());

  // AI Route: Study Assistant & Question Answering (Protegida por autenticação + rate limit)
  router.post('/assistant', requireAuth, aiRateLimiter, async (req, res) => {
    try {
      const { prompt, chapterTitle, contextText, bookTitle, bookAuthor } = req.body;

      if (!prompt || typeof prompt !== 'string') {
        return res.status(400).json({ error: 'Prompt é obrigatório.' });
      }

      const text = await conversionService.askStudyAssistant({
        prompt: prompt.slice(0, 4000),
        chapterTitle,
        contextText: typeof contextText === 'string' ? contextText.slice(0, 20000) : contextText,
        bookTitle,
        bookAuthor,
      });

      return res.json({ text });
    } catch (error: any) {
      if (error?.message === 'GEMINI_KEY_MISSING') {
        return res.status(503).json({
          error: 'Chave do Gemini API não configurada no servidor.',
          fallbackResponse:
            'O serviço de IA aguarda a configuração da chave GEMINI_API_KEY (você pode configurá-la no botão "Subir PDF / IA" ou no arquivo .env).',
        });
      }
      console.error('Erro na API Gemini:', error);
      return res.status(500).json({
        error: 'Falha ao processar solicitação de IA.',
      });
    }
  });

  // AI Route: Gerador de Estudo de Célula (Protegida por autenticação + rate limit)
  router.post('/generate-lesson', requireAuth, aiRateLimiter, async (req, res) => {
    try {
      const { topic, chapterNumber, audience, bookTitle, bookAuthor, chapterSummary } = req.body;

      const lesson = await conversionService.generateCellLesson({
        topic,
        chapterNumber,
        audience,
        bookTitle,
        bookAuthor,
        chapterSummary,
      });

      return res.json({ lesson });
    } catch (error: any) {
      if (error?.message === 'GEMINI_KEY_MISSING') {
        return res.status(503).json({
          error: 'Chave do Gemini API não configurada no servidor.',
        });
      }
      console.error('Erro ao gerar lição:', error);
      return res.status(500).json({ error: 'Erro ao gerar lição.' });
    }
  });

  return router;
}
