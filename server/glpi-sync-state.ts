import type { Sql } from './sql.js';

export const syncLeaseKey = 'glpiSyncLease:v1';
export const syncCycleKey = 'glpiSyncCycle:v1';
export type SyncCycle = {
  scope: string;
  pending: string[];
  failures: string[];
  incomplete?: string[];
  processed: number;
  total: number;
  startedAt: string;
};

// ISO expiry sorts before the owner and start time. One conditional write arbitrates
// manual and scheduled calls, including calls served by different Vercel instances.
export async function claimSyncLease(sql: Sql, owner: string, timeoutMs: number, stamp = Date.now()) {
  const startedAt = new Date(stamp).toISOString();
  const expiresAt = new Date(stamp + Math.max(900000, timeoutMs + 300000)).toISOString();
  const value = `${expiresAt}|${owner}|${startedAt}`;
  const result = await sql.run(`INSERT INTO settings(key,value) VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE settings.value<?`, syncLeaseKey, value, startedAt);
  return result.changes ? value : null;
}

export async function releaseSyncLease(sql: Sql, value: string) {
  // An expired caller cannot delete the lock acquired by its successor.
  await sql.run('DELETE FROM settings WHERE key=? AND value=?', syncLeaseKey, value);
}

export async function sharedSyncStatus(sql: Sql, stamp = Date.now()) {
  const lease = await sql.one('SELECT value FROM settings WHERE key=?', syncLeaseKey);
  const [expiresAt, , startedAt] = String(lease?.value || '').split('|');
  const running = Date.parse(expiresAt) > stamp;
  return { running, startedAt: running ? startedAt : null };
}

export async function readSyncCycle(sql: Sql): Promise<SyncCycle | null> {
  const row = await sql.one('SELECT value FROM settings WHERE key=?', syncCycleKey);
  try {
    const cycle = JSON.parse(row?.value || 'null');
    if (!cycle || typeof cycle.scope !== 'string' || typeof cycle.startedAt !== 'string' ||
      !Number.isInteger(cycle.processed) || cycle.processed < 0 || !Number.isInteger(cycle.total) || cycle.total < cycle.processed ||
      !Array.isArray(cycle.pending) || !cycle.pending.every((id: unknown) => typeof id === 'string' && /^\d+$/.test(id)) ||
      !Array.isArray(cycle.failures) || !cycle.failures.every((id: unknown) => typeof id === 'string' && /^\d+$/.test(id))) return null;
    if (cycle.incomplete !== undefined && (!Array.isArray(cycle.incomplete) || !cycle.incomplete.every((id: unknown) => typeof id === 'string' && /^\d+$/.test(id)))) return null;
    return cycle;
  } catch { return null; }
}

export async function saveSyncCycle(sql: Sql, cycle: SyncCycle | null) {
  if (!cycle) await sql.run('DELETE FROM settings WHERE key=?', syncCycleKey);
  else await sql.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', syncCycleKey, JSON.stringify(cycle));
}
