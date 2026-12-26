import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import {
  GoogleDriveStreamService,
  MAX_STREAM_CHUNK_BYTES,
  clampRangeHeader,
  extractDriveConfirmUrl,
  isValidGoogleDriveFileId,
} from '../src/server/services/googleDriveStreamService';
import { SqliteTrainingRepository } from '../src/server/repositories/trainingRepository';
import { createTrainingRouter } from '../src/server/routes/trainingRoutes';

describe('Google Drive Video Stream Proxy & Auditoria Real', () => {
  const validFileId = '1AbCdEfGhIjKlMnOpQrStUvWxYz';

  describe('Validação de fileId e anti-SSRF na confirmação de download', () => {
    it('deve validar corretamente IDs de arquivo do Google Drive', () => {
      expect(isValidGoogleDriveFileId(validFileId)).toBe(true);
      expect(isValidGoogleDriveFileId('abc')).toBe(false);
      expect(isValidGoogleDriveFileId('../etc/passwd')).toBe(false);
      expect(isValidGoogleDriveFileId('1234567890?evil=1')).toBe(false);
    });

    it('deve extrair URL de confirmação somente para domínios confiáveis do Google Drive', () => {
      const validHtml = `
        <form action="https://drive.usercontent.google.com/download" method="get">
          <input type="hidden" name="id" value="${validFileId}">
          <input type="hidden" name="confirm" value="t">
          <input type="hidden" name="uuid" value="abc-123">
        </form>
      `;
      const extracted = extractDriveConfirmUrl(validHtml, validFileId);
      expect(extracted).toContain('https://drive.usercontent.google.com/download');
      expect(extracted).toContain(`id=${validFileId}`);
      expect(extracted).toContain('uuid=abc-123');

      const ssrfHtml = `
        <form action="https://evil.example.com/steal" method="get">
          <input type="hidden" name="id" value="${validFileId}">
          <input type="hidden" name="confirm" value="t">
        </form>
      `;
      expect(extractDriveConfirmUrl(ssrfHtml, validFileId)).toBeNull();
    });

    it('deve limitar headers Range abertos ou grandes para respeitar o limite de 32 MiB do Cloud Run', () => {
      // Sem Range: limita ao primeiro chunk (4 MiB)
      expect(clampRangeHeader(undefined)).toBe(`bytes=0-${MAX_STREAM_CHUNK_BYTES - 1}`);

      // Range aberto (bytes=0-): limita a 4 MiB
      expect(clampRangeHeader('bytes=0-')).toBe(`bytes=0-${MAX_STREAM_CHUNK_BYTES - 1}`);
      expect(clampRangeHeader('bytes=5000000-')).toBe(
        `bytes=5000000-${5000000 + MAX_STREAM_CHUNK_BYTES - 1}`
      );

      // Range fechado maior que o limite: corta para 4 MiB
      expect(clampRangeHeader('bytes=0-90000000')).toBe(`bytes=0-${MAX_STREAM_CHUNK_BYTES - 1}`);

      // Range fechado menor que o limite: mantém intacto
      expect(clampRangeHeader('bytes=100-500')).toBe('bytes=100-500');

      // Suffix range (usado para ler átomo moov no final do MP4)
      expect(clampRangeHeader('bytes=-65536')).toBe('bytes=-65536');
      expect(clampRangeHeader('bytes=-99999999')).toBe(`bytes=-${MAX_STREAM_CHUNK_BYTES}`);
    });
  });

  describe('GoogleDriveStreamService', () => {
    it('deve repassar cabeçalho Range e retornar 206 Partial Content com video/mp4', async () => {
      let receivedRange: string | undefined;
      const mockFetch = (async (_url: any, init?: RequestInit) => {
        receivedRange = (init?.headers as Record<string, string>)?.Range;
        return new Response(new Uint8Array([0, 1, 2, 3]), {
          status: 206,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': '4',
            'content-range': 'bytes 0-3/100',
            'accept-ranges': 'bytes',
          },
        });
      }) as typeof fetch;

      const service = new GoogleDriveStreamService(mockFetch);
      const result = await service.openStream({
        fileId: validFileId,
        rangeHeader: 'bytes=0-3',
      });

      expect(receivedRange).toBe('bytes=0-3');
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.status).toBe(206);
        expect(result.contentType).toBe('video/mp4');
        expect(result.contentRange).toBe('bytes 0-3/100');
        expect(result.contentLength).toBe('4');
      }
    });

    it('deve retornar fallbackToEmbed=true quando o Google Drive responder HTML sem link de download', async () => {
      const mockFetch = (async () => {
        return new Response('<html><body>Quota exceeded or login required</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }) as typeof fetch;

      const service = new GoogleDriveStreamService(mockFetch);
      const result = await service.openStream({ fileId: validFileId });

      expect(result.ok).toBe(false);
      if ('fallbackToEmbed' in result) {
        expect(result.status).toBe(422);
        expect(result.fallbackToEmbed).toBe(true);
      }
    });
  });

  describe('Rota Express GET /api/trainings/drive-stream/:fileId', () => {
    let testDbPath: string;
    let repo: SqliteTrainingRepository;
    let server: http.Server;
    let baseUrl: string;

    beforeEach(async () => {
      testDbPath = path.join(
        process.cwd(),
        `test-drive-stream-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.db`
      );
      repo = new SqliteTrainingRepository(testDbPath);
      repo.createTraining({
        id: 'primeiros-passos',
        title: 'Primeiros Passos',
        description: 'Curso introdutório',
        category: 'Discipulado',
        targetAudience: 'Novos convertidos',
        coverImageUrl: 'https://example.com/cover.jpg',
        workloadHours: 1,
        isPublished: true,
        lessons: [
          {
            id: 'aula-1',
            trainingId: 'primeiros-passos',
            title: 'Boas-vindas',
            videoType: 'google_drive',
            videoUrl: `https://drive.google.com/file/d/${validFileId}/view?usp=sharing`,
            durationMinutes: 10,
            orderIndex: 1,
          },
        ],
      });

      const mockFetch = (async () => {
        return new Response(new Uint8Array([10, 20, 30, 40]), {
          status: 206,
          headers: {
            'content-type': 'video/mp4',
            'content-length': '4',
            'content-range': 'bytes 0-3/4',
            'accept-ranges': 'bytes',
          },
        });
      }) as typeof fetch;

      const app = express();
      app.use((req: any, _res, next) => {
        if (req.headers['x-test-user']) {
          req.user = {
            id: String(req.headers['x-test-user']),
            role: req.headers['x-test-role'] === 'admin' ? 'admin' : 'user',
            name: 'Aluno Teste',
          };
        }
        next();
      });

      const auth = {
        requireAuth: (req: any, res: any, next: () => void) => {
          if (!req.user) return res.status(401).json({ error: 'Não autenticado' });
          next();
        },
        requireAdmin: (req: any, res: any, next: () => void) => {
          if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Proibido' });
          next();
        },
      };

      app.use(
        '/api/trainings',
        createTrainingRouter(repo, auth, new GoogleDriveStreamService(mockFetch))
      );

      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          if (addr && typeof addr === 'object') {
            baseUrl = `http://127.0.0.1:${addr.port}`;
          }
          resolve();
        });
      });
    });

    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      for (const suffix of ['', '-wal', '-shm']) {
        const file = `${testDbPath}${suffix}`;
        if (fs.existsSync(file)) fs.unlinkSync(file);
      }
    });

    it('deve exigir autenticação para acessar o stream', async () => {
      const res = await fetch(`${baseUrl}/api/trainings/drive-stream/${validFileId}`);
      expect(res.status).toBe(401);
    });

    it('deve bloquear fileId não vinculado a nenhuma aula para aluno comum (evita open proxy)', async () => {
      const res = await fetch(`${baseUrl}/api/trainings/drive-stream/9ZyXwVuTsRqPoNmLkJiHgFeDc`, {
        headers: { 'x-test-user': 'student-1' },
      });
      expect(res.status).toBe(404);
    });

    it('deve fazer streaming 206 Partial Content para aluno autenticado em aula cadastrada', async () => {
      const res = await fetch(`${baseUrl}/api/trainings/drive-stream/${validFileId}`, {
        headers: {
          'x-test-user': 'student-1',
          Range: 'bytes=0-3',
        },
      });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-type')).toBe('video/mp4');
      expect(res.headers.get('content-range')).toBe('bytes 0-3/4');
      const buf = new Uint8Array(await res.arrayBuffer());
      expect(Array.from(buf)).toEqual([10, 20, 30, 40]);
    });
  });
});
