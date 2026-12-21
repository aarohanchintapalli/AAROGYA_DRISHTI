import { db, RequestOutboxItem } from '../db/aarogyaDb';
import { decryptPayload, encryptPayload } from './cryptoQueue';

/*
 * Offline actions for every role (patients, doctors, admins, field workers). Only endpoints the server replays safely
 * are queued: each carries a mutation ID the server checks in its sync ledger (Invariant 4), or is idempotent by
 * nature (deleting a slot, marking a notification read). The JSON body is AES-GCM encrypted on this device.
 * Live actions (video calls, logins, uploads, consent) are never queued.
 */
interface ReplayRule { method: string; pattern: RegExp; needsMutationId: boolean; label: string }
const RULES: ReplayRule[] = [
  { method: 'POST', pattern: /^\/api\/v1\/appointments$/, needsMutationId: true, label: 'appointment_book' },
  { method: 'POST', pattern: /^\/api\/v1\/appointments\/[^/]+\/cancel$/, needsMutationId: true, label: 'appointment_cancel' },
  { method: 'PATCH', pattern: /^\/api\/v1\/appointments\/[^/]+\/respond-new-time$/, needsMutationId: true, label: 'appointment_reply' },
  { method: 'POST', pattern: /^\/api\/v1\/appointments\/[^/]+\/doctor-response$/, needsMutationId: true, label: 'appointment_doctor_reply' },
  { method: 'POST', pattern: /^\/api\/v1\/appointments\/[^/]+\/reschedule$/, needsMutationId: true, label: 'appointment_reschedule' },
  { method: 'POST', pattern: /^\/api\/v1\/consultations\/doctor\/availability(\/range)?$/, needsMutationId: true, label: 'availability_add' },
  { method: 'DELETE', pattern: /^\/api\/v1\/consultations\/doctor\/availability\/[^/]+$/, needsMutationId: false, label: 'availability_remove' },
  { method: 'POST', pattern: /^\/api\/v1\/consultation-sessions\/[^/]+\/end$/, needsMutationId: true, label: 'consultation_end' },
  { method: 'POST', pattern: /^\/api\/v1\/patients$/, needsMutationId: true, label: 'patient_register' },
  { method: 'POST', pattern: /^\/api\/v1\/notifications\/read-all$/, needsMutationId: false, label: 'notifications_read' },
  { method: 'PATCH', pattern: /^\/api\/v1\/notifications\/[^/]+\/read$/, needsMutationId: false, label: 'notifications_read' },
  { method: 'POST', pattern: /^\/api\/v1\/notifications\/[^/]+\/read$/, needsMutationId: false, label: 'notifications_read' },
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function storedUserId(): string {
  try { const u = JSON.parse(localStorage.getItem('aarogya_user') || '{}'); return u.userId || u.id || 'anon'; } catch { return 'anon'; }
}

/** The rule and mutation key if this request may be queued while offline, otherwise null. */
export function offlineReplayable(method: string, path: string, body: unknown): { label: string; key: string } | null {
  const upper = method.toUpperCase();
  const rule = RULES.find((r) => r.method === upper && r.pattern.test(path.split('?')[0]));
  if (!rule) return null;
  let parsed: any = {};
  if (typeof body === 'string') { try { parsed = JSON.parse(body); } catch { return null; } } else if (body != null) return null; // FormData/blobs are not queued here
  const mutationId = [parsed.mutationId, parsed.clientMutationId, parsed.idempotencyKey].find((value) => typeof value === 'string' && UUID.test(value));
  if (rule.needsMutationId && !mutationId) return null;
  return { label: rule.label, key: mutationId || `${upper} ${path}` };
}

export async function queueOfflineRequest(method: string, path: string, body: string | undefined, label: string, key: string): Promise<void> {
  if (await db.requestOutbox.where('mutationKey').equals(key).first()) return;
  const encrypted = await encryptPayload({ body: body ?? null });
  await db.requestOutbox.add({ mutationKey: key, method: method.toUpperCase(), path, label, body: { ciphertext: encrypted.ciphertext, iv: encrypted.iv, salt: encrypted.salt }, userId: storedUserId(), status: 'pending', attempts: 0, createdAt: Date.now() });
  window.dispatchEvent(new Event('aarogya:queued'));
  try { const registration: any = await navigator.serviceWorker?.ready; await registration?.sync?.register('aarogya-sync'); } catch { /* not supported */ }
}

export async function countPendingRequests(): Promise<number> {
  return db.requestOutbox.where('status').anyOf(['pending', 'failed']).count();
}

export async function listRequestOutbox(): Promise<RequestOutboxItem[]> {
  return db.requestOutbox.orderBy('createdAt').reverse().limit(100).toArray();
}

/** Replays queued actions in the order they were made. Only the signed-in user's own actions are sent. */
export async function flushRequestOutbox(token: string): Promise<{ synced: number }> {
  const me = storedUserId();
  const items = (await db.requestOutbox.where('status').anyOf(['pending', 'failed']).toArray()).sort((a, b) => a.createdAt - b.createdAt);
  let synced = 0;
  for (const item of items) {
    if (item.userId !== me) continue;
    try {
      const { body } = await decryptPayload<{ body: string | null }>(item.body);
      const response = await fetch(item.path, {
        method: item.method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body } : {}),
      });
      const payload = await response.json().catch(() => null);
      // 404 on a delete / read-mark means it is already done.
      if (response.ok || (response.status === 404 && !item.label.startsWith('appointment_book'))) {
        await db.requestOutbox.update(item.id!, { status: 'synced', syncedAt: Date.now(), lastError: undefined });
        synced += 1;
      } else if (response.status === 401) {
        break; // next round, with a refreshed token
      } else {
        await db.requestOutbox.update(item.id!, { status: 'failed', attempts: item.attempts + 1, lastError: String(payload?.error?.message || `Request failed (${response.status})`).slice(0, 200) });
      }
    } catch {
      await db.requestOutbox.update(item.id!, { status: 'pending', attempts: item.attempts + 1 });
      break; // still offline
    }
  }
  return { synced };
}
