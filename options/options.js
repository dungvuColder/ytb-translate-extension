const Y = globalThis.YTVI;
const $ = (id) => document.getElementById(id);

const TEXT = ['baseUrl', 'apiKey', 'model', 'courseContext', 'glossary', 'extraInstructions', 'autoKeywords', 'sourceLang', 'temperature'];
const SELECT = ['preset', 'api', 'reasoningEffort', 'enPosition'];
const NUM = ['chunkSize', 'concurrency', 'maxMerge', 'fontScale', 'bgOpacity'];
const CHECK = ['jsonMode', 'showOverlay', 'hideNative', 'bilingual', 'explain', 'showNotes', 'notesOnVideo'];

let current = { ...Y.DEFAULT_SETTINGS };

for (const [id, p] of Object.entries(Y.PRESETS)) $('preset').append(new Option(p.label, id));

function fill(s) {
  for (const k of [...TEXT, ...SELECT, ...NUM]) $(k).value = s[k] ?? '';
  for (const k of CHECK) $(k).checked = !!s[k];
  updateKeyLink();
  outputs();
}
function collect() {
  const s = { ...current };
  for (const k of [...TEXT, ...SELECT]) s[k] = $(k).value.trim();
  s.glossary = $('glossary').value; // giữ nguyên xuống dòng
  for (const k of NUM) s[k] = Number($(k).value) || Y.DEFAULT_SETTINGS[k];
  for (const k of CHECK) s[k] = $(k).checked;
  s.baseUrl = s.baseUrl.replace(/\/+$/, '');
  return s;
}
function outputs() {
  $('fontScaleOut').textContent = '×' + Number($('fontScale').value).toFixed(1);
  $('bgOpacityOut').textContent = Math.round($('bgOpacity').value * 100) + '%';
}
function updateKeyLink() {
  const p = Y.PRESETS[$('preset').value];
  const a = $('keyLink');
  a.hidden = !p?.keyUrl;
  if (p?.keyUrl) a.href = p.keyUrl;
}

/* Xin quyền truy cập domain API nếu không nằm trong danh sách có sẵn. Phải gọi ngay trong sự kiện click. */
function ensureHost() {
  let origin;
  try {
    origin = new URL($('baseUrl').value.trim()).origin;
  } catch {
    return Promise.resolve(false);
  }
  return chrome.permissions.request({ origins: [origin + '/*'] }).catch(() => false);
}

function flash(el, text, ok = true) {
  el.textContent = text;
  el.className = ok ? 'ok' : 'err';
}

$('preset').addEventListener('change', () => {
  const p = Y.PRESETS[$('preset').value];
  if (!p) return;
  $('api').value = p.api;
  $('baseUrl').value = p.baseUrl;
  $('model').value = p.model;
  $('reasoningEffort').value = p.reasoningEffort;
  updateKeyLink();
});
$('fontScale').addEventListener('input', outputs);
$('bgOpacity').addEventListener('input', outputs);
$('toggleKey').addEventListener('click', () => {
  const k = $('apiKey');
  k.type = k.type === 'password' ? 'text' : 'password';
  $('toggleKey').textContent = k.type === 'password' ? 'Hiện' : 'Ẩn';
});
$('resetGlossary').addEventListener('click', () => {
  if (confirm('Thay bảng thuật ngữ hiện tại bằng bảng mặc định?')) $('glossary').value = Y.DEFAULT_GLOSSARY;
});

$('save').addEventListener('click', async () => {
  const granted = await ensureHost();
  current = collect();
  await chrome.storage.local.set({ settings: current });
  flash($('saveResult'), granted ? 'Đã lưu ✓' : 'Đã lưu, nhưng chưa được cấp quyền truy cập Base URL này.', granted);
});

$('test').addEventListener('click', async () => {
  const granted = await ensureHost();
  if (!granted) return flash($('testResult'), 'Chưa được cấp quyền truy cập Base URL.', false);
  flash($('testResult'), 'Đang gọi model…');
  const r = await chrome.runtime.sendMessage({ type: 'test', settings: collect() });
  if (!r || r.error) flash($('testResult'), 'Lỗi: ' + (r?.error || 'không phản hồi'), false);
  else flash($('testResult'), `OK (${(r.ms / 1000).toFixed(1)}s): ${r.sample}`);
});

$('listModels').addEventListener('click', async () => {
  const granted = await ensureHost();
  if (!granted) return flash($('testResult'), 'Chưa được cấp quyền truy cập Base URL.', false);
  flash($('testResult'), 'Đang tải danh sách model…');
  const r = await chrome.runtime.sendMessage({ type: 'listModels', settings: collect() });
  if (!Array.isArray(r)) return flash($('testResult'), 'Lỗi: ' + (r?.error || 'không đọc được danh sách'), false);
  $('models').replaceChildren(...r.map((m) => new Option(m, m)));
  flash($('testResult'), `Có ${r.length} model — bấm vào ô Model để chọn.`);
});

async function refreshCache() {
  const r = await chrome.runtime.sendMessage({ type: 'cacheStats' });
  if (r && !r.error)
    $('cacheInfo').textContent =
      `${r.videos} video dịch bằng API · ${r.imported || 0} video nạp từ file · ${(r.bytes / 1024 / 1024).toFixed(2)} MB`;
}

$('bulkImport').addEventListener('change', async () => {
  const files = [...$('bulkImport').files];
  $('bulkImport').value = '';
  const list = $('importResult');
  list.replaceChildren();
  const add = (text, ok) => {
    const li = document.createElement('li');
    li.textContent = text;
    li.className = ok ? 'ok' : 'err';
    list.append(li);
  };
  const batch = {};
  for (const f of files) {
    const id = Y.extractVideoId(f.name);
    if (!id) {
      add(`${f.name}: không tìm thấy ID video trong tên file — bỏ qua`, false);
      continue;
    }
    const items = Y.importItems(await f.text());
    if (!items.length) {
      add(`${f.name}: không đọc được phụ đề có mốc thời gian — bỏ qua`, false);
      continue;
    }
    batch['imp:' + id] = { name: f.name, items, updated: Date.now() };
    add(`${f.name} → video ${id}: ${items.length} câu`, true);
  }
  if (Object.keys(batch).length) await chrome.storage.local.set(batch);
  refreshCache();
});
$('clearAll').addEventListener('click', async () => {
  if (!confirm('Xóa toàn bộ bản dịch đã lưu?')) return;
  await chrome.runtime.sendMessage({ type: 'clearCache' });
  refreshCache();
});

(async () => {
  const { settings } = await chrome.storage.local.get('settings');
  current = { ...Y.DEFAULT_SETTINGS, ...(settings || {}) };
  fill(current);
  refreshCache();
})();
