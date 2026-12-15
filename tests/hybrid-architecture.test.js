const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ConfigStore } = require('../src/main/config-store');
const {
  NvidiaNimClient,
  SharedRpmLimiter,
  parseRetryAfterMs,
} = require('../src/main/ai/nvidia-nim-client');
const {
  createFrameGeometry,
  mapPointToNorm1000,
  hasGeometryChanged,
} = require('../src/main/tools/coordinate-mapper');
const {
  AutonomousScreenAgent,
  validateAndNormalizeDecision,
} = require('../src/main/ai/autonomous-agent');
const {
  FUNCTION_DECLARATIONS,
  getLiveFunctionDeclarations,
} = require('../src/main/tools/tool-declarations');
const { ComputerUseBroker } = require('../src/main/ai/computer-use-broker');
const { LiveSessionManager } = require('../src/main/ai/live-session');
const { ToolExecutor } = require('../src/main/tools/tool-executor');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-hybrid-'));
}

// ============================================================================
// PHASE 1: ConfigStore & NvidiaNimClient
// ============================================================================

test('ConfigStore defaults cuProvider=gemini, cuRpmLimit=36, sanitizes NIM settings, and protects NVIDIA_API_KEY via DPAPI', () => {
  const dir = makeTempDir();
  const prevEnv = {
    NVIDIA_API_KEY: process.env.NVIDIA_API_KEY,
    JARVIS_CU_PROVIDER: process.env.JARVIS_CU_PROVIDER,
    NVIDIA_NIM_BASE_URL: process.env.NVIDIA_NIM_BASE_URL,
    JARVIS_CU_MODEL: process.env.JARVIS_CU_MODEL,
    JARVIS_CU_FAST_MODEL: process.env.JARVIS_CU_FAST_MODEL,
    JARVIS_CU_RPM_LIMIT: process.env.JARVIS_CU_RPM_LIMIT,
  };

  delete process.env.NVIDIA_API_KEY;
  delete process.env.JARVIS_CU_PROVIDER;
  delete process.env.NVIDIA_NIM_BASE_URL;
  delete process.env.JARVIS_CU_MODEL;
  delete process.env.JARVIS_CU_FAST_MODEL;
  delete process.env.JARVIS_CU_RPM_LIMIT;

  try {
    const store = new ConfigStore(dir);
    const cfg = store.getConfig();
    assert.equal(cfg.cuProvider, 'gemini');
    assert.equal(cfg.cuModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
    assert.equal(cfg.cuFastModel, '');
    assert.equal(cfg.cuRpmLimit, 36);
    assert.equal(cfg.nvidiaNimBaseUrl, 'https://integrate.api.nvidia.com/v1');
    assert.equal(cfg.liveNonBlockingEnabled, true);

    store.updateConfig({
      cuProvider: 'invalid-provider',
      cuRpmLimit: 999,
      nvidiaNimBaseUrl: 'https://nim.example.com/v1///',
      cuModel: '  qwen/qwen3.8-27b  ',
    });
    const updated = store.getConfig();
    assert.equal(updated.cuProvider, 'gemini');
    assert.equal(updated.cuRpmLimit, 120);
    assert.equal(updated.nvidiaNimBaseUrl, 'https://nim.example.com/v1');
    assert.equal(updated.cuModel, 'qwen/qwen3.8-27b');

    const secret = 'nvapi-test-secret-1234567890';
    const pub = store.setNvidiaApiKey(secret);
    assert.equal(pub.hasNvidiaApiKey, true);
    assert.ok(pub.maskedNvidiaApiKey.startsWith('nvapi-'));
    assert.ok(!JSON.stringify(pub).includes(secret), 'Public state must never expose raw NVIDIA_API_KEY');

    const envText = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    if (process.platform === 'win32') {
      assert.match(envText, /NVIDIA_API_KEY=dpapi:/);
    }

    const reloaded = new ConfigStore(dir);
    assert.equal(reloaded.getNvidiaApiKey(), secret);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('NvidiaNimClient handles listModels, /chat/completions vision JSON, 429 Retry-After, timeout, abort, and secret redaction', async () => {
  const dir = makeTempDir();
  const prevNvidiaKey = process.env.NVIDIA_API_KEY;
  try {
    const store = new ConfigStore(dir);
    store.updateConfig({
      cuProvider: 'nvidia',
      cuModel: 'qwen/qwen3.8-27b',
      cuRpmLimit: 36,
      nvidiaNimBaseUrl: 'https://nim.mock.local/v1',
    });
    const fakeKey = 'nvapi-super-secret-value-999';
    store._nvidiaKeyCache = { stored: fakeKey, key: fakeKey };
    process.env.NVIDIA_API_KEY = fakeKey;

    const calls = [];
    let attemptNum = 0;

    const client = new NvidiaNimClient({
      configStore: store,
      timeoutMs: 1200,
      maxRetries: 2,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (url.endsWith('/models')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ data: [{ id: 'qwen/qwen3.8-27b' }] }),
          };
        }
        attemptNum += 1;
        if (attemptNum === 1) {
          return {
            ok: false,
            status: 429,
            headers: new Map([['retry-after', '0.05']]),
            text: async () => `rate limit hit for ${fakeKey}`,
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: '{"action":"click","coordinate_space":"norm_1000","x":500,"y":500}',
                },
              },
            ],
            usage: { total_tokens: 42 },
          }),
        };
      },
    });

    assert.equal(parseRetryAfterMs('2'), 2000);
    assert.equal(parseRetryAfterMs('invalid'), null);

    const models = await client.listModels();
    assert.equal(models.length, 1);
    assert.equal(models[0].id, 'qwen/qwen3.8-27b');

    const res = await client.generateVisionJson({
      systemPrompt: 'sys',
      userText: 'click center',
      imageBase64: 'ZmFrZV9pbWFnZQ==',
    });
    assert.equal(res.retried, true);
    assert.equal(res.model, 'qwen/qwen3.8-27b');
    assert.match(res.text, /"norm_1000"/);

    const postCall = calls.find((c) => c.url.endsWith('/chat/completions'));
    assert.ok(postCall);
    assert.equal(postCall.init.headers.Authorization, `Bearer ${fakeKey}`);
    const parsedBody = JSON.parse(postCall.init.body);
    assert.equal(parsedBody.messages[1].content[1].image_url.url, 'data:image/jpeg;base64,ZmFrZV9pbWFnZQ==');

    // Shared RPM limiter + AbortSignal during RPM wait
    let fakeNow = 10000;
    const limiter = new SharedRpmLimiter({ rpmLimit: 2, windowMs: 60000, nowFn: () => fakeNow });
    await limiter.acquire();
    await limiter.acquire();
    assert.equal(limiter.getUsedCount(), 2);

    const abortDuringWait = new AbortController();
    setTimeout(() => abortDuringWait.abort(), 30);
    await assert.rejects(
      () => limiter.acquire(abortDuringWait.signal),
      (err) => err.name === 'AbortError'
    );

    // Timeout + secret redaction on non-retryable 401 error
    const errClient = new NvidiaNimClient({
      configStore: store,
      timeoutMs: 1000,
      maxRetries: 0,
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        headers: new Map(),
        text: async () => `invalid key ${fakeKey} with data:image/jpeg;base64,ABCDEF`,
      }),
    });
    await assert.rejects(
      () =>
        errClient.generateVisionJson({
          systemPrompt: 's',
          userText: 'u',
          imageBase64: 'ZmFrZQ==',
        }),
      (err) => !err.message.includes(fakeKey) && !err.message.includes('ABCDEF')
    );

    const timeoutClient = new NvidiaNimClient({
      configStore: store,
      timeoutMs: 1000,
      maxRetries: 0,
      fetchImpl: async (_url, init) => {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          });
        });
      },
    });
    const callerAc = new AbortController();
    setTimeout(() => callerAc.abort(), 25);
    await assert.rejects(
      () =>
        timeoutClient.generateVisionJson({
          systemPrompt: 's',
          userText: 'u',
          imageBase64: 'ZmFrZQ==',
          signal: callerAc.signal,
        }),
      (err) => err.name === 'AbortError'
    );
  } finally {
    if (prevNvidiaKey === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = prevNvidiaKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// PHASE 2: coordinate-mapper.js & AutonomousScreenAgent (NIM + safety)
// ============================================================================

test('coordinate-mapper handles 1080p, 4K, DPI scaling, zoomed crop bounds, edge 0/1000, and rejects ambiguous/out-of-range coords', () => {
  const geom1080 = createFrameGeometry({
    screenshot: { width: 1152, height: 648, rawWidth: 1920, rawHeight: 1080 },
    foregroundWindow: { title: 'Notepad', pid: 100 },
  });
  const normEdge0 = mapPointToNorm1000({ x: 0, y: 1000, coordinateSpace: 'norm_1000', geometry: geom1080 });
  assert.equal(normEdge0.valid, true);
  assert.equal(normEdge0.absX, 0);
  assert.equal(normEdge0.absY, 65535);

  const imgCenter = mapPointToNorm1000({ x: 576, y: 324, coordinateSpace: 'image_px', geometry: geom1080 });
  assert.equal(imgCenter.valid, true);
  assert.equal(imgCenter.x, 500);
  assert.equal(imgCenter.y, 500);

  const geom4kDpi = createFrameGeometry({
    screenshot: { width: 1152, height: 648, rawWidth: 3840, rawHeight: 2160 },
    dpiScale: 1.5,
  });
  const scr4k = mapPointToNorm1000({ x: 1920, y: 1080, coordinateSpace: 'screen_px', geometry: geom4kDpi });
  assert.equal(scr4k.valid, true);
  assert.equal(scr4k.x, 500);
  assert.equal(scr4k.y, 500);

  const geomCrop = createFrameGeometry({
    screenshot: {
      width: 1000,
      height: 1000,
      rawWidth: 1920,
      rawHeight: 1080,
      regionBounds: { left: 400, top: 200, right: 800, bottom: 600 },
    },
  });
  assert.equal(geomCrop.isCropped, true);
  const cropMid = mapPointToNorm1000({ x: 500, y: 500, coordinateSpace: 'image_px', geometry: geomCrop });
  assert.equal(cropMid.valid, true);
  assert.equal(cropMid.x, 600);
  assert.equal(cropMid.y, 400);

  // Never guess pixels when declared as norm_1000 and out of range
  const badNorm = mapPointToNorm1000({ x: 1500, y: 200, coordinateSpace: 'norm_1000', geometry: geom1080 });
  assert.equal(badNorm.valid, false);

  // Reject missing or unknown coordinate space
  const missingSpace = mapPointToNorm1000({ x: 500, y: 500, coordinateSpace: '', geometry: geom1080 });
  assert.equal(missingSpace.valid, false);
  const unknownSpace = mapPointToNorm1000({ x: 500, y: 500, coordinateSpace: 'mystery_space', geometry: geom1080 });
  assert.equal(unknownSpace.valid, false);

  // Detect foreground/resolution change
  const geomChanged = createFrameGeometry({
    screenshot: { width: 1152, height: 648, rawWidth: 1920, rawHeight: 1080 },
    foregroundWindow: { title: 'Chrome', pid: 200 },
  });
  assert.equal(hasGeometryChanged(geom1080, geomChanged), true);
  assert.equal(hasGeometryChanged(geom1080, geom1080), false);
});

test('AutonomousScreenAgent routes NIM decisions/verification, repairs invalid JSON once, blocks bad coords with 0 clicks, and recaptures on stale geometry', async () => {
  const dir = makeTempDir();
  const prevNvidiaKey = process.env.NVIDIA_API_KEY;
  try {
    const store = new ConfigStore(dir);
    store.updateConfig({ cuProvider: 'nvidia', cuModel: 'qwen/qwen3.8-27b', cuRpmLimit: 36 });
    const fakeKey = 'nvapi-agent-test-key-123';
    store._nvidiaKeyCache = { stored: fakeKey, key: fakeKey };
    process.env.NVIDIA_API_KEY = fakeKey;

    const clicks = [];
    let fgTitle = 'Notepad';
    let fgPid = 101;
    let nimTurn = 0;

    const fakeNim = {
      generateVisionJson: async ({ systemPrompt }) => {
        if (systemPrompt.includes('dogrulayicisisin')) {
          return {
            text: JSON.stringify({ verified: true, missing: '', next_hint: '' }),
            model: 'qwen/qwen3.8-27b',
            waitedMs: 0,
            retried: false,
            staleFrameRisk: false,
          };
        }
        nimTurn += 1;
        if (nimTurn === 1) {
          // Invalid output: missing coordinate_space -> triggers 1 repair attempt
          return {
            text: JSON.stringify({ action: 'click', x: 300, y: 400, thought: 'Eksik alan' }),
            model: 'qwen/qwen3.8-27b',
            waitedMs: 0,
            retried: false,
            staleFrameRisk: false,
          };
        }
        if (nimTurn === 2) {
          // Repaired output, but staleFrameRisk=true AND foreground window changed -> must NOT click!
          fgTitle = 'Unexpected Popup';
          fgPid = 999;
          return {
            text: JSON.stringify({
              action: 'click',
              coordinate_space: 'norm_1000',
              x: 300,
              y: 400,
              thought: 'Tamam',
            }),
            model: 'qwen/qwen3.8-27b',
            waitedMs: 5000,
            retried: true,
            staleFrameRisk: true,
          };
        }
        if (nimTurn === 3) {
          return {
            text: JSON.stringify({
              action: 'click',
              coordinate_space: 'norm_1000',
              x: 520,
              y: 480,
              thought: 'Yeni karede tikla',
            }),
            model: 'qwen/qwen3.8-27b',
            waitedMs: 0,
            retried: false,
            staleFrameRisk: false,
          };
        }
        return {
          text: JSON.stringify({
            action: 'done',
            subgoals: [{ step: 'Dugmeye tiklandi', done: true }],
            verified_evidence: 'Tiklama tamamlandi',
            summary: 'Hedef basariyla tamamlandi.',
          }),
          model: 'qwen/qwen3.8-27b',
          waitedMs: 0,
          retried: false,
          staleFrameRisk: false,
        };
      },
    };

    let shotIdx = 0;
    const agent = new AutonomousScreenAgent({
      configStore: store,
      nvidiaClient: fakeNim,
      guiController: {
        getState: async () => ({
          cursor: { x: 500, y: 500, screenWidth: 1920, screenHeight: 1080 },
          foreground: { title: fgTitle, processName: 'app', pid: fgPid },
          windows: [],
        }),
        getForegroundWindow: async () => ({ title: fgTitle, processName: 'app', pid: fgPid }),
        captureAndState: async () => {
          shotIdx += 1;
          return {
            state: {
              cursor: { x: 500, y: 500, screenWidth: 1920, screenHeight: 1080 },
              foreground: { title: fgTitle, processName: 'app', pid: fgPid },
              windows: [],
            },
            screenshot: {
              base64: 'ZmFrZQ==',
              mimeType: 'image/jpeg',
              width: 1152,
              height: 648,
              rawWidth: 1920,
              rawHeight: 1080,
              diffFingerprint: new Uint8Array(48 * 48 * 3).fill(shotIdx * 30),
            },
          };
        },
        mouseClick: async (x, y) => {
          clicks.push({ x, y });
          return { clicked: true };
        },
        releaseAllModifiers: async () => ({ released: true }),
      },
      captureScreen: async () => ({
        base64: 'ZmFrZQ==',
        mimeType: 'image/jpeg',
        width: 1152,
        height: 648,
      }),
      openApplication: async () => ({ opened: true }),
    });

    const res = await agent.runTask({ goal: 'Dugmeye tikla', maxSteps: 6 });
    assert.equal(res.completed, true);
    assert.equal(res.verified, true);
    // Step 1 repaired -> skipped stale click; Step 2 clicked once at (520, 480)
    assert.deepEqual(clicks, [{ x: 520, y: 480 }]);
    assert.ok(res.history.some((h) => h.action === 'stale_frame_recapture'));

    // Also test unrecoverable invalid decision produces 0 clicks
    const zeroClicks = [];
    const badNimAgent = new AutonomousScreenAgent({
      configStore: store,
      nvidiaClient: {
        generateVisionJson: async () => ({
          text: JSON.stringify({ action: 'hack_kernel', x: 9999, y: 9999 }),
          model: 'qwen/qwen3.8-27b',
        }),
      },
      guiController: {
        getState: async () => ({
          cursor: { x: 500, y: 500, screenWidth: 1920, screenHeight: 1080 },
          foreground: { title: 'Test', pid: 1 },
          windows: [],
        }),
        captureAndState: async () => ({
          state: { cursor: { x: 500, y: 500, screenWidth: 1920, screenHeight: 1080 }, foreground: { title: 'Test', pid: 1 }, windows: [] },
          screenshot: { base64: 'ZmFrZQ==', mimeType: 'image/jpeg', width: 1152, height: 648, rawWidth: 1920, rawHeight: 1080 },
        }),
        mouseClick: async (x, y) => zeroClicks.push({ x, y }),
        releaseAllModifiers: async () => ({}),
      },
      captureScreen: async () => ({ base64: 'ZmFrZQ==', mimeType: 'image/jpeg', width: 1152, height: 648 }),
      openApplication: async () => ({}),
    });
    const badRes = await badNimAgent.runTask({ goal: 'Bozuk yanit testi', maxSteps: 3 });
    assert.equal(badRes.completed, false);
    assert.equal(zeroClicks.length, 0);

    // Direct schema validator test
    const badMacro = validateAndNormalizeDecision({
      action: 'click',
      actions: new Array(6).fill({ action: 'click', coordinate_space: 'norm_1000', x: 100, y: 100 }),
    });
    assert.equal(badMacro.valid, false);
  } finally {
    if (prevNvidiaKey === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = prevNvidiaKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// PHASE 3: Live NON_BLOCKING bridge, ComputerUseBroker & dual desktop wiring
// ============================================================================

test('getLiveFunctionDeclarations marks ONLY autonomous_screen_task as NON_BLOCKING while keeping Classic FUNCTION_DECLARATIONS clean', () => {
  const classicAuto = FUNCTION_DECLARATIONS.find((d) => d.name === 'autonomous_screen_task');
  assert.equal(classicAuto.behavior, undefined);

  const liveDecls = getLiveFunctionDeclarations({ nonBlocking: true });
  const liveAuto = liveDecls.find((d) => d.name === 'autonomous_screen_task');
  const liveApp = liveDecls.find((d) => d.name === 'open_application');
  assert.equal(liveAuto.behavior, 'NON_BLOCKING');
  assert.equal(liveApp.behavior, undefined);
  assert.equal(classicAuto.behavior, undefined, 'Shared FUNCTION_DECLARATIONS must remain unmutated');
});

test('LiveSessionManager + ComputerUseBroker run autonomous task non-blocking, allow concurrent local tools/voice, enforce single task, and handle cancellation & session disconnect', async () => {
  const dir = makeTempDir();
  try {
    const configStore = new ConfigStore(dir);
    let resolveAutoTask;
    let openedApps = [];
    let abortedReasons = [];

    const fakeExecutor = {
      execute: async (name, args) => {
        if (name === 'open_application') {
          openedApps.push(args.app_name);
          return { opened: true, app: args.app_name };
        }
        if (name === 'autonomous_screen_task') {
          return new Promise((resolve) => {
            resolveAutoTask = resolve;
          });
        }
        return { ok: true };
      },
      cancelPendingConfirmations: () => 0,
      autonomousAgent: {
        abort: (reason) => {
          abortedReasons.push(reason);
          if (resolveAutoTask) {
            resolveAutoTask({
              status: 'ABORTED',
              completed: false,
              verified: false,
              aborted: true,
              reason,
              history: [],
            });
          }
          return true;
        },
      },
    };

    const broker = new ComputerUseBroker({ toolExecutor: fakeExecutor });
    const live = new LiveSessionManager({
      configStore,
      memoryStore: { listFacts: () => [], listRoutines: () => [] },
      toolExecutor: fakeExecutor,
      computerUseBroker: broker,
    });

    const sentToolResponses = [];
    const sessionA = {
      sendToolResponse: (payload) => sentToolResponses.push(payload),
      close: () => {},
    };
    live.session = sessionA;
    live.isConnected = true;
    live._nonBlockingActive = true;

    // 1. Start autonomous_screen_task -> returns immediately without blocking!
    await live._handleServerMessage({
      toolCall: {
        functionCalls: [{ id: 'call_cu_1', name: 'autonomous_screen_task', args: { goal: 'Not Defterine yaz' } }],
      },
    });
    assert.equal(broker.hasActiveTask(), true);
    assert.equal(sentToolResponses.length, 1);
    assert.equal(sentToolResponses[0].functionResponses[0].id, 'call_cu_1');
    assert.equal(sentToolResponses[0].functionResponses[0].willContinue, true);

    // 2. While screen task runs, concurrent voice transcript & local tool work immediately!
    const transcripts = [];
    live.on('input-transcript', (t) => transcripts.push(t.text));
    await live._handleServerMessage({
      serverContent: { inputTranscription: { text: 'Saat kac?', finished: true } },
    });
    assert.deepEqual(transcripts, ['Saat kac?']);

    await live._handleServerMessage({
      toolCall: {
        functionCalls: [{ id: 'call_app_1', name: 'open_application', args: { app_name: 'Chrome' } }],
      },
    });
    assert.deepEqual(openedApps, ['Chrome']);
    assert.equal(sentToolResponses[1].functionResponses[0].id, 'call_app_1');

    // 3. Second concurrent autonomous_screen_task is rejected as BUSY
    await live._handleServerMessage({
      toolCall: {
        functionCalls: [{ id: 'call_cu_2', name: 'autonomous_screen_task', args: { goal: 'Ikinci gorev' } }],
      },
    });
    assert.equal(sentToolResponses[2].functionResponses[0].id, 'call_cu_2');
    assert.equal(sentToolResponses[2].functionResponses[0].response.result.status, 'BUSY');

    // 4. Complete first task -> delivered once with scheduling: WHEN_IDLE and willContinue: false
    resolveAutoTask({
      status: 'COMPLETED_AND_VERIFIED',
      completed: true,
      verified: true,
      summary: 'Yazildi.',
      history: [{ step: 1, action: 'type', params: 'text="Selam"', status: 'ok' }],
    });
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(broker.hasActiveTask(), false);
    assert.equal(sentToolResponses.length, 4);
    const finalResp = sentToolResponses[3].functionResponses[0];
    assert.equal(finalResp.id, 'call_cu_1');
    assert.equal(finalResp.willContinue, false);
    assert.equal(finalResp.scheduling, 'WHEN_IDLE');
    assert.equal(finalResp.response.result.completed, true);

    // 5. Cancellation via toolCallCancellation -> aborts and sends NO final response
    resolveAutoTask = null;
    await live._handleServerMessage({
      toolCall: {
        functionCalls: [{ id: 'call_cu_cancel', name: 'autonomous_screen_task', args: { goal: 'Iptal edilecek' } }],
      },
    });
    const countBeforeCancel = sentToolResponses.length;
    await live._handleServerMessage({
      toolCallCancellation: { ids: ['call_cu_cancel'] },
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(abortedReasons.length, 1);
    assert.equal(sentToolResponses.length, countBeforeCancel, 'Cancelled task must not send final response');

    // 6. Disconnected session never delivers stale callId to a newly connected session
    resolveAutoTask = null;
    const offlineEvents = [];
    live.on('tool-result-offline', (ev) => offlineEvents.push(ev));
    await live._handleServerMessage({
      toolCall: {
        functionCalls: [{ id: 'call_cu_stale', name: 'autonomous_screen_task', args: { goal: 'Kopuk oturum' } }],
      },
    });

    const sessionBResponses = [];
    const sessionB = {
      sendToolResponse: (p) => sessionBResponses.push(p),
      close: () => {},
    };
    live.disconnect();
    live.session = sessionB;
    live.isConnected = true;

    resolveAutoTask({
      status: 'COMPLETED_AND_VERIFIED',
      completed: true,
      verified: true,
      summary: 'Oturum kapandiktan sonra bitti.',
      history: [],
    });
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(sessionBResponses.length, 0, 'Stale callId must NEVER be delivered to new session');
    assert.equal(offlineEvents.length, 1);
    assert.equal(offlineEvents[0].result.summary, 'Oturum kapandiktan sonra bitti.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ToolExecutor, main.js, and ai-sidecar.js wire shared NIM client, ComputerUseBroker, and NVIDIA key IPC cleanly', () => {
  const dir = makeTempDir();
  try {
    const configStore = new ConfigStore(dir);
    const executor = new ToolExecutor({ configStore });
    assert.ok(executor.nvidiaClient);
    assert.ok(executor.computerUseBroker);
    assert.equal(executor.autonomousAgent.nvidiaClient, executor.nvidiaClient);
    executor.dispose();

    const root = path.resolve(__dirname, '..');
    const mainJs = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
    const sidecarJs = fs.readFileSync(path.join(root, 'src/main/ai-sidecar.js'), 'utf8');
    const preloadJs = fs.readFileSync(path.join(root, 'src/main/preload.js'), 'utf8');
    const bridgeJs = fs.readFileSync(path.join(root, 'rust/jarvis-desktop/src/bridge_script.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(root, 'src/renderer/js/app.js'), 'utf8');

    for (const [name, src] of [['main.js', mainJs], ['ai-sidecar.js', sidecarJs]]) {
      assert.match(src, /computerUseBroker:\s*toolExecutor\.computerUseBroker/, `${name} must wire broker`);
      assert.match(src, /config:set-nvidia-api-key/, `${name} must handle config:set-nvidia-api-key`);
      assert.match(src, /liveNonBlockingEnabled/, `${name} must watch liveNonBlockingEnabled updates`);
    }
    for (const [name, src] of [['preload.js', preloadJs], ['bridge_script.js', bridgeJs]]) {
      assert.match(src, /setNvidiaApiKey/, `${name} must expose setNvidiaApiKey`);
      assert.match(src, /config:set-nvidia-api-key/, `${name} must invoke config:set-nvidia-api-key`);
    }
    for (const id of [
      'inpNvidiaApiKey',
      'btnGetNvidiaApiKey',
      'nvidiaApiKeyStatusText',
      'selCuProvider',
      'inpCuModel',
      'inpCuFastModel',
      'inpNvidiaBaseUrl',
      'inpCuRpmLimit',
      'chkLiveNonBlocking',
    ]) {
      assert.ok(indexHtml.includes(`id="${id}"`), `index.html missing id="${id}"`);
    }
    assert.match(appJs, /setNvidiaApiKey/, 'app.js must call api.setNvidiaApiKey');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
