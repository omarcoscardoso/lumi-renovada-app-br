export const GOOGLE_DRIVE_FILE_ID_PATTERN = /^[a-zA-Z0-9_-]{10,100}$/;

/**
 * Cloud Run enforces a 32 MiB HTTP/1.1 response size limit.
 * Capping every Range request to 4 MiB keeps every 206 Partial Content chunk
 * well under that limit while allowing fast startup and instant seeking.
 */
export const MAX_STREAM_CHUNK_BYTES = 4 * 1024 * 1024;

export function clampRangeHeader(
  rangeHeader?: string,
  maxChunkBytes: number = MAX_STREAM_CHUNK_BYTES
): string {
  const safeChunk = Math.max(1024, Math.floor(maxChunkBytes));
  if (!rangeHeader || !rangeHeader.trim()) {
    return `bytes=0-${safeChunk - 1}`;
  }

  const trimmed = rangeHeader.trim();

  // Suffix range: bytes=-5000
  const suffixMatch = trimmed.match(/^bytes=-(\d+)$/i);
  if (suffixMatch) {
    const suffix = Number(suffixMatch[1]);
    if (Number.isFinite(suffix) && suffix > 0) {
      return `bytes=-${Math.min(suffix, safeChunk)}`;
    }
    return `bytes=0-${safeChunk - 1}`;
  }

  // Standard range: bytes=START- or bytes=START-END
  const rangeMatch = trimmed.match(/^bytes=(\d+)-(\d*)$/i);
  if (rangeMatch) {
    const start = Number(rangeMatch[1]);
    const rawEnd = rangeMatch[2] ? Number(rangeMatch[2]) : null;
    if (!Number.isFinite(start) || start < 0) {
      return `bytes=0-${safeChunk - 1}`;
    }
    const maxEnd = start + safeChunk - 1;
    if (rawEnd === null || !Number.isFinite(rawEnd)) {
      return `bytes=${start}-${maxEnd}`;
    }
    if (rawEnd < start) {
      return `bytes=${start}-${maxEnd}`;
    }
    return `bytes=${start}-${Math.min(rawEnd, maxEnd)}`;
  }

  return `bytes=0-${safeChunk - 1}`;
}

const ALLOWED_DRIVE_HOSTS = new Set([
  'drive.usercontent.google.com',
  'drive.google.com',
  'docs.google.com',
]);

export interface DriveStreamFetchResult {
  ok: true;
  status: number;
  contentType: string;
  contentLength: string | null;
  contentRange: string | null;
  acceptRanges: string;
  body: ReadableStream<Uint8Array> | null;
}

export interface DriveStreamFetchError {
  ok: false;
  status: number;
  error: string;
  fallbackToEmbed: boolean;
}

export type DriveStreamResult = DriveStreamFetchResult | DriveStreamFetchError;

export function isValidGoogleDriveFileId(fileId: string): boolean {
  return typeof fileId === 'string' && GOOGLE_DRIVE_FILE_ID_PATTERN.test(fileId);
}

/**
 * Extracts a safe confirmation download URL from Google Drive's virus-scan
 * interstitial HTML page, strictly validating the target hostname to prevent SSRF.
 */
export function extractDriveConfirmUrl(html: string, fallbackFileId: string): string | null {
  if (!html) return null;

  // Match form action + hidden inputs used by drive.usercontent.google.com
  const actionMatch = html.match(/action="(https:\/\/[^"]+)"/i);
  const confirmMatch = html.match(/name="confirm"\s+value="([^"]+)"/i);
  const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/i);
  const idMatch = html.match(/name="id"\s+value="([^"]+)"/i);

  if (actionMatch?.[1]) {
    try {
      const parsed = new URL(actionMatch[1].replace(/&amp;/g, '&'));
      if (!ALLOWED_DRIVE_HOSTS.has(parsed.hostname)) {
        return null;
      }
      parsed.searchParams.set('id', idMatch?.[1] || fallbackFileId);
      parsed.searchParams.set('export', 'download');
      if (confirmMatch?.[1]) {
        parsed.searchParams.set('confirm', confirmMatch[1]);
      } else {
        parsed.searchParams.set('confirm', 't');
      }
      if (uuidMatch?.[1]) {
        parsed.searchParams.set('uuid', uuidMatch[1]);
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }

  return null;
}

export class GoogleDriveStreamService {
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  async openStream(params: {
    fileId: string;
    rangeHeader?: string;
    method?: 'GET' | 'HEAD';
    signal?: AbortSignal;
  }): Promise<DriveStreamResult> {
    const { fileId, rangeHeader, method = 'GET', signal } = params;

    if (!isValidGoogleDriveFileId(fileId)) {
      return {
        ok: false,
        status: 400,
        error: 'ID de arquivo do Google Drive inválido.',
        fallbackToEmbed: false,
      };
    }

    const initialUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (compatible; LumiLMSStream/1.0)',
    };
    if (method === 'GET') {
      headers['Range'] = clampRangeHeader(rangeHeader);
    } else if (rangeHeader && /^bytes=\d*-\d*(,\s*\d*-\d*)*$/i.test(rangeHeader.trim())) {
      headers['Range'] = rangeHeader.trim();
    }

    try {
      let response = await this.fetchImpl(initialUrl, {
        method,
        headers,
        redirect: 'follow',
        signal,
      });

      const initialContentType = (response.headers.get('content-type') || '').toLowerCase();

      // If Google Drive returned an HTML virus-scan interstitial, try extracting the confirm URL once
      if (response.ok && initialContentType.includes('text/html') && method === 'GET') {
        const html = await response.text();
        const confirmUrl = extractDriveConfirmUrl(html, fileId);
        if (confirmUrl) {
          response = await this.fetchImpl(confirmUrl, {
            method,
            headers,
            redirect: 'follow',
            signal,
          });
        } else {
          return {
            ok: false,
            status: 422,
            error: 'O Google Drive não disponibilizou stream direto para este vídeo.',
            fallbackToEmbed: true,
          };
        }
      }

      if (!response.ok && response.status !== 206) {
        await response.body?.cancel().catch(() => undefined);
        return {
          ok: false,
          status: response.status === 416 ? 416 : 502,
          error: 'Não foi possível carregar o vídeo diretamente do Google Drive.',
          fallbackToEmbed: response.status !== 416,
        };
      }

      const rawContentType = (response.headers.get('content-type') || '').toLowerCase();
      if (rawContentType.includes('text/html') || rawContentType.includes('application/json')) {
        await response.body?.cancel().catch(() => undefined);
        return {
          ok: false,
          status: 422,
          error: 'O arquivo do Google Drive requer reprodução via player incorporado.',
          fallbackToEmbed: true,
        };
      }

      const normalizedContentType =
        !rawContentType || rawContentType.startsWith('application/octet-stream')
          ? 'video/mp4'
          : rawContentType.split(';')[0].trim();

      return {
        ok: true,
        status: response.status === 206 ? 206 : 200,
        contentType: normalizedContentType,
        contentLength: response.headers.get('content-length'),
        contentRange: response.headers.get('content-range'),
        acceptRanges: response.headers.get('accept-ranges') || 'bytes',
        body: response.body,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return {
          ok: false,
          status: 499,
          error: 'Stream cancelado pelo cliente.',
          fallbackToEmbed: false,
        };
      }
      return {
        ok: false,
        status: 502,
        error: 'Erro de conexão ao buscar vídeo no Google Drive.',
        fallbackToEmbed: true,
      };
    }
  }
}
