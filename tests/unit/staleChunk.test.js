import { describe, expect, it, vi } from 'vitest';
import { isStaleChunkError, recoverFromStaleChunk } from '../../src/pwa/staleChunk.js';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
};

describe('a page left open across a deploy', () => {
  it('recognises a file of the old version that is no longer on the server', () => {
    expect(isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://ehk.itfarmer.in/assets/jspdf.es.min-2VIMISIU.js'))).toBe(true);
    expect(isStaleChunkError(new TypeError('Importing a module script failed.'))).toBe(true);        // Safari
    expect(isStaleChunkError(new Error('error loading dynamically imported module'))).toBe(true);    // Firefox
    expect(isStaleChunkError(new Error('The return is larger than the quantity issued'))).toBe(false);
  });

  it('reloads into the new version, at most once every 30 seconds', () => {
    const storage = memory();
    const reload = vi.fn();
    expect(recoverFromStaleChunk({ storage, reload, now: 1_000_000 })).toBe(true);
    expect(recoverFromStaleChunk({ storage, reload, now: 1_010_000 })).toBe(false);  // a genuinely missing file: no loop
    expect(recoverFromStaleChunk({ storage, reload, now: 1_040_000 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
