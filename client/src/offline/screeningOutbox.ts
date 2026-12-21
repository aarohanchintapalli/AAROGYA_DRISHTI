import { db, ScreeningOutboxItem } from '../db/aarogyaDb';
import { bufferToBase64, base64ToBuffer, decryptPayload, encryptPayload } from './cryptoQueue';

/*
 * Screenings taken without internet. The photo is encrypted on this device and uploaded with the same clientId
 * to POST /api/ai/analyze once the connection is back; the server then runs the full analysis and saves the record
 * in the patient's history. The server's clientId check makes every retry idempotent (Invariant 4).
 */

const SYNCED_PATIENTS_KEY = 'aarogya_synced_patient_ids';

export async function queueOfflineScreening(item: {
  clientId: string;
  patientId?: string;
  pendingPatientMutationId?: string;
  patientLabel?: string;
  language: string;
  consent?: ScreeningOutboxItem['consent'];
  photo: Blob;
  localResult?: unknown;
}): Promise<void> {
  const existing = await db.screeningOutbox.where('clientId').equals(item.clientId).first();
  if (existing) return;
  const encrypted = await encryptPayload({ photo: bufferToBase64(await item.photo.arrayBuffer()) });
  await db.screeningOutbox.add({
    clientId: item.clientId,
    patientId: item.patientId,
    pendingPatientMutationId: item.pendingPatientMutationId,
    patientLabel: item.patientLabel,
    language: item.language,
    consent: item.consent,
    photo: { ciphertext: encrypted.ciphertext, iv: encrypted.iv, salt: encrypted.salt, mimeType: item.photo.type || 'image/jpeg' },
    localResult: item.localResult,
    status: 'pending',
    attempts: 0,
    createdAt: Date.now(),
  });
  window.dispatchEvent(new Event('aarogya:queued'));
  void requestBackgroundSync();
}

export async function countPendingScreenings(): Promise<number> {
  return db.screeningOutbox.where('status').anyOf(['pending', 'failed', 'uploading']).count();
}

export async function listOutbox(): Promise<ScreeningOutboxItem[]> {
  return db.screeningOutbox.orderBy('createdAt').reverse().limit(100).toArray();
}

/** Remembers the server patient ID of a patient that was registered offline, so their offline screenings can upload. */
export function rememberSyncedPatient(mutationId: string, patientId: string): void {
  try {
    const map = JSON.parse(localStorage.getItem(SYNCED_PATIENTS_KEY) || '{}');
    map[mutationId] = patientId;
    localStorage.setItem(SYNCED_PATIENTS_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
}

function syncedPatientId(mutationId?: string): string | undefined {
  if (!mutationId) return undefined;
  try { return JSON.parse(localStorage.getItem(SYNCED_PATIENTS_KEY) || '{}')[mutationId]; } catch { return undefined; }
}

async function post(path: string, token: string, body: BodyInit, json = false): Promise<{ status: number; payload: any }> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
    body,
  });
  return { status: response.status, payload: await response.json().catch(() => null) };
}

/**
 * Uploads every waiting screening. Returns how many were saved. Network errors leave items pending for the next try;
 * a rejected item (for example missing consent) is marked failed with the server's message and retried later.
 */
export async function flushScreeningOutbox(token: string): Promise<{ synced: number; waiting: number }> {
  const items = await db.screeningOutbox.where('status').anyOf(['pending', 'failed', 'uploading']).toArray();
  let synced = 0;
  for (const item of items) {
    const patientId = item.patientId || syncedPatientId(item.pendingPatientMutationId);
    if (!patientId || !item.photo) continue; // the patient's own registration has not synced yet
    await db.screeningOutbox.update(item.id!, { status: 'uploading', patientId });
    try {
      if (item.consent && !item.consent.recorded) {
        const consent = await post('/api/v1/consent', token, JSON.stringify({ patientId, purpose: item.consent.purpose, language: item.consent.language, ...(item.consent.witnessName ? { witnessName: item.consent.witnessName } : {}) }), true);
        if (consent.status >= 400) throw Object.assign(new Error(consent.payload?.error?.message || 'Consent could not be saved'), { status: consent.status });
        await db.screeningOutbox.update(item.id!, { consent: { ...item.consent, recorded: true } });
      }
      const { photo } = await decryptPayload<{ photo: string }>(item.photo);
      const form = new FormData();
      form.append('image', new Blob([base64ToBuffer(photo)], { type: item.photo.mimeType }), 'oral-photo.jpg');
      form.append('patientId', patientId);
      form.append('consentGiven', 'true');
      form.append('clientId', item.clientId);
      form.append('language', item.language);
      const result = await post('/api/ai/analyze', token, form);
      if (result.status >= 400 || !result.payload?.success) throw Object.assign(new Error(result.payload?.error?.message || 'Upload failed'), { status: result.status });
      // Saved on the server: drop the encrypted photo from this device.
      await db.screeningOutbox.update(item.id!, { status: 'synced', photo: null, screeningId: result.payload.data?.screeningId, syncedAt: Date.now(), lastError: undefined });
      synced += 1;
    } catch (error) {
      const status = (error as { status?: number }).status;
      const offline = !status;
      await db.screeningOutbox.update(item.id!, {
        status: offline ? 'pending' : 'failed',
        attempts: item.attempts + 1,
        lastError: offline ? undefined : (error instanceof Error ? error.message : 'Upload failed').slice(0, 200),
      });
      if (offline || status === 401) break; // stop this round; the next round retries with a fresh token
    }
  }
  return { synced, waiting: await countPendingScreenings() };
}

/** Asks the browser to wake the service worker when the connection returns (Chrome / Android). */
export async function requestBackgroundSync(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker?.ready;
    await (registration as any)?.sync?.register('aarogya-sync');
  } catch { /* not supported: the app syncs when it is next opened or comes online */ }
}
