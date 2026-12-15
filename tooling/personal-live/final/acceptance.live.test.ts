import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { createApiClient, type ApiClient } from '@/api/client';
import { signIn, signOut, getMe, getSettings, getPersonalSpace, listSessions, revokeSession } from '@/features/auth/auth-api';
import { probeSession } from '@/api/session';
import { setPlannerTimeZone } from '@/lib/dates/zone';
import { targetedChecks } from './targeted';
import { functionalChecks } from './functional';
import { repairChecks } from './repairs';
import { readChecks } from './reads';
import { runtimeChecks } from './runtime';
import { sourceChecks } from './sources';
import { sourceFollowup } from './source-followup';
import { membershipChecks, revocationChecks } from './membership';
import { completionChecks } from './completion';
import { expenseFollowup } from './expense-followup';

const contract = JSON.parse(fs.readFileSync('frontend-handoff/openapi.json', 'utf8'));
const validators = new Map<string, z.ZodType>();
function schemaResult(operation: string | undefined, status: number, body: unknown) {
  if (!operation) return { valid: null, reason: 'Missing operation trace' };
  const [method, path] = operation.split(' ');
  const schema = contract.paths[path]?.[method.toLowerCase()]?.responses?.[String(status)]?.content?.['application/json']?.schema;
  if (!schema) return { valid: null, reason: 'No JSON response schema for this status' };
  try {
    const key = `${operation} ${status}`;
    let validator = validators.get(key);
    if (!validator) {
      const definitions: Record<string, unknown> = {};
      const visit = (value: unknown) => {
        if (!value || typeof value !== 'object') return;
        const obj = value as Record<string, unknown>;
        if (typeof obj.$ref === 'string' && obj.$ref.startsWith('#/components/schemas/')) {
          const name = obj.$ref.slice('#/components/schemas/'.length);
          if (!(name in definitions)) { definitions[name] = contract.components.schemas[name]; visit(definitions[name]); }
        }
        for (const child of Object.values(obj)) visit(child);
      };
      visit(schema);
      const expanded = JSON.parse(JSON.stringify({ ...schema, $defs: definitions }).replaceAll('#/components/schemas/', '#/$defs/'));
      validator = z.fromJSONSchema(expanded);
      validators.set(key, validator);
    }
    const parsed = validator.safeParse(body);
    return parsed.success ? { valid: true } : { valid: false, issues: parsed.error.issues.map(i => ({ path: i.path.join('.'), code: i.code })).slice(0, 15) };
  } catch { return { valid: null, reason: 'Schema conversion unsupported; no validation claim' }; }
}

// Adapter verification only. No browser automation or E2E suite.
it('final Personal live deployment and authentication preflight', async () => {
  const origin = 'https://planexa.ir:8443';
  const requests: object[] = [];
  const identities: object[] = [];
  const phase = process.env.PERSONAL_FINAL_PHASE ?? 'authentication';
  const fixtures: Record<string, unknown>[] = [];
  const steps: object[] = [];
  const clients: ApiClient[] = [];
  const facts: object[] = [];
  const jars: Map<string, string>[] = [];
  const invocation = new AsyncLocalStorage<{ operation: string; adapter: string[] }>();
  let workflow = 'authentication';
  const save = () => {
    fs.mkdirSync('docs/personal-final-live-evidence', { recursive: true });
    fs.writeFileSync(`docs/personal-final-live-evidence/${phase}.json`, JSON.stringify({ observedAt: new Date().toISOString(), identities, steps, facts, fixtures, requests }, null, 2));
  };
  let next = 0;
  let queue = Promise.resolve();
  const known = ['d344c479-cb42-423b-83aa-fe1c88b95169', '70c7182a-9234-487f-9f62-de065e7317df'];
  for (const [index, prefix] of ['', 'SECOND_'].entries()) {
    const email = process.env[`API_LIVE_${prefix}EMAIL`];
    const password = process.env[`API_LIVE_${prefix}PASSWORD`];
    const identity = `client-${index + 1}`;
    if (!email || !password) { identities.push({ identity, authenticated: false, prerequisite: 'Designated ordinary QA credentials unavailable in existing process/file mechanism' }); continue; }
    const jar = new Map<string, string>();
    const raw = createApiClient({ origin: '', fetch: (input, init = {}) => {
      const call = invocation.getStore();
      const pending = queue.then(async () => {
      await new Promise(resolve => setTimeout(resolve, Math.max(0, next - Date.now())));
      next = Date.now() + 750;
      const url = new URL(String(input), origin);
      if (url.origin !== origin || url.pathname.startsWith('/api/v1/admin')) throw Error('Outside authorized Personal scope');
      const headers = new Headers(init.headers);
      headers.set('Origin', origin);
      if (jar.size) headers.set('Cookie', [...jar].map(([key, value]) => `${key}=${value}`).join('; '));
      const startedAt = new Date().toISOString();
      const response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(25_000) });
      const cookieAttributes: string[] = [];
      for (const line of response.headers.getSetCookie()) {
        const [pair, ...attributes] = line.split(';');
        const split = pair.indexOf('=');
        const key = pair.slice(0, split).trim(); const value = pair.slice(split + 1);
        if (!value || attributes.some(a => /^\s*Max-Age=0$/i.test(a))) jar.delete(key); else jar.set(key, value);
        cookieAttributes.push(attributes.map(a => a.trim()).join('; '));
      }
      if (response.status === 429 || response.status === 503) {
        const retry = response.headers.get('retry-after');
        const ms = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Date.parse(retry) - Date.now() : 60_000;
        next = Math.max(next, Date.now() + Math.max(0, ms));
      }
      const responseSchema = response.headers.get('content-type')?.includes('application/json') ? await response.clone().json().then(body => schemaResult(call?.operation, response.status, body)).catch(() => ({ valid: false, reason: 'Invalid JSON' })) : { valid: null, reason: 'Non-JSON response' };
      requests.push({ identity, workflow, operation: call?.operation, adapter: call?.adapter, method: (init.method ?? 'GET').toUpperCase(), path: url.pathname, inputClassification: init.body ? 'Owner-authorized synthetic fixture or reversible account setting; request body withheld' : 'Read; query values withheld', status: response.status, responseSchema, requestId: response.headers.get('x-request-id'), cookieAttributes, credentials: init.credentials, cache: init.cache, startedAt, recordedAt: new Date().toISOString() });
      save();
      return response;
      });
      queue = pending.then(() => undefined, () => undefined);
      return pending;
    } });
    const client = new Proxy(raw, { get(target, property) {
      if (property !== 'request') return Reflect.get(target, property);
      return (...args: Parameters<ApiClient['request']>) => invocation.run({ operation: `${args[0].toUpperCase()} ${args[1]}`, adapter: (new Error().stack ?? '').split('\n').filter(line => /src[\\/]/.test(line) && !line.includes('/api/client.')).slice(0, 4).map(line => line.trim().replaceAll(process.cwd(), '<client>')) }, () => Reflect.apply(target.request, target, args));
    } });
    try {
      await signIn(client, { email, password, rememberMe: false });
      const session = await probeSession(client);
      const me = await getMe(client);
      if (!session || !me.id) throw Error('Ordinary authenticated identity required');
      const settings = await getSettings(client);
      const space = await getPersonalSpace(client);
      identities.push({ identity, authenticated: true, retainedHistoricalOwner: me.id === known[index], authorization: 'Owner explicitly supplied two ordinary QA identities for this run', userId: me.id, spaceId: space?.id, sessionId: session.sessionId, timezone: settings.settings.timezone, locale: settings.settings.locale, sessionRestored: session.user.id === me.id });
      clients.push(client); jars.push(jar);
      if (index === 0) setPlannerTimeZone(settings.settings.timezone);
    } catch (error) {
      const e = error as { name?: string; code?: string; status?: number; requestId?: string };
      identities.push({ identity, authenticated: false, error: { name: e.name, code: e.code, status: e.status, requestId: e.requestId } });
    }
  }
  const step = async (name: string, run: () => Promise<void>) => {
    if (name.startsWith('Account export:')) { steps.push({ name, result: 'OWNER-DEFERRED', executed: false }); save(); return; }
    workflow = name; const first = requests.length;
    try { await run(); steps.push({ name, result: 'PASS', first, last: requests.length - 1, responseSchema: 'Production parsing and selected workflow assertions; not blanket JSON Schema certification' }); }
    catch (error) { const e = error as { name?: string; code?: string; status?: number; requestId?: string }; steps.push({ name, result: 'FAILED', first, last: requests.length - 1, error: { name: e.name, code: e.code, status: e.status, requestId: e.requestId } }); }
    save(); console.info(`[final-live] ${name}: ${(steps.at(-1) as { result: string }).result}`);
  };
  try {
    if (phase === 'targeted' && clients.length === 2) await targetedChecks({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'functional' && clients.length === 2) await functionalChecks({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'repairs' && clients.length === 2) await repairChecks({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'reads' && clients.length === 2) await readChecks({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'runtime' && clients.length === 2) await runtimeChecks({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'sources' && clients.length === 2) await sourceChecks({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'source-followup' && clients.length === 2) await sourceFollowup({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'membership' && clients.length === 2) await membershipChecks({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'revocation' && clients.length === 2) await revocationChecks({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'completion' && clients.length === 2) await completionChecks({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'expense-followup' && clients.length === 2) await expenseFollowup({ client: clients[0], secondary: clients[1], step, fixtures, record: fact => { facts.push(fact); save(); } });
    if (phase === 'sessions' && clients.length === 2) await step('Revoke only the exact temporary session created by this run', async () => {
      const current = clients[0]; const jar = jars[0];
      const firstSession = await probeSession(current); expect(firstSession).not.toBeNull();
      const firstCookies = new Map(jar); let secondCookies: Map<string, string> | undefined;
      const restoreJar = (cookies: Map<string, string>) => { jar.clear(); for (const [k, v] of cookies) jar.set(k, v); };
      try {
        await signIn(current, { email: process.env.API_LIVE_EMAIL!, password: process.env.API_LIVE_PASSWORD!, rememberMe: false });
        const secondSession = await probeSession(current); expect(secondSession).not.toBeNull(); expect(secondSession!.sessionId).not.toBe(firstSession!.sessionId);
        secondCookies = new Map(jar);
        const target = (await listSessions(current)).find(s => s.id === firstSession!.sessionId); expect(target).toBeTruthy();
        await revokeSession(current, target!.token);
        restoreJar(firstCookies);
        expect(await probeSession(current)).toBeNull();
        await expect(getSettings(current)).rejects.toMatchObject({ status: 401 });
        restoreJar(secondCookies); expect((await probeSession(current))?.sessionId).toBe(secondSession!.sessionId);
        facts.push({ check: 'Exact temporary session revocation', revokedSessionId: firstSession!.sessionId, survivingTemporarySessionId: secondSession!.sessionId, revokedCookieDenied: true, survivingSessionActive: true, otherSessionsRevoked: false, tokenRecorded: false }); save();
      } finally { if (secondCookies) restoreJar(secondCookies); }
    });
  } finally {
    for (const [index, client] of clients.entries()) {
      if (jars[index].size) await signOut(client).catch((error: { status?: number }) => identities.push({ identity: `client-${index + 1}`, signOutFailure: error.status }));
      await probeSession(client).then(session => identities.push({ identity: `client-${index + 1}`, loggedOut: session === null })).catch(() => {});
    }
  }
  fs.mkdirSync('docs/personal-final-live-evidence', { recursive: true });
  save();
  console.info(JSON.stringify({ identities, requests: requests.length }));
});
