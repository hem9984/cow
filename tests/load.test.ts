// Spec 15: 100 simulated clients — record tick latency and bandwidth; no
// failures, hidden state leakage or negative balances. (Full-length run:
// `npx tsx scripts/loadtest.ts 100 120 10000`.)
import { describe, expect, it, vi } from 'vitest';
import { runLoad } from '../scripts/loadtest';

describe('load: 100 simulated clients', () => {
  it('runs a 100-nation world with ~10,000 units without leaks, failures or negative balances', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = await runLoad(100, 12, 10000, true);
    expect(r.failures).toBe(0);
    expect(r.leaks).toBe(0);
    expect(r.negativeBalances).toBe(0);
    expect(r.units as number).toBeGreaterThanOrEqual(10000);
    // Generous bound so slow CI machines do not flake; typical avg is ~60 ms.
    expect(r.tickMs.avg).toBeLessThan(600);
  }, 180000);
});
