import { describe, expect, it } from 'vitest';
import { EVIDENCE_PHOTO, PHOTO_MAX_BYTES, canWriteWebp, encodeEvidence } from '../../src/utils/capture.js';

// `bytes(q)`: how big the photo comes out at quality q (default: tiny).
const fakeCanvas = (webp, bytes = () => 3) => ({
  calls: [],
  toDataURL(type, q) {
    this.calls.push([type, q]);
    const body = 'A'.repeat(Math.ceil(bytes(q) / 3) * 4);
    return type === 'image/webp' && webp ? `data:image/webp;base64,${body}` : `data:image/${type === 'image/jpeg' ? 'jpeg' : 'png'};base64,${body}`;
  },
});

describe('encodeEvidence', () => {
  it('is 960 px', () => expect(EVIDENCE_PHOTO.maxSide).toBe(960));
  it('falls back to JPEG when the browser cannot write WebP', () => {
    const c = fakeCanvas(false);
    const url = encodeEvidence(c);
    expect(url.startsWith('data:image/jpeg')).toBe(true);
    expect(c.calls.at(-1)).toEqual(['image/jpeg', EVIDENCE_PHOTO.jpegQuality]);
  });
  it('lowers the quality until the photo fits the 50 KB limit', () => {
    expect(PHOTO_MAX_BYTES).toBe(50 * 1024);
    const c = fakeCanvas(false, (q) => (q > 0.45 ? 80_000 : 40_000));
    const url = encodeEvidence(c);
    expect(c.calls.map(([, q]) => q)).toEqual([0.6, 0.5, 0.4]);
    expect(Math.floor((url.length - url.indexOf(',') - 1) * 0.75)).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
  });
  it('writes WebP when the browser can', () => {
    if (!canWriteWebp()) return; // jsdom's canvas writes nothing; checked in a real browser instead
    expect(encodeEvidence(fakeCanvas(true)).startsWith('data:image/webp')).toBe(true);
  });
});
