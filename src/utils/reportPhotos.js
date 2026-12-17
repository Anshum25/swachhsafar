// Small photos in reports. A grid cell may carry `photo: <media id>` or `photos: [ids]`; on screen it is drawn as a thumbnail
// (ReportThumb in WorkStatements.jsx) and in the PDF the image itself is embedded in the cell. The photos are
// shrunk to a small JPEG first so a report of hundreds of photos stays a reasonable size.
import { loadMedia } from '../components/MediaPreview.jsx';
import { drawStamp } from './capture.js';
import { MAX_PARALLEL, withRetry } from './mediaQueue.js';
import { cellPhotos } from './exporters.js';

const SIZE = 160; // px of the longer side; drawn at about 36 pt in the PDF. A grid with larger photos asks for more (pdf.photoPx).
// pdf.bands: { [media id]: lines } to stamp into photos that do not carry their place and time.

async function shrink(url, size, band) {
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.crossOrigin = 'anonymous';
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('image did not load'));
    i.src = url;
  });
  const k = Math.min(1, size / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = Object.assign(document.createElement('canvas'), {
    width: Math.max(1, Math.round(img.naturalWidth * k)), height: Math.max(1, Math.round(img.naturalHeight * k)),
  });
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  if (band) drawStamp(canvas, band);
  return { data: canvas.toDataURL('image/jpeg', 0.7), w: canvas.width, h: canvas.height };
}

export const gridPhotoIds = (grid) => [...new Set(grid.body.flat().flatMap(cellPhotos))];

// { [media id]: { data, w, h } } for every photo in the grid that could be read. One that cannot (deleted,
// offline and not on this device) is left out and its cell keeps its text.
export async function loadGridPhotos(grid, session, { concurrency = MAX_PARALLEL } = {}) {
  const ids = gridPhotoIds(grid);
  const out = {};
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next];
      next += 1;
      let media = null;
      try {
        media = await withRetry(() => loadMedia({ id, store: session.store, api: session.api, permissions: session.me?.divisions }));
        out[id] = await shrink(media.url, grid.pdf?.photoPx ?? SIZE, grid.pdf?.bands?.[id]);
      } catch { /* left out: the cell shows its text */ } finally {
        media?.revoke();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
  return out;
}
