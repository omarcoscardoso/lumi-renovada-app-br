/**
 * Builds the canonical deep-link URL to open a specific training course directly.
 */
export function getTrainingShareUrl(trainingId: string, origin?: string): string {
  const baseOrigin =
    origin !== undefined
      ? origin.replace(/\/+$/, '')
      : typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin.replace(/\/+$/, '')
      : '';

  const safeId = encodeURIComponent(String(trainingId || '').trim());
  if (!safeId) {
    return `${baseOrigin}/treinamentos`;
  }
  return `${baseOrigin}/treinamentos/${safeId}`;
}

/**
 * Extracts and decodes the training ID from a `/treinamentos/:id` pathname.
 */
export function extractTrainingIdFromPath(pathname: string): string | null {
  if (!pathname || !pathname.startsWith('/treinamentos/')) return null;
  const rawSegment = pathname
    .slice('/treinamentos/'.length)
    .split('/')[0]
    .trim();
  if (!rawSegment) return null;
  try {
    return decodeURIComponent(rawSegment).trim() || null;
  } catch {
    return rawSegment;
  }
}
