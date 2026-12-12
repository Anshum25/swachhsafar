// Report photos are fetched a few at a time, tried again when the server asks to slow down (429), and kept once
// fetched (src/utils/mediaQueue.js).
import { describe, expect, it, vi } from 'vitest';
import { createLimiter, withRetry } from '../../src/utils/mediaQueue.js';

const refused = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

describe('report photo queue', () => {
  it('never runs more than the limit at once, and runs them all', async () => {
    const run = createLimiter(4);
    let now = 0;
    let most = 0;
    const task = async () => { now += 1; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 5)); now -= 1; return 'ok'; };
    const out = await Promise.all(Array.from({ length: 30 }, () => run(task)));
    expect(out).toHaveLength(30);
    expect(most).toBe(4);
  });

  it('a failed task does not stop the ones behind it', async () => {
    const run = createLimiter(1);
    const first = run(async () => { throw refused(404); });
    await expect(first).rejects.toThrow();
    await expect(run(async () => 'next')).resolves.toBe('next');
  });

  it('tries again after "too many requests" and a server hiccup, with a pause', async () => {
    const wait = vi.fn(async () => {});
    const load = vi.fn().mockRejectedValueOnce(refused(429)).mockRejectedValueOnce(refused(502)).mockResolvedValue('photo');
    await expect(withRetry(load, { delays: [10, 20, 30], wait })).resolves.toBe('photo');
    expect(wait.mock.calls.map((c) => c[0])).toEqual([10, 20]);
  });

  it('gives up after the last pause, and at once on what would only fail again', async () => {
    const wait = vi.fn(async () => {});
    await expect(withRetry(async () => { throw refused(429); }, { delays: [1, 2], wait })).rejects.toMatchObject({ status: 429 });
    expect(wait).toHaveBeenCalledTimes(2);
    for (const status of [0, 403, 404]) {
      const load = vi.fn(async () => { throw refused(status); });
      await expect(withRetry(load, { delays: [1], wait })).rejects.toMatchObject({ status });
      expect(load).toHaveBeenCalledTimes(1);
    }
  });
});
