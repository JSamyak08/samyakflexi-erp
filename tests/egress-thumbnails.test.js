import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';

await register(new URL('../scripts/resolve-js-hook.mjs', import.meta.url));

const {
  SIGNED_URL_TTL_SECONDS,
  artworkThumbnailPath,
  createStorageService
} = await import('../src/services/supabaseStorageService.js');
const { resolveStorageImageFallback } = await import('../src/utils/storageImageHelpers.js');

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };
}

test('7.2 artworkThumbnailPath formats artwork/thumbs/<name>.thumb.webp deterministically and skips pdf/svg', () => {
  assert.equal(artworkThumbnailPath('artwork/X_1_ab.png'), 'artwork/thumbs/X_1_ab.thumb.webp');
  assert.equal(artworkThumbnailPath('artwork/SKU-CYL-520_1794635132496_snxkel.png'), 'artwork/thumbs/SKU-CYL-520_1794635132496_snxkel.thumb.webp');
  assert.equal(artworkThumbnailPath('artwork/doc.pdf'), null);
  assert.equal(artworkThumbnailPath('artwork/logo.svg'), null);
  assert.equal(artworkThumbnailPath('artwork/LOGO.SVG'), null);
});

test('7.2 indexed thumbnail uses uploaded thumb signed URL, non-indexed uses transform, pdf/svg/data stay original', async () => {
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
  assert.deepEqual(listCalls[0], { bucket: 'erp-files', prefix: 'artwork/thumbs', opts: { limit: 1000, offset: 0 } });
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

  // SVG path (R2-Q4) -> original signed URL with no transform
  const svgRes = await svc.resolveThumbnailUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/logo.svg');
  assert.equal(svgRes, 'https://signed/erp-files/artwork/logo.svg?tx=false');
  assert.equal(signCalls[3].options, undefined);

  // data: URL returned unchanged
  const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(await svc.resolveThumbnailUrl(dataUrl), dataUrl);
});

test('F1 upload before resolveThumbnailUrl does not skip initial list for older thumbnails', async () => {
  const listCalls = [];
  const signCalls = [];
  const mockClient = {
    storage: {
      from(bucket) {
        return {
          async list(prefix, opts) {
            listCalls.push({ bucket, prefix, opts });
            return { data: [{ name: 'Older_1.thumb.webp' }], error: null };
          },
          async upload(path) {
            return { data: { path }, error: null };
          },
          getPublicUrl(path) {
            return { data: { publicUrl: `https://proj.supabase.co/storage/v1/object/public/${bucket}/${path}` } };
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
    now: () => 1_700_000_000_000,
    decodeImage: async () => ({ width: 500, height: 500, draw() {}, cleanup() {} }),
    renderScaled: async (_img, w, h, mime) => ({ width: w, height: h, type: mime })
  });

  const up = await svc.uploadArtworkFile({ name: 'fresh.png', type: 'image/png' }, 'NEW-1');
  assert.equal(up.success, true);

  const olderUrl = await svc.resolveThumbnailUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/Older_1.png');
  assert.equal(olderUrl, 'https://signed/erp-files/artwork/thumbs/Older_1.thumb.webp?tx=false');
  assert.equal(listCalls.length, 1);

  const newThumbUrl = await svc.resolveThumbnailUrl(up.publicUrl);
  assert.equal(newThumbUrl, `https://signed/erp-files/${artworkThumbnailPath(up.filePath)}?tx=false`);
  assert.equal(listCalls.length, 1);
});

test('F1 upload finishing while thumb index list is in flight is preserved in index', async () => {
  let releaseList;
  const listGate = new Promise((r) => { releaseList = r; });
  const signCalls = [];
  const mockClient = {
    storage: {
      from(bucket) {
        return {
          async list() {
            await listGate;
            return { data: [{ name: 'Existing_1.thumb.webp' }], error: null };
          },
          async upload(path) {
            return { data: { path }, error: null };
          },
          getPublicUrl(path) {
            return { data: { publicUrl: `https://proj.supabase.co/storage/v1/object/public/${bucket}/${path}` } };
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
    now: () => 1_700_000_000_000,
    decodeImage: async () => ({ width: 400, height: 400, draw() {}, cleanup() {} }),
    renderScaled: async (_img, w, h, mime) => ({ width: w, height: h, type: mime })
  });

  // Start resolveThumbnailUrl so list is pending
  const existingPromise = svc.resolveThumbnailUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/Existing_1.png');

  // Upload new artwork while list is still pending
  const up = await svc.uploadArtworkFile({ name: 'race.png', type: 'image/png' }, 'RACE-1');
  assert.equal(up.success, true);

  // Release list and wait
  releaseList();
  assert.equal(await existingPromise, 'https://signed/erp-files/artwork/thumbs/Existing_1.thumb.webp?tx=false');

  // New upload must sign uploaded thumbnail, NOT transform
  const raceThumb = await svc.resolveThumbnailUrl(up.publicUrl);
  assert.equal(raceThumb, `https://signed/erp-files/${artworkThumbnailPath(up.filePath)}?tx=false`);
  assert.equal(signCalls[1].options, undefined);
});

test('R2-Q3 thumbnail list pages past 1000 items using offset 0, 1000, ...', async () => {
  const listOffsets = [];
  const signCalls = [];
  const firstPage = Array.from({ length: 1000 }, (_, i) => ({ name: `Item_${i + 1}.thumb.webp` }));
  const secondPage = [{ name: 'Item_1001.thumb.webp' }];
  const mockClient = {
    storage: {
      from(bucket) {
        return {
          async list(_prefix, opts) {
            listOffsets.push(opts.offset);
            return { data: opts.offset === 0 ? firstPage : secondPage, error: null };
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

  const url1001 = await svc.resolveThumbnailUrl('https://proj.supabase.co/storage/v1/object/public/erp-files/artwork/Item_1001.png');
  assert.deepEqual(listOffsets, [0, 1000]);
  assert.equal(url1001, 'https://signed/erp-files/artwork/thumbs/Item_1001.thumb.webp?tx=false');
  assert.equal(signCalls[0].options, undefined);
});

test('7.2, F2, R2-Q6 StorageImage fallback, stale guard, onError ordering, PrintableJobCard/RunningJob/Zoom variants', async () => {
  const storageImageSrc = fs.readFileSync(new URL('../src/components/StorageImage.jsx', import.meta.url), 'utf8');
  assert.match(storageImageSrc, /variant\s*=\s*'thumb'/);
  assert.match(storageImageSrc, /fallbackTriedRef/);
  assert.match(storageImageSrc, /currentKeyRef/);
  assert.match(storageImageSrc, /\.catch\(\(\)\s*=>\s*''\)/);
  assert.match(storageImageSrc, /if\s*\(nextUrl\)\s*\{\s*setUrl\(nextUrl\);\s*return;\s*\}\s*setUrl\(''\);\s*onError\?\.\(event\);/);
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

  // Source check: CylinderJobCardForm PrintableJobCard area (~231) and ProductionScheduler running-job + zoom use variant="original"
  const jobCardSrc = fs.readFileSync(new URL('../src/CylinderJobCardForm.jsx', import.meta.url), 'utf8');
  assert.match(jobCardSrc, /FINAL APPROVED KLD \/ ARTWORK PROOF[\s\S]*?<StorageImage src=\{imagePreview\} variant="original"/);

  const schedulerSrc = fs.readFileSync(new URL('../src/components/ProductionScheduler.jsx', import.meta.url), 'utf8');
  assert.match(schedulerSrc, /src=\{activeRunningJob\.artworkUrl\}\s+variant="original"/);
  assert.match(schedulerSrc, /isArtworkZoomOpen && zoomArtworkSrc[\s\S]*?<StorageImage[\s\S]*?src=\{zoomArtworkSrc\}[\s\S]*?variant="original"/);
});
