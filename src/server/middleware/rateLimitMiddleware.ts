import rateLimit from 'express-rate-limit';

/**
 * Middleware de limitação de taxa (Rate Limiting) para rotas sensíveis de autenticação.
 * Previne ataques de força bruta, credential stuffing e abuso de endpoints de login e cadastro.
 */
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // Janela de 15 minutos
  limit: process.env.NODE_ENV === 'test' ? 1000 : 30, // 30 tentativas por IP a cada 15 min em dev/prod
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'Muitas tentativas de autenticação a partir deste endereço IP. Por favor, tente novamente em alguns minutos.',
  },
  skip: () => process.env.NODE_ENV === 'test',
});

/**
 * Middleware de limitação de taxa para rotas de IA (Gemini) e processamento pesado de PDF.
 * Previne abuso de cota/faturamento da API Gemini e DoS por consumo de CPU/memória.
 */
export const aiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // Janela de 15 minutos
  limit: process.env.NODE_ENV === 'test' ? 1000 : 25, // 25 chamadas de IA a cada 15 min
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'Limite de solicitações de IA atingido. Por favor, aguarde alguns minutos antes de tentar novamente.',
  },
  skip: () => process.env.NODE_ENV === 'test',
});
