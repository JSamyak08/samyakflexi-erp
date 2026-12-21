import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

await register(new URL('../scripts/resolve-js-hook.mjs', import.meta.url));

const {
  createStorageService,
  resizeArtworkBlob
} = await import('../src/services/supabaseStorageService.js');

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };
}

test('7.3 upload resize scales 4000x3000 to 2000x1500, leaves 1600x1200 and PDF unchanged, and survives thumb failure', async () => {
  const makeFakeImageTools = (dimsByTag, { webpFallbackToPng = false } = {}) => ({
    async decodeImage(blob) {
      const dims = dimsByTag.get(blob.tag) || { width: blob.width || 0, height: blob.height || 0 };
      return {
        width: dims.width,
        height: dims.height,
        draw() {},
        cleanup() {}
      };
    },
    async renderScaled(_img, width, height, mimeType) {
      const actualMime = (webpFallbackToPng && mimeType === 'image/webp') ? 'image/png' : mimeType;
      const tag = `scaled-${width}x${height}-${actualMime}`;
      dimsByTag.set(tag, { width, height });
      return { tag, width, height, type: actualMime };
    }
  });

  // 1) Pure resize check: 4000x3000 -> 2000x1500; 1600x1200 unchanged
  const dimsMap = new Map([
    ['big', { width: 4000, height: 3000 }],
    ['small', { width: 1600, height: 1200 }],
    ['tallJpeg', { width: 3000, height: 4500 }],
    ['bigPng', { width: 4000, height: 2000 }]
  ]);
  const tools = makeFakeImageTools(dimsMap);
  const bigRes = await resizeArtworkBlob({ tag: 'big', type: 'image/png' }, 'image/png', tools);
  assert.equal(bigRes.resized, true);
  assert.equal(bigRes.width, 2000);
  assert.equal(bigRes.height, 1500);
  assert.equal(bigRes.contentType, 'image/webp');
  assert.equal(bigRes.ext, 'webp');

  const smallInput = { tag: 'small', type: 'image/png' };
  const smallRes = await resizeArtworkBlob(smallInput, 'image/png', tools);
  assert.equal(smallRes.resized, false);
  assert.equal(smallRes.blob, smallInput);

  // JPEG 3000x4500 stays image/jpeg with ext jpg
  const jpegRes = await resizeArtworkBlob({ tag: 'tallJpeg', type: 'image/jpeg' }, 'image/jpeg', tools);
  assert.equal(jpegRes.resized, true);
  assert.equal(jpegRes.width, 1333);
  assert.equal(jpegRes.height, 2000);
  assert.equal(jpegRes.contentType, 'image/jpeg');
  assert.equal(jpegRes.ext, 'jpg');

  // PNG when WebP encode returns image/png falls back to image/jpeg with ext jpg
  const noWebpTools = makeFakeImageTools(dimsMap, { webpFallbackToPng: true });
  const pngFallbackRes = await resizeArtworkBlob({ tag: 'bigPng', type: 'image/png' }, 'image/png', noWebpTools);
  assert.equal(pngFallbackRes.resized, true);
  assert.equal(pngFallbackRes.width, 2000);
  assert.equal(pngFallbackRes.height, 1000);
  assert.equal(pngFallbackRes.contentType, 'image/jpeg');
  assert.equal(pngFallbackRes.ext, 'jpg');

  // 2) Full uploadArtworkFile: PDF untouched
  const uploads = [];
  const pdfBlob = { name: 'art.pdf', type: 'application/pdf', tag: 'pdf' };
  const client = {
    storage: {
      from(bucket) {
        return {
          async upload(path, body, opts) {
            uploads.push({ bucket, path, body, opts });
            if (path.startsWith('artwork/thumbs/')) {
              return { data: null, error: { message: 'thumb upload failed' } };
            }
            return { data: { path }, error: null };
          },
          getPublicUrl(path) {
            return { data: { publicUrl: `https://proj.supabase.co/storage/v1/object/public/${bucket}/${path}` } };
          }
        };
      }
    }
  };
  const svc = createStorageService({
    getClient: () => client,
    isConfigured: () => true,
    getStorage: () => createMemoryStorage(),
    now: () => 1_700_000_000_000,
    decodeImage: tools.decodeImage,
    renderScaled: tools.renderScaled
  });

  const pdfResult = await svc.uploadArtworkFile(pdfBlob, 'JOB-PDF');
  assert.equal(pdfResult.success, true);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].body, pdfBlob);
  assert.match(uploads[0].path, /^artwork\/JOB-PDF_.*\.pdf$/);

  // 3) Large image upload succeeds even when thumbnail upload fails
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const bigUpload = await svc.uploadArtworkFile({ name: 'hero.png', type: 'image/png', tag: 'big' }, 'JOB-BIG');
    assert.equal(bigUpload.success, true);
    assert.match(bigUpload.filePath, /^artwork\/JOB-BIG_.*\.webp$/);
    const mainUpload = uploads.find((u) => u.path === bigUpload.filePath);
    assert.equal(mainUpload.body.width, 2000);
    assert.equal(mainUpload.body.height, 1500);
    const thumbUpload = uploads.find((u) => u.path.startsWith('artwork/thumbs/'));
    assert.ok(thumbUpload);
    assert.equal(thumbUpload.body.width, 200);
    assert.equal(thumbUpload.body.height, 150);
    assert.equal(thumbUpload.opts.cacheControl, '31536000');
  } finally {
    console.warn = origWarn;
  }
});
