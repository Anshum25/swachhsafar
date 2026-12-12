import { describe, expect, it } from 'vitest';
import { captchaLifetimeMs } from '../../src/components/auth/CaptchaVerification.jsx';

describe('captchaLifetimeMs', () => {
  it("uses the server's seconds left, not the device clock", () => {
    // Device clock 5 minutes ahead: by expires_at alone the code would already look expired.
    const deviceNow = Date.parse('2026-12-10T12:29:04Z');
    const ch = { expires_at: '2026-12-10T12:34:14Z', expires_in: 600 };
    expect(captchaLifetimeMs(ch, deviceNow)).toBe(600_000);
  });
  it('falls back to expires_at from an older server', () => {
    expect(captchaLifetimeMs({ expires_at: '2026-12-10T12:05:00Z' }, Date.parse('2026-12-10T12:00:00Z'))).toBe(300_000);
    expect(captchaLifetimeMs({})).toBeNull();
  });
});
