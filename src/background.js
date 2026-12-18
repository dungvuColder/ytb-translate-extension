/* Service worker: gọi LLM, hàng đợi dịch theo đoạn, cache vào chrome.storage.local. */
importScripts('core.js');
const Y = self.YTVI;

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...Y.DEFAULT_SETTINGS, ...(settings || {}) };
}

chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') chrome.runtime.openOptionsPage();
  if (d.reason === 'update') reinjectIntoTabs();
});

/* ---------------- cập nhật không cần thao tác tay ----------------
 * Bản cài bằng "Load unpacked" đọc file thẳng từ ổ đĩa. Cứ mỗi phút so dấu vân tay các file
 * của extension; nếu khác (vừa git pull) thì tự reload, rồi nạp lại script vào các tab YouTube đang mở. */
const WATCH = [
  'manifest.json',
  'src/core.js',
  'src/inject.js',
  'src/content.js',
  'src/content.css',
  'src/background.js',
  'options/options.html',
  'options/options.js',
  'options/options.css',
];

async function fingerprint() {
  const parts = await Promise.all(
    WATCH.map((f) =>
      fetch(chrome.runtime.getURL(f), { cache: 'no-store' })
        .then((r) => (r.ok ? r.text() : ''))
        .catch(() => '')
    )
  );
  return Y.hash(parts.join('\u0000'));
}

async function checkFiles() {
  try {
    const self = await chrome.management.getSelf();
    if (self.installType !== 'development') return; // bản từ Chrome Web Store tự cập nhật rồi
    const fp = await fingerprint();
    const { fp: old } = await chrome.storage.session.get('fp');
    if (!old) await chrome.storage.session.set({ fp });
    else if (old !== fp) chrome.runtime.reload();
  } catch {}
}

async function reinjectIntoTabs() {
  const tabs = await chrome.tabs.query({ url: 'https://www.youtube.com/*' });
  for (const t of tabs) {
    try {
      const target = { tabId: t.id };
      await chrome.scripting.executeScript({ target, files: ['src/inject.js'], world: 'MAIN' });
      await chrome.scripting.insertCSS({ target, files: ['src/content.css'] });
      await chrome.scripting.executeScript({ target, files: ['src/core.js', 'src/content.js'] });
    } catch {}
  }
}

chrome.alarms.get('watch-files').then((a) => a || chrome.alarms.create('watch-files', { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((a) => a.name === 'watch-files' && checkFiles());
checkFiles();
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

/* ---------------- gọi model ---------------- */

class ApiError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
    this.fatal = [400, 401, 403, 404].includes(status);
  }
}

const sleep = (ms, signal) =>
  new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      rej(new DOMException('aborted', 'AbortError'));
    });
  });

async function readJson(r) {
  const text = await r.text();
  if (!r.ok) {
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = j.error?.message || j.message || (Array.isArray(j) && j[0]?.error?.message) || text;
    } catch {}
    // Gemini trả thời gian chờ trong body ("retryDelay": "37s" hoặc "Please retry in 37.2s")
    const m = text.match(/"retryDelay"\s*:\s*"([\d.]+)s"/) || text.match(/retry in ([\d.]+)\s*s/i);
    const retryAfter = r.headers.get('retry-after') || (m && m[1]);
    const err = new ApiError(r.status, `HTTP ${r.status}: ${String(msg).slice(0, 300)}`, retryAfter);
    if (r.status === 429 && /per ?day|PerDay|daily|RPD/i.test(text)) {
      err.fatal = true;
      err.message =
        'Đã hết lượt miễn phí trong ngày của model này (reset khoảng 15h giờ VN). ' +
        'Phần đã dịch vẫn được lưu; mai bấm "Dịch tiếp", hoặc đổi model/API key khác.';
    }
    throw err;
  }
  return JSON.parse(text);
}

const noJsonMode = new Set(); // các (baseUrl|model) không hỗ trợ response_format

async function callLLM(s, system, user, signal) {
  const base = String(s.baseUrl || '').replace(/\/+$/, '');
  const temp = s.temperature === '' || s.temperature == null ? null : Number(s.temperature);

  if (s.api === 'anthropic') {
    const body = { model: s.model, max_tokens: 8000, system, messages: [{ role: 'user', content: user }] };
    if (temp != null) body.temperature = temp;
    const r = await fetch(base + '/messages', {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': s.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify(body),
    });
    const j = await readJson(r);
    return (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  }

  const sig = base + '|' + s.model;
  const body = {
    model: s.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  };
  if (temp != null) body.temperature = temp;
  if (s.reasoningEffort) body.reasoning_effort = s.reasoningEffort;
  const useJson = s.jsonMode && !noJsonMode.has(sig);
  if (useJson) body.response_format = { type: 'json_object' };
  const headers = { 'content-type': 'application/json' };
  if (s.apiKey) headers.authorization = 'Bearer ' + s.apiKey;
  if (base.includes('openrouter.ai')) headers['X-Title'] = 'YT Vietsub';

  const r = await fetch(base + '/chat/completions', { method: 'POST', signal, headers, body: JSON.stringify(body) });
  try {
    const j = await readJson(r);
    const c = j.choices?.[0]?.message?.content;
    return Array.isArray(c) ? c.map((p) => p.text || '').join('') : c || '';
  } catch (e) {
    if (e.status === 400 && useJson) {
      noJsonMode.add(sig); // thử lại một lần không có JSON mode
      return callLLM(s, system, user, signal);
    }
    throw e;
  }
}

async function withRetry(fn, signal, onRetry, tries = 6) {
  let last;
  for (let k = 0; k < tries; k++) {
    try {
      return await fn();
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      last = e;
      if (e.fatal) throw e;
      const ra = Number(e.retryAfter);
      const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 + 500 : Math.min(60000, 4000 * 2 ** k);
      onRetry?.(e, wait);
      await sleep(wait + Math.random() * 500, signal);
    }
  }
  throw last;
}

async function translateLines(settings, ctx, signal, onRetry) {
  const { system, user } = Y.buildPrompt(settings, ctx);
  let fallback = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await withRetry(() => callLLM(settings, system, user, signal), signal, onRetry);
    const j = Y.parseLLMJson(text);
    const res = j && Y.normalizeGroups(ctx.cues, j.groups, settings.maxMerge);
    if (res && !res.suspicious) return { items: res.items, terms: j.terms || {} };
    if (res) fallback = { items: res.items, terms: j.terms || {} };
  }
  if (fallback) return fallback;
  throw new Error('Model trả về sai định dạng JSON (đã thử 2 lần).');
}

/* ---------------- job dịch cho một video ---------------- */

class Job {
  constructor(port, msg) {
    this.port = port;
    this.key = msg.key;
    this.title = msg.title || '';
    this.videoId = msg.videoId;
    this.chunks = msg.chunks; // [[{s,e,text}]]
    this.ctrl = new AbortController();
    this.queue = [];
    this.active = false;
    this.cache = null;
  }
  post(m) {
    try {
      this.port.postMessage(m);
    } catch {}
  }
  doneCount() {
    return Object.keys(this.cache.chunks).length;
  }
  progress() {
    this.post({ type: 'progress', done: this.doneCount(), total: this.chunks.length, running: this.active });
  }
  async open() {
    const o = await chrome.storage.local.get(this.key);
    this.cache = o[this.key] || { videoId: this.videoId, title: this.title, chunks: {}, terms: {} };
    for (const [i, items] of Object.entries(this.cache.chunks)) this.post({ type: 'chunk', idx: +i, items, cached: true });
    this.progress();
  }
  async save() {
    this.cache.updated = Date.now();
    await chrome.storage.local.set({ [this.key]: this.cache });
  }
  async checkReady() {
    this.settings = await getSettings();
    const s = this.settings;
    const local = /localhost|127\.0\.0\.1/.test(s.baseUrl);
    if (!s.model) throw Object.assign(new Error('Chưa chọn model. Mở Cài đặt để chọn.'), { fatal: true });
    if (!s.apiKey && !local) throw Object.assign(new Error('Chưa nhập API key. Mở Cài đặt để nhập.'), { fatal: true });
  }
  async start(priority = 0) {
    if (this.active || !this.cache) return;
    try {
      await this.checkReady();
    } catch (e) {
      this.post({ type: 'error', message: e.message, fatal: true });
      return;
    }
    if (this.ctrl.signal.aborted) this.ctrl = new AbortController();
    const n = this.chunks.length;
    const p = Math.max(0, Math.min(n - 1, priority | 0));
    this.queue = [];
    for (let k = 0; k < n; k++) {
      const i = (p + k) % n;
      if (!this.cache.chunks[i]) this.queue.push(i);
    }
    if (!this.queue.length) {
      this.progress();
      this.post({ type: 'done' });
      return;
    }
    this.active = true;
    this.progress();
    // Đoạn đầu chạy một mình để tích lũy thuật ngữ, sau đó chạy song song.
    await this.worker(1);
    const conc = Math.max(1, Math.min(6, Number(this.settings.concurrency) || 3));
    await Promise.all(Array.from({ length: conc }, () => this.worker(Infinity)));
    const finished = this.doneCount() === n;
    this.active = false;
    this.progress();
    if (finished) this.post({ type: 'done' });
  }
  async worker(limit) {
    let count = 0;
    while (this.queue.length && !this.ctrl.signal.aborted && count < limit) {
      const idx = this.queue.shift();
      count++;
      try {
        await this.translate(idx);
      } catch (e) {
        if (e.name === 'AbortError') return;
        this.post({ type: 'error', idx, message: e.message, fatal: !!e.fatal });
        if (e.fatal) {
          this.queue.length = 0;
          return;
        }
      }
    }
  }
  async translate(idx) {
    const cues = this.chunks[idx];
    this.post({ type: 'chunkState', idx, state: 'working' });
    const prev = (this.chunks[idx - 1] || []).slice(-3).map((c) => c.text);
    const next = (this.chunks[idx + 1] || []).slice(0, 2).map((c) => c.text);
    const { items, terms } = await translateLines(
      this.settings,
      { title: this.title, cues, lines: cues.map((c) => c.text), prev, next, terms: this.cache.terms },
      this.ctrl.signal,
      (e, wait) => this.post({ type: 'retry', idx, wait, status: e.status || 0, message: e.message })
    );
    if (this.ctrl.signal.aborted) return;
    this.cache.chunks[idx] = items;
    if (terms && typeof terms === 'object') {
      for (const [k, v] of Object.entries(terms)) if (typeof v === 'string' && k.length < 60) this.cache.terms[k] = v;
    }
    await this.save();
    this.post({ type: 'chunk', idx, items });
    this.progress();
  }
  async retranslate(idx) {
    if (!this.cache || !this.chunks[idx]) return;
    delete this.cache.chunks[idx];
    await this.save();
    if (this.active) {
      this.queue = this.queue.filter((i) => i !== idx);
      this.queue.unshift(idx);
      return;
    }
    try {
      await this.checkReady();
      if (this.ctrl.signal.aborted) this.ctrl = new AbortController();
      await this.translate(idx);
    } catch (e) {
      if (e.name !== 'AbortError') this.post({ type: 'error', idx, message: e.message, fatal: !!e.fatal });
    }
  }
  stop() {
    this.ctrl.abort();
    this.queue.length = 0;
    this.active = false;
    if (this.cache) this.progress();
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ytvi') return;
  let job = null;
  port.onMessage.addListener((msg) => {
    if (msg.type === 'open') {
      job?.stop();
      job = new Job(port, msg);
      job.open();
    } else if (msg.type === 'start') job?.start(msg.priority);
    else if (msg.type === 'retranslate') job?.retranslate(msg.idx);
    else if (msg.type === 'stop') job?.stop();
    // 'ping' chỉ để giữ service worker sống
  });
  port.onDisconnect.addListener(() => job?.stop());
});

/* ---------------- tin nhắn một lần ---------------- */

async function listModels(s) {
  const base = String(s.baseUrl || '').replace(/\/+$/, '');
  const headers =
    s.api === 'anthropic'
      ? { 'x-api-key': s.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
      : s.apiKey
        ? { authorization: 'Bearer ' + s.apiKey }
        : {};
  const j = await readJson(await fetch(base + '/models', { headers }));
  return (j.data || j.models || [])
    .map((m) => String(m.id || m.name || '').replace(/^models\//, ''))
    .filter(Boolean)
    .sort();
}

async function testConnection(s) {
  const cues = [
    { s: 0, e: 2, text: 'So the agent takes an action in the environment,' },
    { s: 2, e: 4, text: 'gets an observation back, and then the LLM decides' },
    { s: 4, e: 6, text: 'which tool call to make next.' },
  ];
  const t0 = Date.now();
  const { items } = await translateLines(s, { title: 'Test', cues, lines: cues.map((c) => c.text), terms: {} });
  return { ok: true, ms: Date.now() - t0, sample: items.map((i) => i.vi).join(' / ') };
}

async function clearCache(videoId) {
  const all = await chrome.storage.local.get(null);
  // xóa theo video: chỉ bản dịch bằng API; xóa tất cả: cả bản dịch đã nạp từ file
  const keys = Object.keys(all).filter((k) =>
    videoId ? k.startsWith('tr:' + videoId + ':') : k.startsWith('tr:') || k.startsWith('imp:')
  );
  await chrome.storage.local.remove(keys);
  return { removed: keys.length };
}

async function cacheStats() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter((k) => k.startsWith('tr:') || k.startsWith('imp:'));
  const bytes = keys.reduce((n, k) => n + JSON.stringify(all[k]).length, 0);
  const imported = keys.filter((k) => k.startsWith('imp:')).length;
  return { videos: keys.length - imported, imported, bytes };
}

chrome.runtime.onMessage.addListener((msg, sender, send) => {
  (async () => {
    switch (msg.type) {
      case 'getSettings':
        return getSettings();
      case 'patchSettings': {
        const s = { ...(await getSettings()), ...msg.patch };
        await chrome.storage.local.set({ settings: s });
        return s;
      }
      case 'openOptions':
        await chrome.runtime.openOptionsPage();
        return true;
      case 'clearCache':
        return clearCache(msg.videoId);
      case 'cacheStats':
        return cacheStats();
      case 'listModels':
        return listModels(msg.settings);
      case 'test':
        return testConnection(msg.settings);
      default:
        return null;
    }
  })().then(send, (e) => send({ error: String(e?.message || e) }));
  return true;
});
