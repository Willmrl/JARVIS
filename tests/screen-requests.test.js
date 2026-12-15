const test = require('node:test');
const assert = require('node:assert/strict');
const { getCachedGenAi, generateScreenContent } = require('../src/main/ai/gemini-fast-call');

test('screen requests recover from temporary overload and respect quota and cancellation', async (t) => {
  const request = { apiKey: 'screen-test', model: 'test-model', contents: 'test' };
  const client = await getCachedGenAi(request.apiKey);
  const generate = t.mock.method(client.models, 'generateContent', async () => ({ text: 'ok' }));
  generate.mock.mockImplementationOnce(async () => {
    throw Object.assign(new Error('UNAVAILABLE'), { status: 503 });
  });
  assert.equal((await generateScreenContent(request)).text, 'ok');
  assert.equal(generate.mock.callCount(), 2);

  for (const message of ['daily quota', 'Please retry in 30s']) {
    generate.mock.mockImplementationOnce(async () => {
      throw Object.assign(new Error(message), { status: 429 });
    });
    await assert.rejects(generateScreenContent(request), { message });
  }
  assert.equal(generate.mock.callCount(), 4);

  const controller = new AbortController();
  generate.mock.mockImplementationOnce(async ({ config }) => {
    assert.equal(config.abortSignal, controller.signal);
    setImmediate(() => controller.abort());
    throw Object.assign(new Error('busy'), { status: 429 });
  });
  await assert.rejects(generateScreenContent({
    ...request, config: { abortSignal: controller.signal },
  }), { name: 'AbortError' });
  assert.equal(generate.mock.callCount(), 5);
});
