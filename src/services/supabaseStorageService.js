/**
 * Supabase Cloud Storage Service for Samyak Flexi-ERP
 * Handles uploading and managing artwork, job cards, PDF documents, and roll photos
 * securely in Supabase Storage with public CDN URLs and permanent base64 local fallback.
 */

import { supabase, isSupabaseConfigured } from './supabaseClient';
import { compressImageDataUrl, idbSet } from '../utils/safeStorage';

export const STORAGE_BUCKET = 'erp-files';
export const FALLBACK_BUCKETS = ['erp-files', 'artwork'];
export const SIGNED_URL_CACHE_KEY = 'samyak_signed_url_cache_v1';
export const SIGNED_URL_TTL_SECONDS = 86400;
export const SIGNED_URL_MIN_REMAINING_MS = 3600000;
export const SIGNED_URL_MAX_ENTRIES = 500;
export const ARTWORK_MAX_DIMENSION = 2000;
export const ARTWORK_THUMB_MAX_DIMENSION = 200;

const RASTER_ARTWORK_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const STORAGE_URL_REGEX = /\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/([^?]+)/;

export function isRasterArtworkMime(mimeType) {
  return RASTER_ARTWORK_MIMES.has(String(mimeType || '').split(';')[0].trim().toLowerCase());
}

function mimeToExt(mimeType) {
  const clean = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (clean === 'image/jpeg' || clean === 'image/jpg') return 'jpg';
  if (clean === 'image/webp') return 'webp';
  if (clean === 'image/png') return 'png';
  if (clean === 'image/svg+xml') return 'svg';
  if (clean === 'application/pdf') return 'pdf';
  return 'png';
}

function safeDecodeURIComponent(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseStorageObjectUrl(url) {
  if (!url || typeof url !== 'string' || !url.includes('/storage/v1/object/')) return null;
  const match = url.match(STORAGE_URL_REGEX);
  if (!match) return null;
  return {
    bucket: safeDecodeURIComponent(match[1]),
    path: safeDecodeURIComponent(match[2])
  };
}

export function artworkThumbnailPath(objectPath) {
  if (!objectPath || typeof objectPath !== 'string') return null;
  const clean = objectPath.trim();
  if (!clean || /^artwork\/thumbs\//i.test(clean) || /\.(pdf|svg)$/i.test(clean)) return null;
  const match = clean.match(/^artwork\/([^/]+)$/i);
  if (!match) return null;
  const fileName = match[1];
  const baseName = fileName.replace(/\.[^.]+$/, '');
  if (!baseName) return null;
  return `artwork/thumbs/${baseName}.thumb.webp`;
}

function defaultStorageAdapter() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function buildCacheKey(bucket, path, variant) {
  return `${bucket}|${path}|${variant}`;
}

function pruneSignedUrlCacheMap(map, currentNow) {
  for (const [k, entry] of map.entries()) {
    if (!entry || typeof entry.u !== 'string' || !Number.isFinite(entry.exp) || entry.exp <= currentNow) {
      map.delete(k);
    }
  }
  if (map.size > SIGNED_URL_MAX_ENTRIES) {
    const sorted = Array.from(map.entries()).sort((a, b) => a[1].exp - b[1].exp);
    const excess = map.size - SIGNED_URL_MAX_ENTRIES;
    for (let i = 0; i < excess; i += 1) {
      map.delete(sorted[i][0]);
    }
  }
}

function defaultRenderScaledCanvas(imgSource, width, height, mimeType, quality) {
  return new Promise((resolve) => {
    try {
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
        resolve(null);
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(null);
        return;
      }
      imgSource.draw(ctx, width, height);
      canvas.toBlob(
        (blob) => resolve(blob || null),
        mimeType,
        quality
      );
    } catch {
      resolve(null);
    }
  });
}

async function defaultDecodeRasterImage(blob) {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
      cleanup: () => {
        try { bitmap.close?.(); } catch {}
      }
    };
  }
  if (typeof Image !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = (err) => reject(err || new Error('Image decode failed'));
        el.src = objectUrl;
      });
      return {
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        cleanup: () => {
          try { URL.revokeObjectURL(objectUrl); } catch {}
        }
      };
    } catch (err) {
      try { URL.revokeObjectURL(objectUrl); } catch {}
      throw err;
    }
  }
  return null;
}

export async function resizeArtworkBlob(
  blob,
  contentType,
  {
    maxDimension = ARTWORK_MAX_DIMENSION,
    decodeImage = defaultDecodeRasterImage,
    renderScaled = defaultRenderScaledCanvas
  } = {}
) {
  if (!blob || !isRasterArtworkMime(contentType)) {
    return { blob, contentType, ext: mimeToExt(contentType), resized: false };
  }
  let decoded = null;
  try {
    decoded = await decodeImage(blob);
    const width = Number(decoded?.width) || 0;
    const height = Number(decoded?.height) || 0;
    const longest = Math.max(width, height);
    if (!(longest > maxDimension)) {
      return { blob, contentType, ext: mimeToExt(contentType), resized: false };
    }
    const scale = maxDimension / longest;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const cleanMime = String(contentType || '').split(';')[0].trim().toLowerCase();
    const isJpeg = cleanMime === 'image/jpeg' || cleanMime === 'image/jpg';
    let targetMime = isJpeg ? 'image/jpeg' : 'image/webp';
    let outBlob = await renderScaled(decoded, targetW, targetH, targetMime, 0.85);
    if (!isJpeg && (!outBlob || (outBlob.type && outBlob.type !== 'image/webp'))) {
      const jpegBlob = await renderScaled(decoded, targetW, targetH, 'image/jpeg', 0.85);
      if (jpegBlob) {
        outBlob = jpegBlob;
        targetMime = 'image/jpeg';
      }
    }
    if (!outBlob) {
      return { blob, contentType, ext: mimeToExt(contentType), resized: false };
    }
    const actualMime = outBlob.type || targetMime;
    return {
      blob: outBlob,
      contentType: actualMime,
      ext: mimeToExt(actualMime),
      width: targetW,
      height: targetH,
      resized: true
    };
  } catch {
    return { blob, contentType, ext: mimeToExt(contentType), resized: false };
  } finally {
    decoded?.cleanup?.();
  }
}

export async function createArtworkThumbnailBlob(
  blob,
  contentType,
  {
    maxDimension = ARTWORK_THUMB_MAX_DIMENSION,
    decodeImage = defaultDecodeRasterImage,
    renderScaled = defaultRenderScaledCanvas
  } = {}
) {
  if (!blob || !isRasterArtworkMime(contentType)) return null;
  let decoded = null;
  try {
    decoded = await decodeImage(blob);
    const width = Number(decoded?.width) || 0;
    const height = Number(decoded?.height) || 0;
    const longest = Math.max(width, height);
    if (!longest) return null;
    const scale = longest > maxDimension ? (maxDimension / longest) : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const outBlob = await renderScaled(decoded, targetW, targetH, 'image/webp', 0.75);
    if (!outBlob) return null;
    return {
      blob: outBlob,
      contentType: outBlob.type || 'image/webp',
      width: targetW,
      height: targetH
    };
  } catch {
    return null;
  } finally {
    decoded?.cleanup?.();
  }
}

export function createStorageService({
  getClient = () => supabase,
  isConfigured = isSupabaseConfigured,
  getStorage = defaultStorageAdapter,
  now = () => Date.now(),
  decodeImage = defaultDecodeRasterImage,
  renderScaled = defaultRenderScaledCanvas
} = {}) {
  const signedUrlCache = new Map();
  const inFlightSignedUrls = new Map();
  let cacheLoaded = false;

  const thumbIndexByBucket = new Map();
  const thumbIndexLoaded = new Set();
  const thumbIndexInFlight = new Map();
  const pendingThumbAddsByBucket = new Map();
  const missingBuckets = new Set();

  function ensureCacheLoaded() {
    if (cacheLoaded) return;
    cacheLoaded = true;
    const storage = getStorage();
    const currentNow = now();
    if (!storage || typeof storage.getItem !== 'function') return;
    try {
      const raw = storage.getItem(SIGNED_URL_CACHE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        try { storage.removeItem?.(SIGNED_URL_CACHE_KEY); } catch {}
        return;
      }
      const entries = Object.entries(parsed);
      let dropped = false;
      for (const [k, v] of entries) {
        if (v && typeof v.u === 'string' && Number.isFinite(Number(v.exp)) && Number(v.exp) > currentNow) {
          signedUrlCache.set(k, { u: v.u, exp: Number(v.exp) });
        } else {
          dropped = true;
        }
      }
      const beforeSize = signedUrlCache.size;
      pruneSignedUrlCacheMap(signedUrlCache, currentNow);
      if (dropped || signedUrlCache.size !== beforeSize) {
        persistCache();
      }
    } catch {
      signedUrlCache.clear();
      try { storage.removeItem?.(SIGNED_URL_CACHE_KEY); } catch {}
    }
  }

  function persistCache() {
    const currentNow = now();
    pruneSignedUrlCacheMap(signedUrlCache, currentNow);
    const storage = getStorage();
    if (!storage || typeof storage.setItem !== 'function') return;
    try {
      const serialized = JSON.stringify(Object.fromEntries(signedUrlCache.entries()));
      storage.setItem(SIGNED_URL_CACHE_KEY, serialized);
    } catch {
      // Ignore QuotaExceededError or disabled localStorage; memory Map remains active
    }
  }

  function clearSignedUrlCache() {
    signedUrlCache.clear();
    inFlightSignedUrls.clear();
    thumbIndexByBucket.clear();
    thumbIndexLoaded.clear();
    thumbIndexInFlight.clear();
    pendingThumbAddsByBucket.clear();
    missingBuckets.clear();
    cacheLoaded = false;
    const storage = getStorage();
    try { storage?.removeItem?.(SIGNED_URL_CACHE_KEY); } catch {}
  }

  function getCachedEntry(bucket, path, variant) {
    ensureCacheLoaded();
    const currentNow = now();
    pruneSignedUrlCacheMap(signedUrlCache, currentNow);

    const primaryKey = buildCacheKey(bucket, path, variant);
    const primary = signedUrlCache.get(primaryKey);
    if (primary && primary.exp - currentNow >= SIGNED_URL_MIN_REMAINING_MS) {
      return { signedUrl: primary.u, bucket };
    }
    if (FALLBACK_BUCKETS.includes(bucket)) {
      const fallbackBucket = FALLBACK_BUCKETS.find(b => b !== bucket);
      if (fallbackBucket) {
        const fb = signedUrlCache.get(buildCacheKey(fallbackBucket, path, variant));
        if (fb && fb.exp - currentNow >= SIGNED_URL_MIN_REMAINING_MS) {
          return { signedUrl: fb.u, bucket: fallbackBucket };
        }
      }
    }
    return null;
  }

  async function signWithDedup({ bucket, path, variant, transform = null }) {
    const hit = getCachedEntry(bucket, path, variant);
    if (hit) return hit;

    const pendingKey = buildCacheKey(bucket, path, variant);
    if (inFlightSignedUrls.has(pendingKey)) {
      return inFlightSignedUrls.get(pendingKey);
    }

    const promise = (async () => {
      const client = getClient();
      const signOptions = transform ? { transform } : undefined;
      const runSign = (targetBucket) => {
        const bucketRef = client.storage.from(targetBucket);
        return signOptions
          ? bucketRef.createSignedUrl(path, SIGNED_URL_TTL_SECONDS, signOptions)
          : bucketRef.createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
      };

      let { data, error } = await runSign(bucket);
      let resolvedBucket = bucket;

      // Only when the bucket itself is missing. A failed object must not be replaced
      // by whatever happens to share the path in the other bucket.
      const bucketMissing = Boolean(error) && /not found|bucket/i.test(String(error.message || error));
      if ((!data?.signedUrl) && bucketMissing && FALLBACK_BUCKETS.includes(bucket)) {
        missingBuckets.add(bucket);
        const fallbackBucket = FALLBACK_BUCKETS.find(b => b !== bucket);
        if (fallbackBucket) {
          const fallbackRes = await runSign(fallbackBucket);
          if (fallbackRes.data?.signedUrl) {
            data = fallbackRes.data;
            error = null;
            resolvedBucket = fallbackBucket;
          }
        }
      }

      if (error || !data?.signedUrl) {
        return { signedUrl: null, bucket: resolvedBucket, error };
      }

      const exp = now() + SIGNED_URL_TTL_SECONDS * 1000;
      signedUrlCache.set(buildCacheKey(resolvedBucket, path, variant), { u: data.signedUrl, exp });
      persistCache();
      return { signedUrl: data.signedUrl, bucket: resolvedBucket, error: null };
    })().finally(() => {
      inFlightSignedUrls.delete(pendingKey);
    });

    inFlightSignedUrls.set(pendingKey, promise);
    return promise;
  }

  async function ensureThumbIndex(bucket) {
    if (thumbIndexLoaded.has(bucket)) {
      return thumbIndexByBucket.get(bucket) || new Set();
    }
    if (thumbIndexInFlight.has(bucket)) {
      return thumbIndexInFlight.get(bucket);
    }

    const promise = (async () => {
      const names = new Set();
      let bucketMissing = false;
      try {
        const client = getClient();
        for (let page = 0; page < 20; page += 1) {
          const offset = page * 1000;
          const { data, error } = await client.storage
            .from(bucket)
            .list('artwork/thumbs', { limit: 1000, offset });
          if (error) {
            if (page === 0 && /not found|bucket/i.test(String(error.message || error))) {
              bucketMissing = true;
              missingBuckets.add(bucket);
            }
            break;
          }
          if (!Array.isArray(data) || data.length === 0) break;
          for (const item of data) {
            if (item?.name) names.add(String(item.name));
          }
          if (data.length < 1000) break;
        }
      } catch {
        // List failure keeps any collected names (empty on page 0 -> falls back to transforms)
      } finally {
        const pending = pendingThumbAddsByBucket.get(bucket);
        if (pending) {
          for (const name of pending) {
            names.add(name);
          }
        }
        thumbIndexByBucket.set(bucket, names);
        thumbIndexLoaded.add(bucket);
        thumbIndexInFlight.delete(bucket);
      }
      if (bucketMissing) {
        missingBuckets.add(bucket);
      }
      return names;
    })();

    thumbIndexInFlight.set(bucket, promise);
    return promise;
  }

  function addThumbToIndex(bucket, thumbFileName) {
    if (!bucket || !thumbFileName) return;
    const name = String(thumbFileName);
    let pending = pendingThumbAddsByBucket.get(bucket);
    if (!pending) {
      pending = new Set();
      pendingThumbAddsByBucket.set(bucket, pending);
    }
    pending.add(name);
    const existing = thumbIndexByBucket.get(bucket);
    if (existing) {
      existing.add(name);
    }
  }

  async function resolveReadableUrl(url) {
    if (!url || typeof url !== 'string') return url || '';
    if (!url.includes('/storage/v1/object/')) return url;

    const parsed = parseStorageObjectUrl(url);
    if (!parsed || !isConfigured()) return url;

    const { bucket, path } = parsed;
    const res = await signWithDedup({ bucket, path, variant: 'orig' });
    if (!res?.signedUrl) {
      console.warn('[Storage Service] Failed to create signed URL for:', { bucket, path, error: res?.error });
      return url;
    }
    return res.signedUrl;
  }

  async function resolveThumbnailUrl(url) {
    if (!url || typeof url !== 'string') return url || '';
    if (!url.includes('/storage/v1/object/')) return url;

    const parsed = parseStorageObjectUrl(url);
    if (!parsed || !isConfigured()) return url;

    const { bucket, path } = parsed;
    if (/\.(pdf|svg)$/i.test(path)) {
      return resolveReadableUrl(url);
    }

    try {
      const thumbPath = artworkThumbnailPath(path);
      const thumbName = thumbPath ? thumbPath.split('/').pop() : '';

      if (thumbPath && thumbName) {
        const index = await ensureThumbIndex(bucket);
        if (index.has(thumbName)) {
          const thumbSigned = await signWithDedup({ bucket, path: thumbPath, variant: 'thumb' });
          if (thumbSigned?.signedUrl) return thumbSigned.signedUrl;
        } else if (missingBuckets.has(bucket) && FALLBACK_BUCKETS.includes(bucket)) {
          const fallbackBucket = FALLBACK_BUCKETS.find(b => b !== bucket);
          if (fallbackBucket) {
            const fbIndex = await ensureThumbIndex(fallbackBucket);
            if (fbIndex.has(thumbName)) {
              const fbThumbSigned = await signWithDedup({ bucket: fallbackBucket, path: thumbPath, variant: 'thumb' });
              if (fbThumbSigned?.signedUrl) return fbThumbSigned.signedUrl;
            }
          }
        }
      }

      const transformSigned = await signWithDedup({
        bucket,
        path,
        variant: 'thumb',
        transform: { width: 200, quality: 75, resize: 'contain' }
      });
      if (transformSigned?.signedUrl) {
        if (transformSigned.bucket && transformSigned.bucket !== bucket && thumbPath && thumbName) {
          const fbIndex = await ensureThumbIndex(transformSigned.bucket);
          if (fbIndex.has(thumbName)) {
            const fbThumbSigned = await signWithDedup({
              bucket: transformSigned.bucket,
              path: thumbPath,
              variant: 'thumb'
            });
            if (fbThumbSigned?.signedUrl) return fbThumbSigned.signedUrl;
          }
        }
        return transformSigned.signedUrl;
      }
    } catch (err) {
      console.warn('[Storage Service] Failed to resolve thumbnail URL, falling back to original:', err);
    }

    return resolveReadableUrl(url);
  }

  async function uploadArtworkFile(fileInput, identifier = 'job_art') {
    if (!fileInput) {
      return { success: false, publicUrl: null, filePath: null, error: 'No file provided for upload.' };
    }

    if (!isConfigured()) {
      return {
        success: false,
        publicUrl: null,
        filePath: null,
        isCloud: false,
        error: 'Supabase is not configured. Please provide your Supabase URL & API Key in Supabase Settings.'
      };
    }

    let fileBlob = fileInput;
    let fileExt = 'png';
    let contentType = 'image/png';

    if (typeof fileInput === 'string' && fileInput.startsWith('data:')) {
      fileBlob = dataUrlToBlob(fileInput);
      if (!fileBlob) {
        return { success: false, publicUrl: null, filePath: null, isCloud: false, error: 'Invalid file data provided.' };
      }
      contentType = fileBlob.type || 'image/png';
      if (contentType.includes('jpeg') || contentType.includes('jpg')) fileExt = 'jpg';
      else if (contentType.includes('svg')) fileExt = 'svg';
      else if (contentType.includes('pdf')) fileExt = 'pdf';
      else if (contentType.includes('webp')) fileExt = 'webp';
    } else if (fileInput.name) {
      contentType = fileInput.type || 'image/png';
      const parts = fileInput.name.split('.');
      if (parts.length > 1) {
        fileExt = parts.pop().toLowerCase();
      }
    } else if (fileInput.type) {
      contentType = fileInput.type;
      fileExt = mimeToExt(contentType);
    }

    if (isRasterArtworkMime(contentType)) {
      const resized = await resizeArtworkBlob(fileBlob, contentType, {
        maxDimension: ARTWORK_MAX_DIMENSION,
        decodeImage,
        renderScaled
      });
      if (resized.resized && resized.blob) {
        fileBlob = resized.blob;
        contentType = resized.contentType;
        fileExt = resized.ext;
      }
    }

    const cleanId = String(identifier || 'art').replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').substring(0, 40) || 'art';
    const timestamp = now();
    const uniqueSuffix = Math.random().toString(36).slice(2, 8);
    const filePath = `artwork/${cleanId}_${timestamp}_${uniqueSuffix}.${fileExt}`;

    const client = getClient();

    const tryUpload = async () => {
      let lastErr = null;
      for (const bucket of FALLBACK_BUCKETS) {
        try {
          const { data, error } = await client.storage
            .from(bucket)
            .upload(filePath, fileBlob, {
              cacheControl: '3600',
              upsert: false,
              contentType
            });

          if (!error && data) {
            const { data: publicUrlData } = client.storage
              .from(bucket)
              .getPublicUrl(filePath);

            const publicUrl = publicUrlData?.publicUrl || null;
            if (publicUrl) {
              console.log(`[Storage Service] Artwork successfully uploaded to Supabase Cloud bucket '${bucket}':`, publicUrl);
              return {
                success: true,
                publicUrl,
                filePath,
                bucket,
                isCloud: true
              };
            }
          } else if (error) {
            lastErr = error.message;
          }
        } catch (bucketErr) {
          lastErr = bucketErr.message;
          console.warn(`[Storage Service] Upload attempt on bucket '${bucket}' exception:`, bucketErr);
        }
      }
      return { success: false, error: lastErr };
    };

    const uploadThumbIfNeeded = async (uploadedResult) => {
      if (!uploadedResult?.success || !isRasterArtworkMime(contentType)) return;
      const thumbPath = artworkThumbnailPath(filePath);
      if (!thumbPath) return;
      try {
        const thumb = await createArtworkThumbnailBlob(fileBlob, contentType, {
          maxDimension: ARTWORK_THUMB_MAX_DIMENSION,
          decodeImage,
          renderScaled
        });
        if (!thumb?.blob) return;
        const { error: thumbError } = await client.storage
          .from(uploadedResult.bucket)
          .upload(thumbPath, thumb.blob, {
            cacheControl: '31536000',
            upsert: false,
            contentType: thumb.contentType
          });
        if (thumbError) {
          console.warn('[Storage Service] Artwork thumbnail upload failed:', thumbError);
        } else {
          addThumbToIndex(uploadedResult.bucket, thumbPath.split('/').pop());
        }
      } catch (thumbErr) {
        console.warn('[Storage Service] Artwork thumbnail creation/upload failed:', thumbErr);
      }
    };

    // Attempt 1
    let result = await tryUpload();
    if (result.success) {
      await uploadThumbIfNeeded(result);
      return result;
    }

    // If failed due to bucket not found, attempt auto-creation and retry
    if (result.error && (result.error.toLowerCase().includes('not found') || result.error.toLowerCase().includes('bucket'))) {
      console.log('[Storage Service] Bucket not found. Attempting automatic bucket creation...');
      await initializeStorageBuckets();

      // Retry Attempt 2 after bucket creation attempt
      result = await tryUpload();
      if (result.success) {
        await uploadThumbIfNeeded(result);
        return result;
      }
    }

    return {
      success: false,
      publicUrl: null,
      filePath: null,
      isCloud: false,
      error: `Supabase Storage upload failed (${result.error || 'Bucket not found'}). The erp-files bucket is private and requires a signed-in user.`
    };
  }

  return {
    resolveReadableUrl,
    resolveThumbnailUrl,
    clearSignedUrlCache,
    uploadArtworkFile,
    _getCacheSizeForTest: () => signedUrlCache.size
  };
}

const defaultStorageService = createStorageService();

/**
 * Turn a stored Supabase object URL into a cached signed URL (24h TTL, persistent).
 * Buckets are private. Data URLs and non-storage links are returned unchanged.
 */
export async function resolveReadableUrl(url) {
  return defaultStorageService.resolveReadableUrl(url);
}

/**
 * Turn a stored Supabase artwork URL into a thumbnail signed URL:
 * uses uploaded thumbnail if indexed, otherwise Supabase image transform (width 200).
 * PDFs, data URLs, and non-storage links use original resolution without transform.
 */
export async function resolveThumbnailUrl(url) {
  return defaultStorageService.resolveThumbnailUrl(url);
}

/**
 * Clear in-memory and localStorage signed-URL caches (for sign-out or tests).
 */
export function clearSignedUrlCache() {
  defaultStorageService.clearSignedUrlCache();
}

/**
 * Converts a File or Blob into a permanent Base64 Data URL.
 * Compresses images automatically to preserve quota and saves raw blob in IndexedDB.
 * 
 * @param {File|Blob|string} fileInput
 * @returns {Promise<string|null>}
 */
export async function fileToDataUrl(fileInput) {
  if (!fileInput) return null;
  if (typeof fileInput === 'string') return fileInput;

  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = async (e) => {
        const rawResult = e.target?.result || null;
        if (!rawResult) return resolve(null);

        // Compress if image to prevent QuotaExceededError
        if (typeof rawResult === 'string' && rawResult.startsWith('data:image')) {
          try {
            const compressed = await compressImageDataUrl(rawResult, 900, 0.7);
            resolve(compressed);
          } catch {
            resolve(rawResult);
          }
        } else {
          resolve(rawResult);
        }
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(fileInput);
    } catch (err) {
      console.error('[Storage Service] Failed to convert file to dataUrl:', err);
      resolve(null);
    }
  });
}

/**
 * Converts a data URL / base64 string to a Blob for uploading to Supabase Storage
 */
export function dataUrlToBlob(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  if (!dataUrl.startsWith('data:')) return null;

  try {
    const parts = dataUrl.split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    const bstr = atob(parts[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
  } catch (err) {
    console.error('[Storage Service] Failed to convert dataUrl to Blob:', err);
    return null;
  }
}

/**
 * Opens an artwork or document URL safely in a new browser window/tab.
 * Solves the Chromium "ERR_FILE_NOT_FOUND" and "Not allowed to navigate top frame to data URL" issues.
 * 
 * @param {string} url - Public HTTPS URL or base64 Data URL
 * @param {string} title - Display title for the viewer
 */
export async function openArtworkViewer(url, title = 'Artwork File') {
  if (!url) {
    alert('No artwork or document file available to view.');
    return;
  }

  const safeTitle = (title || 'Artwork File').replace(/[<>&"]/g, '');
  const cleanDownloadName = (title || 'artwork_file').replace(/[^a-zA-Z0-9_-]/g, '_');
  const isPdf = typeof url === 'string' && (url.toLowerCase().endsWith('.pdf') || url.includes('application/pdf') || url.includes('.pdf?'));

  // Synchronously open a popup tab during the user's gesture to bypass strict popup blockers
  let win = null;
  try {
    win = window.open('', '_blank');
    if (win && win.document) {
      win.document.write(`
        <!DOCTYPE html>
        <html lang="en">
          <head>
            <meta charset="utf-8" />
            <title>${safeTitle} - Loading Preview</title>
            <style>
              body { margin: 0; background: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; }
              .box { text-align: center; }
              .logo { font-size: 1.1rem; font-weight: 800; color: #38bdf8; margin-bottom: 8px; letter-spacing: 0.5px; }
              .sub { font-size: 0.85rem; color: #94a3b8; }
            </style>
          </head>
          <body>
            <div class="box">
              <div class="logo">SAMYAK FLEXI ERP</div>
              <div class="sub">Generating secure access link...</div>
            </div>
          </body>
        </html>
      `);
      win.document.close();
    }
  } catch (err) {
    console.warn('[Storage Service] Popup window open was blocked:', err);
  }

  try {
    let renderUrl = url;

    // If it's a Supabase storage URL, resolve the short-lived signed URL
    if (typeof url === 'string' && url.includes('/storage/v1/object/')) {
      renderUrl = await resolveReadableUrl(url);
    } else if (typeof url === 'string' && url.startsWith('data:')) {
      const blob = dataUrlToBlob(url);
      if (blob) {
        renderUrl = URL.createObjectURL(blob);
      }
    }

    // Safety guard: if renderUrl is still an unauthenticated private bucket public URL, do NOT navigate to 404
    const isUnresolvedPrivateUrl = typeof renderUrl === 'string' && renderUrl.includes('/storage/v1/object/public/');
    if (isUnresolvedPrivateUrl) {
      if (win && !win.closed) {
        win.document.body.innerHTML = `
          <div style="text-align: center; padding: 40px; background: #1e293b; border-radius: 8px; border: 1px solid #ef4444; max-width: 480px; margin: auto; box-shadow: 0 10px 25px rgba(0,0,0,0.5);">
            <div style="font-size: 2.5rem; margin-bottom: 12px;">⚠️</div>
            <h3 style="font-size: 1.1rem; color: #f8fafc; margin-bottom: 8px;">File Access Restricted</h3>
            <p style="font-size: 0.85rem; color: #94a3b8; line-height: 1.5; margin-bottom: 16px;">
              This file is protected in private cloud storage and a secure signed URL could not be generated. Please ensure you are logged into the ERP or re-upload the file.
            </p>
            <button onclick="window.close()" style="background:#334155; color:#fff; border:1px solid #475569; padding:8px 16px; border-radius:6px; cursor:pointer;">Close Window</button>
          </div>
        `;
      } else {
        alert('File access restricted: Signed link could not be generated for private storage.');
      }
      return;
    }

    // If PDF, navigate the window to the PDF file directly so the browser's native PDF reader opens
    if (isPdf && renderUrl.startsWith('http')) {
      if (win && !win.closed) {
        win.location.replace(renderUrl);
        return;
      }
      window.open(renderUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    // If popup was blocked and window is not available, fallback to download
    if (!win || win.closed) {
      const a = document.createElement('a');
      a.href = renderUrl;
      a.download = isPdf ? `${cleanDownloadName}.pdf` : `${cleanDownloadName}.jpg`;
      a.target = '_blank';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return;
    }

    // Write full interactive viewer into the opened window
    win.document.open();
    win.document.write(`
      <!DOCTYPE html>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>${safeTitle} - Samyak Flexi ERP</title>
          <style>
            * { box-sizing: border-box; margin: 0; padding: 0; }
            body { 
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; 
              background: #0f172a; 
              color: #f8fafc; 
              min-height: 100vh; 
              display: flex; 
              flex-direction: column; 
            }
            .nav { 
              background: #1e293b; 
              padding: 12px 24px; 
              display: flex; 
              justify-content: space-between; 
              align-items: center; 
              border-bottom: 1px solid #334155; 
              position: sticky; 
              top: 0; 
              z-index: 100;
              box-shadow: 0 4px 12px rgba(0,0,0,0.3);
            }
            .brand { 
              font-weight: 700; 
              font-size: 0.95rem; 
              color: #38bdf8; 
              display: flex; 
              align-items: center; 
              gap: 10px; 
            }
            .brand-badge {
              background: #0284c7;
              color: #fff;
              padding: 4px 8px;
              border-radius: 4px;
              font-size: 0.75rem;
              font-weight: 800;
            }
            .filename { 
              color: #f1f5f9; 
              font-size: 0.9rem; 
              font-weight: 600; 
              max-width: 450px; 
              white-space: nowrap; 
              overflow: hidden; 
              text-overflow: ellipsis; 
            }
            .toolbar {
              display: flex;
              align-items: center;
              gap: 8px;
            }
            .btn { 
              background: #334155; 
              color: #f8fafc; 
              padding: 7px 14px; 
              border-radius: 6px; 
              font-size: 0.8rem; 
              font-weight: 600; 
              text-decoration: none; 
              border: 1px solid #475569; 
              cursor: pointer; 
              display: inline-flex; 
              align-items: center; 
              gap: 6px;
              transition: background 0.15s;
            }
            .btn:hover { background: #475569; }
            .btn-primary {
              background: #0284c7;
              border-color: #0284c7;
            }
            .btn-primary:hover { background: #0369a1; }
            .canvas { 
              flex: 1; 
              padding: 24px; 
              display: flex; 
              justify-content: center; 
              align-items: center; 
              overflow: auto; 
              position: relative;
            }
            .frame-container { 
              background: #1e293b; 
              border: 1px solid #334155; 
              border-radius: 8px; 
              box-shadow: 0 20px 35px rgba(0,0,0,0.6); 
              padding: 16px; 
              max-width: 100%; 
              display: flex; 
              justify-content: center; 
              align-items: center; 
              min-height: 200px;
            }
            #artwork-img { 
              max-width: 90vw; 
              max-height: 80vh; 
              object-fit: contain; 
              border-radius: 4px; 
              background: #ffffff; 
              transition: transform 0.15s ease-out;
              transform-origin: center center;
            }
            iframe { 
              width: 85vw; 
              height: 82vh; 
              border: none; 
              border-radius: 4px; 
              background: #fff; 
            }
            #error-fallback {
              display: none;
              text-align: center;
              padding: 40px;
              background: #1e293b;
              border-radius: 8px;
              border: 1px solid #ef4444;
              max-width: 480px;
            }
          </style>
        </head>
        <body>
          <div class="nav">
            <div class="brand">
              <span class="brand-badge">SAMYAK ERP</span>
              <span class="filename">${safeTitle}</span>
            </div>
            <div class="toolbar">
              ${!isPdf ? `
                <button class="btn" onclick="zoomIn()" title="Zoom In (+)">Zoom +</button>
                <button class="btn" onclick="zoomOut()" title="Zoom Out (-)">Zoom -</button>
                <button class="btn" onclick="resetZoom()" title="Reset (0)">100%</button>
                <button class="btn" onclick="rotateImg()" title="Rotate (90°)">Rotate</button>
              ` : ''}
              <button onclick="downloadFile()" class="btn btn-primary" title="Download File">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                Download File
              </button>
            </div>
          </div>
          <div class="canvas">
            <div class="frame-container">
              ${isPdf 
                ? `<iframe src="${renderUrl}" title="${safeTitle}"></iframe>` 
                : `<img id="artwork-img" src="${renderUrl}" alt="${safeTitle}" onerror="document.getElementById('artwork-img').style.display='none'; document.getElementById('error-fallback').style.display='block';" />`
              }
              <div id="error-fallback">
                <div style="font-size: 2rem; margin-bottom: 12px;">⚠️</div>
                <h3 style="font-size: 1.1rem; color: #f8fafc; margin-bottom: 8px;">Artwork Preview Unavailable</h3>
                <p style="font-size: 0.85rem; color: #94a3b8; line-height: 1.4; margin-bottom: 16px;">
                  The artwork proof link is empty or the storage token has expired. Please refresh the page or re-upload the artwork file.
                </p>
                <button onclick="downloadFile()" class="btn btn-primary" style="margin: 0 auto;">Download Stored Data</button>
              </div>
            </div>
          </div>
          <script>
            let currentZoom = 1;
            let currentRotate = 0;
            const img = document.getElementById('artwork-img');
            function applyTransform() {
              if (img) {
                img.style.transform = 'scale(' + currentZoom + ') rotate(' + currentRotate + 'deg)';
              }
            }
            function zoomIn() {
              currentZoom = Math.min(currentZoom + 0.25, 4);
              applyTransform();
            }
            function zoomOut() {
              currentZoom = Math.max(currentZoom - 0.25, 0.5);
              applyTransform();
            }
            function resetZoom() {
              currentZoom = 1;
              currentRotate = 0;
              applyTransform();
            }
            function rotateImg() {
              currentRotate = (currentRotate + 90) % 360;
              applyTransform();
            }
            window.addEventListener('keydown', function(e) {
              if (e.key === '+' || e.key === '=') zoomIn();
              if (e.key === '-' || e.key === '_') zoomOut();
              if (e.key === '0') resetZoom();
            });

            async function downloadFile() {
              try {
                const fileUrl = "${renderUrl}";
                const resp = await fetch(fileUrl);
                if (!resp.ok) throw new Error('Fetch failed with status ' + resp.status);
                const blob = await resp.blob();
                const blobUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = blobUrl;
                a.download = "${isPdf ? `${cleanDownloadName}.pdf` : `${cleanDownloadName}.jpg`}";
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
              } catch (err) {
                const a = document.createElement('a');
                a.href = "${renderUrl}";
                a.download = "${cleanDownloadName}";
                a.target = '_blank';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
              }
            }
          </script>
        </body>
      </html>
    `);
    win.document.close();
  } catch (err) {
    console.error('Error opening artwork preview:', err);
    if (win && !win.closed) {
      try {
        win.close();
      } catch (e) {}
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = (title || 'artwork').replace(/[^a-zA-Z0-9_-]/g, '_');
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }
}

/**
 * Ensures a private storage bucket exists. Callers need an authenticated session.
 * 
 * @param {string} bucketName 
 * @returns {Promise<{ success: boolean, message?: string }>}
 */
export async function createPublicBucketIfNotExists(bucketName = 'erp-files') {
  if (!supabase || !isSupabaseConfigured()) {
    return { success: false, message: 'Supabase is not configured' };
  }

  try {
    const { data: buckets, error: listError } = await supabase.storage.listBuckets();
    if (!listError && Array.isArray(buckets)) {
      const exists = buckets.some(b => b.name === bucketName || b.id === bucketName);
      if (exists) {
        return { success: true, message: `Bucket '${bucketName}' is available.` };
      }
    }

    const { error } = await supabase.storage.createBucket(bucketName, {
      public: false,
      allowedMimeTypes: ['image/*', 'application/pdf', 'application/octet-stream'],
      fileSizeLimit: 52428800 // 50MB limit
    });

    if (!error) {
      console.log(`[Storage Service] Bucket '${bucketName}' created successfully.`);
      return { success: true, message: `Bucket '${bucketName}' created successfully.` };
    } else {
      console.warn(`[Storage Service] Bucket create note for '${bucketName}':`, error.message);
      return { success: false, message: error.message };
    }
  } catch (err) {
    console.error(`[Storage Service] Exception during bucket creation for '${bucketName}':`, err);
    return { success: false, message: err.message };
  }
}

/**
 * Ensures standard ERP storage buckets ('erp-files' and 'artwork') exist.
 */
export async function initializeStorageBuckets() {
  const res1 = await createPublicBucketIfNotExists('erp-files');
  const res2 = await createPublicBucketIfNotExists('artwork');
  return { erpFiles: res1, artwork: res2 };
}

/**
 * Uploads an artwork file (Image or PDF) directly to Supabase Cloud Storage.
 * Stores exclusively in Supabase Cloud Storage bucket ('erp-files' or 'artwork')
 * and returns the public CDN HTTPS URL.
 * 
 * @param {File|Blob|string} fileInput - File object, Blob, or file data
 * @param {string} identifier - SKU, Job Name, or unique ID for file naming
 * @returns {Promise<{ success: boolean, publicUrl: string|null, filePath: string|null, isCloud?: boolean, bucket?: string, error?: string }>}
 */
export async function uploadArtworkFile(fileInput, identifier = 'job_art') {
  return defaultStorageService.uploadArtworkFile(fileInput, identifier);
}

/**
 * Uploads a document (such as PDF, Purchase Order, Delivery Challan) to Supabase Storage
 */
export async function uploadDocumentFile(fileInput, folder = 'documents', customName = null) {
  if (!fileInput) return { success: false, publicUrl: null, error: 'No document file provided.' };

  if (!isSupabaseConfigured()) {
    return { success: false, publicUrl: null, isCloud: false, error: 'Supabase is not configured. Please enter credentials in Supabase Settings.' };
  }

  let fileBlob = fileInput;
  let fileExt = 'pdf';
  let contentType = 'application/pdf';

  if (typeof fileInput === 'string' && fileInput.startsWith('data:')) {
    fileBlob = dataUrlToBlob(fileInput);
    if (!fileBlob) {
      return { success: false, publicUrl: null, filePath: null, isCloud: false, error: 'Invalid document data' };
    }
    contentType = fileBlob.type || 'application/pdf';
  } else if (fileInput.name) {
    contentType = fileInput.type || 'application/pdf';
    const parts = fileInput.name.split('.');
    if (parts.length > 1) fileExt = parts.pop().toLowerCase();
  }

  const fileName = customName ? `${customName}.${fileExt}` : `${folder}_${Date.now()}.${fileExt}`;
  const filePath = `${folder}/${fileName}`;

  const tryUploadDoc = async () => {
    let lastErr = null;
    for (const bucket of FALLBACK_BUCKETS) {
      try {
        const { data, error } = await supabase.storage
          .from(bucket)
          .upload(filePath, fileBlob, {
            cacheControl: '3600',
            upsert: true,
            contentType
          });

        if (!error && data) {
          const { data: publicUrlData } = supabase.storage
            .from(bucket)
            .getPublicUrl(filePath);

          return {
            success: true,
            publicUrl: publicUrlData?.publicUrl || null,
            filePath,
            bucket,
            isCloud: true
          };
        } else if (error) {
          lastErr = error.message;
        }
      } catch (err) {
        lastErr = err.message;
        console.warn(`[Storage Service] Document upload exception on bucket ${bucket}:`, err);
      }
    }
    return { success: false, error: lastErr };
  };

  // Attempt 1
  let result = await tryUploadDoc();
  if (result.success) return result;

  // If failed due to bucket not found, attempt auto-creation and retry
  if (result.error && (result.error.toLowerCase().includes('not found') || result.error.toLowerCase().includes('bucket'))) {
    console.log('[Storage Service] Bucket not found during doc upload. Attempting automatic bucket creation...');
    await initializeStorageBuckets();
    result = await tryUploadDoc();
    if (result.success) return result;
  }

  return { success: false, publicUrl: null, isCloud: false, error: result.error || 'Failed to upload document to Supabase storage.' };
}

