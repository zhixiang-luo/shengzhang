// Exercise the compiled app on a private ephemeral port with a mock provider.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { voiceParseResponseSchema } from '@shengzhang/contracts';

Object.assign(process.env, {
  NODE_ENV: 'test',
  VOICE_PROVIDER: 'mock',
  ANALYTICS_ENABLED: 'false',
  VOICE_DAILY_LIMIT: '3',
});
const { buildApp } = await import('../dist/app.js');
const app = buildApp();
try {
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const health = await fetch(address + '/health', { signal: AbortSignal.timeout(5000) });
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');
  for (const version of ['0.3.3', '0.3.4', '0.3.5']) {
    const policy = await app.inject({
      method: 'GET', url: '/v1/app/update-policy?platform=android&currentVersion=' + version,
    });
    assert.equal(policy.statusCode, 200);
    assert.equal(policy.json().currentVersion, version);
  }
  const legacy = { installationId: randomUUID(), transcript: '测试', categories: [] };
  const current = { ...legacy, operationId: randomUUID(), supportsVoiceReview: true };
  const send = (payload) => app.inject({
    method: 'POST', url: '/v1/voice/parse-transcript', payload,
  });
  async function batch(payload) {
    const response = await send(payload);
    assert.equal(response.statusCode, 200);
    return voiceParseResponseSchema.parse(response.json()).requestId;
  }
  // An old client can intentionally say the same thing twice. A new client
  // retrying one operation must recover its batch ID without using a fourth slot.
  assert.notEqual(await batch(legacy), await batch(legacy));
  assert.equal(await batch(current), await batch(current));
  assert.equal((await send({ ...current, operationId: randomUUID() })).statusCode, 429);
  console.log('Compiled API OK: health, Android policy, legacy requests, retry and quota');
} finally {
  await app.close();
}
