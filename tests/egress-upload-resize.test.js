import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createStorageService,
  resizeArtworkBlob
} from '../src/services/supabaseStorageService.js';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };
}

test('7.3 upload resize scales 4000x3000 to 2000x1500, leaves 1600x1200 and PDF unchanged, and survives thumb failure', async () => {
  const renderCalls = [];
  const makeFakeImageTools = (dimsByTag) => ({
    async decodeImage(blob) {
      const dims = dimsByTag.get(blob.tag) || { width: blob.width || 0, height: blob.height || 0 };
      return {
        width: dims.width,
        height: dims.height,
        draw() {},
        cleanup() {}
      };
    },
    async renderScaled(_img, width, height, mimeType, quality) {
      renderCalls.push({ width, height, mimeType, quality });
      const tag = `scaled-${width}x${height}-${mimeType}`;
      dimsByTag.set(tag, { width, height });
      return { tag, width, height, type: mimeType };
    }
  });

  // 1) Pure resize check: 4000x3000 -> 2000x1500; 1600x1200 unchanged
  const dimsMap = new Map([
    ['big', { width: 4000, height: 3000 }],
    ['small', { width: 1600, height: 1200 }]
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
