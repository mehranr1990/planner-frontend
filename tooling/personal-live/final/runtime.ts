import { expect } from 'vitest';
import { createApiPersonalGapServices } from '@/data/api/api-personal-gap-services';
import { createApiFocus } from '@/data/api/api-focus';
import { encodeVoiceWav } from '@/features/sheets/voice-wav';
import type { Context } from './targeted';
export async function runtimeChecks({ client, secondary, step, fixtures, record }: Context) {
  const api = createApiPersonalGapServices(client);
  const key = () => ({ 'Idempotency-Key': crypto.randomUUID() });
  const rev = (revision: number) => ({ 'If-Match': `"${revision}"` });
  const ticketId = 'ec7e67d6-25dc-40ca-8cdc-aa6202d6518b';
  let evidenceId: string | undefined;
  const bytes = '[QA] Harmless final Personal scanner lifecycle fixture. No private contents.\n';
  await step('C06 real synthetic evidence upload and authoritative availability', async () => {
    const uploaded = await api.support.createTicketsByIdEvidence({ path: { id: ticketId }, header: key(), body: { filename: '[QA] final-personal-safe.txt', mediaType: 'text/plain', base64: Buffer.from(bytes).toString('base64') } });
    evidenceId = uploaded.id; fixtures.push({ kind: 'support-evidence', id: uploaded.id, ticketId, owner: 'client-1', preserve: true });
    const ticket = await api.support.getTicketsById({ path: { id: ticketId } });
    const evidence = ticket.evidence.find(e => e.id === uploaded.id); expect(evidence).toBeTruthy();
    record({ check: 'Evidence initial', id: uploaded.id, status: evidence?.status, downloadEligible: evidence?.downloadEligible, scannerProviderAttested: false });
  });
  await step('C08 synthetic Voice upload diagnostic and production detach recovery', async () => {
    const wav = encodeVoiceWav([new Float32Array(1600)], 16000);
    // These two calls mirror component-only Voice upload transport. They are
    // diagnostics, not claimed as execution of the rendered production caller.
    const upload = (await client.request('post', '/api/v1/files/voice/uploads', { header: key(), body: { filename: '[QA] final-silence.wav', mimeType: 'audio/wav', expectedSize: wav.size } })).data;
    const complete = (await client.request('post', '/api/v1/files/voice/{id}/complete', { path: { id: upload.id }, body: wav })).data;
    expect(complete.status).toBe('READY');
    fixtures.push({ kind: 'synthetic-voice-file', id: upload.id, owner: 'client-1', preserve: true, cleanupAuthorizedForThisNewSyntheticFile: true });
    let capture = await api.captures.create({ header: key(), body: { type: 'VOICE_MEMO', voiceFileId: upload.id, text: '[QA] synthetic silence only', origin: 'voice' } });
    fixtures.push({ kind: 'capture', id: capture.id, owner: 'client-1', preserve: true });
    capture = await api.captures.updateById({ path: { id: capture.id }, header: rev(capture.revision), body: { voiceFileId: null } });
    expect(capture.voiceFileId).toBeNull();
    const first = await api.captures.getByIdVoiceCleanup({ path: { id: capture.id } });
    const receipt = first.items.find(i => i.fileId === upload.id); expect(receipt).toBeTruthy();
    record({ check: 'Voice cleanup initial', captureId: capture.id, operationId: receipt?.id, state: receipt?.state, attempts: receipt?.attempts, uploadCalls: 'Diagnostic only; component caller not executed' });
    await expect(createApiPersonalGapServices(secondary).captures.getByIdVoiceCleanup({ path: { id: capture.id } })).rejects.toMatchObject({ status: 404 });
  });
  await step('In-app notification test request acceptance only', async () => {
    const result = await api.notificationTests.create({ header: key(), body: { channel: 'IN_APP' } });
    record({ check: 'Notification test', accepted: true, responseKeys: Object.keys(result), deliveryProven: false });
  });
  await step('Focus natural lease expiry real recovery and terminal persistence', async () => {
    const repo = () => createApiFocus(client).focusRecovery!;
    let session = await repo().create(`[QA] Final Personal natural lease ${new Date().toISOString()}`);
    fixtures.push({ kind: 'focus-session', id: session.id, owner: 'client-1', preserve: true });
    session = await repo().command(session, 'START', crypto.randomUUID());
    record({ check: 'Focus lease waiting', id: session.id, initialRecoveryState: session.recoveryState, startedAt: new Date().toISOString(), method: 'Dedicated ordinary session left idle; no service restart, fault injection or clock manipulation' });
    await new Promise(resolve => setTimeout(resolve, 31_000));
    record({ check: 'Focus lease waiting checkpoint', id: session.id, elapsedMinimumSeconds: 31 });
    await new Promise(resolve => setTimeout(resolve, 31_000));
    const expired = await repo().get(session.id); expect(expired.recoveryState).toBe('INTERRUPTED');
    const recovered = await repo().command(expired, 'RECOVER', crypto.randomUUID());
    expect(recovered.workMs).toBe(expired.workMs);
    const finished = await repo().command(recovered, 'FINISH', crypto.randomUUID()); expect((await repo().get(finished.id)).state).toBe('FINISHED');
    record({ check: 'Focus natural lease', id: session.id, expiredRecoveryState: expired.recoveryState, recoveredState: recovered.state, offlineGapNotAccrued: recovered.workMs === expired.workMs, finalState: finished.state });
  });
  await step('C06 final scan state authorized bytes and foreign denial', async () => {
    expect(evidenceId).toBeTruthy();
    const ticket = await api.support.getTicketsById({ path: { id: ticketId } }); const evidence = ticket.evidence.find(e => e.id === evidenceId)!;
    record({ check: 'Evidence final', id: evidence.id, status: evidence.status, downloadEligible: evidence.downloadEligible, scannerProviderAttested: false });
    if (evidence.status === 'AVAILABLE' && evidence.downloadEligible) {
      const file = await api.support.getTicketsByIdEvidence({ path: { id: ticketId }, query: { evidenceId: evidence.id } });
      expect(await (file as Blob).text()).toBe(bytes);
      await expect(createApiPersonalGapServices(secondary).support.getTicketsByIdEvidence({ path: { id: ticketId }, query: { evidenceId: evidence.id } })).rejects.toMatchObject({ status: 404 });
      record({ check: 'Evidence authorized download', actualBytesMatched: true, foreignDenied: true, contentRecorded: false });
    }
  });
  await step('C08 durable Voice receipt fresh adapter identity and worker state', async () => {
    const capture = fixtures.find(f => f.kind === 'capture')!;
    const receipts = await createApiPersonalGapServices(client).captures.getByIdVoiceCleanup({ path: { id: capture.id as string } });
    expect(receipts.items.length).toBeGreaterThan(0);
    record({ check: 'Voice cleanup final', captureId: capture.id, receipts: receipts.items.map(i => ({ id: i.id, state: i.state, attempts: i.attempts })), retryExecuted: false, retryReason: 'Only genuine FAILED receipt may be retried; no forced failures' });
  });
}
