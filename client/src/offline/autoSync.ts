import { db } from '../db/aarogyaDb';
import { readStoredAuth, refreshStoredAuth } from '../utils/session';
import { syncOfflineQueue } from './cryptoQueue';
import { countPendingScreenings, flushScreeningOutbox, rememberSyncedPatient } from './screeningOutbox';
import { countPendingRequests, flushRequestOutbox } from './requestOutbox';

/*
 * Keeps offline work moving to the server without anyone pressing "Sync":
 * - when the connection comes back, when the app returns to the foreground, every minute while online,
 * - and when the service worker gets a Background Sync event (Chrome / Android can wake it after the app is closed;
 *   it then asks any open window to run this, and the next launch runs it otherwise).
 * Patients registered offline are uploaded first so their offline screenings can then be linked and uploaded.
 */

export interface SyncStatus { running: boolean; lastRunAt?: number; lastSynced: number; waiting: number; error?: string }

let status: SyncStatus = { running: false, lastSynced: 0, waiting: 0 };
let started = false;
let inFlight: Promise<SyncStatus> | null = null;
const INTERVAL_MS = 60_000;

function publish(next: Partial<SyncStatus>) {
  status = { ...status, ...next };
  window.dispatchEvent(new CustomEvent<SyncStatus>('aarogya:sync-status', { detail: status }));
}

export function getSyncStatus(): SyncStatus { return status; }

async function tokenForSync(): Promise<string | null> {
  const { tokens } = readStoredAuth();
  if (!tokens?.accessToken) return null;
  try {
    const exp = JSON.parse(atob(tokens.accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000;
    if (Date.now() < exp - 30_000) return tokens.accessToken;
  } catch { return tokens.accessToken; }
  const refreshed = await refreshStoredAuth().catch(() => null);
  return refreshed?.accessToken || null;
}

async function pendingQueueCount(): Promise<number> {
  return (await db.encryptedQueue.where('status').anyOf(['pending', 'failed']).count()) + (await countPendingRequests());
}

export function runSync(): Promise<SyncStatus> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    if (!navigator.onLine) { publish({ waiting: (await pendingQueueCount()) + (await countPendingScreenings()) }); return status; }
    const waitingBefore = (await pendingQueueCount()) + (await countPendingScreenings());
    if (!waitingBefore) { publish({ waiting: 0, lastRunAt: Date.now(), error: undefined }); return status; }
    const token = await tokenForSync();
    if (!token) { publish({ waiting: waitingBefore }); return status; }
    publish({ running: true, error: undefined });
    let synced = 0;
    try {
      if (await db.encryptedQueue.where('status').anyOf(['pending', 'failed']).count()) {
        const result = await syncOfflineQueue(token);
        synced += result.syncedCount;
        for (const item of result.results || []) {
          if (item.type === 'patient_registration' && item.entityId && item.status !== 'failed' && item.status !== 'conflict') rememberSyncedPatient(item.clientMutationId, item.entityId);
        }
      }
      const screenings = await flushScreeningOutbox(token);
      synced += screenings.synced;
      synced += (await flushRequestOutbox(token)).synced;
      publish({ running: false, lastRunAt: Date.now(), lastSynced: synced, waiting: (await pendingQueueCount()) + screenings.waiting });
      if (synced) window.dispatchEvent(new CustomEvent('aarogya:synced', { detail: { synced } }));
    } catch (error) {
      publish({ running: false, lastRunAt: Date.now(), error: error instanceof Error ? error.message : 'Sync failed', waiting: (await pendingQueueCount()) + (await countPendingScreenings()) });
    }
    return status;
  })().finally(() => { inFlight = null; });
  return inFlight;
}

/** Starts automatic syncing once for the whole app. Safe to call more than once. */
export function startAutoSync(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  const kick = () => { void runSync(); };
  window.addEventListener('online', kick);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
  window.addEventListener('aarogya:auth-refreshed', kick);
  window.addEventListener('aarogya:queued', kick); // updates the waiting count right away (and sends at once if the network is actually back)
  navigator.serviceWorker?.addEventListener('message', (event) => { if (event.data?.type === 'aarogya-sync') kick(); });
  window.setInterval(() => { if (navigator.onLine) kick(); }, INTERVAL_MS);
  // Ask the browser for a periodic wake-up where supported (installed PWA on Android Chrome).
  void navigator.serviceWorker?.ready.then((registration: any) => registration?.periodicSync?.register('aarogya-sync', { minInterval: 15 * 60_000 })).catch(() => undefined);
  kick();
}
