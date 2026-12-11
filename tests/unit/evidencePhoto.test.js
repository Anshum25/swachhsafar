import { describe, expect, it } from 'vitest';
import { EVIDENCE_PHOTO, canWriteWebp, encodeEvidence } from '../../src/utils/capture.js';

const fakeCanvas = (webp) => ({
  calls: [],
  toDataURL(type, q) {
    this.calls.push([type, q]);
    return type === 'image/webp' && webp ? 'data:image/webp;base64,AA' : `data:image/${type === 'image/jpeg' ? 'jpeg' : 'png'};base64,AA`;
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
  it('writes WebP when the browser can', () => {
    if (!canWriteWebp()) return; // jsdom's canvas writes nothing; checked in a real browser instead
    expect(encodeEvidence(fakeCanvas(true)).startsWith('data:image/webp')).toBe(true);
  });
});
