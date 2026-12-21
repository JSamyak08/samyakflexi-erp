import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SIGNED_URL_TTL_SECONDS,
  artworkThumbnailPath,
  createStorageService
} from '../src/services/supabaseStorageService.js';
import { resolveStorageImageFallback } from '../src/utils/storageImageHelpers.js';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };
}

test('7.2 artworkThumbnailPath formats artwork/thumbs/<name>.thumb.webp deterministically', () => {
  assert.equal(artworkThumbnailPath('artwork/X_1_ab.png'), 'artwork/thumbs/X_1_ab.thumb.webp');
  assert.equal(artworkThumbnailPath('artwork/SKU-CYL-520_1794635132496_snxkel.png'), 'artwork/thumbs/SKU-CYL-520_1794635132496_snxkel.thumb.webp');
  assert.equal(artworkThumbnailPath('artwork/doc.pdf'), null);
});

test('7.2 indexed thumbnail uses uploaded thumb signed URL, non-indexed uses transform, pdf/data stay original', async () => {
  const signCalls = [];
  const listCalls = [];
  const mockClient = {
    storage: {
      from(bucket) {
        return {
          async list(prefix, opts) {
            listCalls.push({ bucket, prefix, opts });
            return { data: [{ name: 'Indexed_1.thumb.webp' }], error: null };
          },
          async createSignedUrl(path, expiresIn, options) {
            signCalls.push({ bucket, path, expiresIn, options });
            return { data: { signedUrl: `https://signed/${bucket}/${path}?tx=${Boolean(options?.transform)}` }, error: null };
          }
        };
      }
    }
  };
  const svc = createStorageService({
    getClient: () => mockClient,
    isConfigured: () => true,
    getStorage: () => createMemoryStorage(),
    now: () => 1_700_000_000_000
  });

  // Indexed uploaded thumbnail -> signs artwork/thumbs/Indexed_1.thumb.webp without transform
  const indexedRes = await svc.resolveThumbnailUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/Indexed_1.png');
  assert.equal(indexedRes, 'https://signed/erp-files/artwork/thumbs/Indexed_1.thumb.webp?tx=false');
  assert.equal(listCalls.length, 1);
  assert.deepEqual(listCalls[0], { bucket: 'erp-files', prefix: 'artwork/thumbs', opts: { limit: 1000 } });
  assert.equal(signCalls[0].path, 'artwork/thumbs/Indexed_1.thumb.webp');
  assert.equal(signCalls[0].expiresIn, SIGNED_URL_TTL_SECONDS);
  assert.equal(signCalls[0].options, undefined);

  // Not in index -> transform { width: 200, quality: 75, resize: 'contain' } with 86400; index is not re-listed
  const legacyRes = await svc.resolveThumbnailUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/Legacy_2.png');
  assert.equal(legacyRes, 'https://signed/erp-files/artwork/Legacy_2.png?tx=true');
  assert.equal(listCalls.length, 1);
  assert.equal(signCalls[1].path, 'artwork/Legacy_2.png');
  assert.equal(signCalls[1].expiresIn, 86400);
  assert.deepEqual(signCalls[1].options, { transform: { width: 200, quality: 75, resize: 'contain' } });

  // PDF path -> original signed URL with no transform
  const pdfRes = await svc.resolveThumbnailUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/Card_3.pdf');
  assert.equal(pdfRes, 'https://signed/erp-files/artwork/Card_3.pdf?tx=false');
  assert.equal(signCalls[2].options, undefined);

  // data: URL returned unchanged
  const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(await svc.resolveThumbnailUrl(dataUrl), dataUrl);
});

test('7.2 StorageImage falls back to original once on onError and PrintableJobCard/Zoom use variant="original"', async () => {
  const storageImageSrc = fs.readFileSync(new URL('../src/components/StorageImage.jsx', import.meta.url), 'utf8');
  assert.match(storageImageSrc, /variant\s*=\s*'thumb'/);
  assert.match(storageImageSrc, /fallbackTriedRef/);
  assert.match(storageImageSrc, /onError=\{handleError\}/);

  let fallbackTried = false;
  let origCalls = 0;
  const source = 'https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/BadThumb.png';
  const resolveOrig = async () => {
    origCalls += 1;
    return 'https://signed/orig/BadThumb.png';
  };

  // First onError -> resolves original once
  const firstFallback = await resolveStorageImageFallback({
    source,
    variant: 'thumb',
    currentUrl: 'https://signed/thumb/BadThumb.png',
    fallbackTried,
    markFallbackTried: () => { fallbackTried = true; },
    resolveOrig
  });
  assert.equal(firstFallback, 'https://signed/orig/BadThumb.png');
  assert.equal(fallbackTried, true);
  assert.equal(origCalls, 1);

  // Second onError -> renders nothing more, no retry loop
  const secondFallback = await resolveStorageImageFallback({
    source,
    variant: 'thumb',
    currentUrl: firstFallback,
    fallbackTried,
    markFallbackTried: () => { fallbackTried = true; },
    resolveOrig
  });
  assert.equal(secondFallback, '');
  assert.equal(origCalls, 1);

  // Source check: CylinderJobCardForm PrintableJobCard area (~231) and ProductionScheduler zoom use variant="original"
  const jobCardSrc = fs.readFileSync(new URL('../src/CylinderJobCardForm.jsx', import.meta.url), 'utf8');
  assert.match(jobCardSrc, /FINAL APPROVED KLD \/ ARTWORK PROOF[\s\S]*?<StorageImage src=\{imagePreview\} variant="original"/);

  const schedulerSrc = fs.readFileSync(new URL('../src/components/ProductionScheduler.jsx', import.meta.url), 'utf8');
  assert.match(schedulerSrc, /isArtworkZoomOpen && zoomArtworkSrc[\s\S]*?<StorageImage[\s\S]*?src=\{zoomArtworkSrc\}[\s\S]*?variant="original"/);
});
