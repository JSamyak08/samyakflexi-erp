import { resolveReadableUrl, resolveThumbnailUrl } from '../services/supabaseStorageService.js';

export function isStoredStorageObject(src) {
  return Boolean(src && String(src).includes('/storage/v1/object/'));
}

export async function loadStorageImageUrl(
  source,
  variant = 'thumb',
  { resolveThumb = resolveThumbnailUrl, resolveOrig = resolveReadableUrl } = {}
) {
  if (!isStoredStorageObject(source)) return source || '';
  return variant === 'original' ? resolveOrig(source) : resolveThumb(source);
}

/**
 * Fallback helper invoked when <img onError> fires.
 * Falls back from thumbnail to original at most once per source; subsequent errors return ''.
 */
export async function resolveStorageImageFallback({
  source,
  variant = 'thumb',
  currentUrl = '',
  fallbackTried = false,
  markFallbackTried,
  resolveOrig = resolveReadableUrl
} = {}) {
  if (!isStoredStorageObject(source) || variant === 'original' || fallbackTried) {
    markFallbackTried?.();
    return '';
  }
  markFallbackTried?.();
  try {
    const fallbackUrl = await resolveOrig(source);
    if (!fallbackUrl || fallbackUrl === currentUrl || fallbackUrl === source) {
      return '';
    }
    return fallbackUrl;
  } catch {
    return '';
  }
}
