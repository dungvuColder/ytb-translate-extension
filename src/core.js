/* YT Vietsub — logic dùng chung (content script, service worker, trang cài đặt, test bằng Node). */
(function (root) {
  'use strict';

  const PROMPT_VERSION = 1;

  const PRESETS = {
    gemini: {
      label: 'Google Gemini (có gói miễn phí)',
      api: 'openai',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-flash-latest',
      reasoningEffort: 'low',
      keyUrl: 'https://aistudio.google.com/apikey',
    },
    openai: {
      label: 'OpenAI',
      api: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5-mini',
      reasoningEffort: 'low',
      keyUrl: 'https://platform.openai.com/api-keys',
    },
    anthropic: {
      label: 'Anthropic (Claude)',
      api: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-haiku-5-5',
      reasoningEffort: '',
      keyUrl: 'https://console.anthropic.com/settings/keys',
    },
    openrouter: {
      label: 'OpenRouter',
      api: 'openai',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: '',
      reasoningEffort: '',
      keyUrl: 'https://openrouter.ai/keys',
    },
    deepseek: {
      label: 'DeepSeek',
      api: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      reasoningEffort: '',
      keyUrl: 'https://platform.deepseek.com/api_keys',
    },
    custom: {
      label: 'Tùy chỉnh (OpenAI-compatible: Ollama, LM Studio…)',
      api: 'openai',
      baseUrl: 'http://localhost:11434/v1',
      model: '',
      reasoningEffort: '',
      keyUrl: '',
    },
  };

  const DEFAULT_COURSE =
    'Stanford CS329Z: Engineering AI Agents (giảng viên Diyi Yang, John Yang, Michael Ryan). ' +
    'Nội dung: xây dựng AI agent từ đầu dựa trên LLM — prompting, tool use, planning, memory, ' +
    'retrieval, coding agent (SWE-agent, SWE-bench), đánh giá agent, học tăng cường cho agent, multi-agent.';

  const DEFAULT_GLOSSARY = [
    '# Mỗi dòng: thuật ngữ tiếng Anh = cách dịch. Dòng bắt đầu bằng # bị bỏ qua.',
    'agent = agent',
    'AI agent = AI agent',
    'LLM / language model = LLM / mô hình ngôn ngữ',
    'prompt = prompt',
    'token = token',
    'context window = context window (cửa sổ ngữ cảnh)',
    'tool / tool use = công cụ / sử dụng công cụ (tool use)',
    'tool call = lời gọi công cụ (tool call)',
    'function calling = function calling',
    'reasoning = suy luận',
    'planning = lập kế hoạch',
    'memory = bộ nhớ',
    'environment = môi trường',
    'action / observation = hành động / quan sát',
    'trajectory = trajectory (quỹ đạo)',
    'rollout = rollout',
    'reward = phần thưởng (reward)',
    'policy = policy',
    'reinforcement learning (RL) = học tăng cường (RL)',
    'fine-tuning = fine-tuning (tinh chỉnh)',
    'in-context learning = in-context learning',
    'retrieval / RAG = truy xuất / RAG',
    'embedding = embedding',
    'benchmark = benchmark',
    'evaluation / eval = đánh giá / eval',
    'scaffold / harness = scaffold / harness',
    'baseline = baseline',
    'ground truth = ground truth (đáp án chuẩn)',
    'hallucination = ảo giác (hallucination)',
    'chain-of-thought = chain-of-thought (chuỗi suy luận)',
    'multi-agent = multi-agent (đa agent)',
    'human-in-the-loop = human-in-the-loop',
  ].join('\n');

  const DEFAULT_SETTINGS = {
    // Kết nối model
    preset: 'gemini',
    api: PRESETS.gemini.api,
    baseUrl: PRESETS.gemini.baseUrl,
    apiKey: '',
    model: PRESETS.gemini.model,
    reasoningEffort: PRESETS.gemini.reasoningEffort,
    temperature: '',
    jsonMode: true,
    // Dịch
    courseContext: DEFAULT_COURSE,
    glossary: DEFAULT_GLOSSARY,
    extraInstructions: '',
    chunkSize: 80,
    concurrency: 2,
    maxMerge: 4,
    autoKeywords: 'CS329Z',
    explain: true, // nhờ model viết thêm giải thích cho câu có thuật ngữ/khái niệm
    sourceLang: 'en',
    // Hiển thị
    showOverlay: true,
    bilingual: true,
    enPosition: 'below',
    fontScale: 1,
    bgOpacity: 0.72,
    overlayBottom: 9,
    hideNative: true,
    showNotes: true, // hiện phần giải thích trong panel
    notesOnVideo: false, // hiện giải thích ngay trên video
    panelCollapsed: false,
  };

  /* ---------------- tiện ích ---------------- */

  function decodeEntities(s) {
    if (!s || s.indexOf('&') < 0) return s;
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    const once = (x) =>
      x.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, g) => {
        if (g[0] === '#') {
          const cp = g[1] === 'x' || g[1] === 'X' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
          return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
        }
        return named[g.toLowerCase()] ?? m;
      });
    return once(once(s)); // srv1 hay bị mã hóa hai lần (&amp;#39;)
  }

  function hash(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = h ? String(m).padStart(2, '0') : String(m);
    return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
  }

  function srtTime(sec) {
    const ms = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const r = ms % 1000;
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
  }

  /* ---------------- parse phụ đề ---------------- */

  function cleanCues(cues) {
    const list = cues
      .filter((c) => c && c.text && Number.isFinite(c.s))
      .map((c) => ({ s: c.s, e: Number.isFinite(c.e) ? c.e : c.s + 2, text: c.text.replace(/\s+/g, ' ').trim() }))
      .filter((c) => c.text)
      .sort((a, b) => a.s - b.s);
    const out = [];
    for (const c of list) {
      const prev = out[out.length - 1];
      if (prev && prev.text === c.text && c.s - prev.e < 0.5) {
        prev.e = Math.max(prev.e, c.e); // dòng lặp do ASR cuộn
        continue;
      }
      out.push(c);
    }
    for (let i = 0; i < out.length; i++) {
      const nx = out[i + 1];
      if (nx && nx.s > out[i].s && out[i].e > nx.s) out[i].e = nx.s;
      if (out[i].e <= out[i].s) out[i].e = out[i].s + 1;
    }
    return out;
  }

  function parseJson3(text) {
    let j;
    try {
      j = JSON.parse(text);
    } catch {
      return [];
    }
    const out = [];
    for (const ev of j.events || []) {
      if (!ev.segs) continue;
      const t = ev.segs.map((sg) => sg.utf8 || '').join('').replace(/\s*\n\s*/g, ' ').trim();
      if (!t) continue;
      const s = (ev.tStartMs || 0) / 1000;
      out.push({ s, e: s + (ev.dDurationMs || 0) / 1000, text: t });
    }
    return cleanCues(out);
  }

  function attrs(str) {
    const o = {};
    str.replace(/([\w:-]+)\s*=\s*"([^"]*)"/g, (_, k, v) => {
      o[k] = v;
    });
    return o;
  }

  function parseXml(text) {
    const out = [];
    let m;
    const reP = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
    while ((m = reP.exec(text))) {
      const a = attrs(m[1]);
      const s = Number(a.t) / 1000;
      const d = Number(a.d || 0) / 1000;
      const t = decodeEntities(m[2].replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, ''));
      if (Number.isFinite(s)) out.push({ s, e: s + d, text: t });
    }
    if (!out.length) {
      const reT = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
      while ((m = reT.exec(text))) {
        const a = attrs(m[1]);
        const s = Number(a.start);
        const d = Number(a.dur || 0);
        const t = decodeEntities(m[2].replace(/<[^>]+>/g, ''));
        if (Number.isFinite(s)) out.push({ s, e: s + d, text: t });
      }
    }
    return cleanCues(out);
  }

  function parseTs(x) {
    const m = String(x).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?/);
    if (!m) return NaN;
    return (+(m[1] || 0)) * 3600 + +m[2] * 60 + +m[3] + +(m[4] || '0').padEnd(3, '0') / 1000;
  }

  function parseSrtVtt(text) {
    const out = [];
    for (const block of text.replace(/\r/g, '').split(/\n\s*\n/)) {
      const lines = block.split('\n');
      const k = lines.findIndex((l) => l.includes('-->'));
      if (k < 0) continue;
      const [a, b] = lines[k].split('-->');
      const s = parseTs(a);
      const e = parseTs((b || '').trim().split(/\s+/)[0]);
      const t = decodeEntities(lines.slice(k + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, ''));
      if (Number.isFinite(s)) out.push({ s, e, text: t });
    }
    return cleanCues(out);
  }

  function parseTimedText(text) {
    if (!text) return [];
    const t = String(text).replace(/^\uFEFF/, '').trim();
    if (t.startsWith('{')) return parseJson3(t);
    if (t.startsWith('<')) return parseXml(t);
    if (t.includes('-->')) return parseSrtVtt(t);
    return [];
  }

  /* ---------------- chia đoạn để dịch ---------------- */

  const SENT_END = /[.?!…]["')\]]?$/;

  function chunkCues(cues, size) {
    size = Math.max(8, Math.min(120, Number(size) || 40));
    const chunks = [];
    let i = 0;
    while (i < cues.length) {
      let end = Math.min(i + size, cues.length);
      if (end < cues.length) {
        // cắt ở cuối câu nếu có trong 40% cuối của đoạn
        for (let j = end; j > i + Math.floor(size * 0.6); j--) {
          if (SENT_END.test(cues[j - 1].text)) {
            end = j;
            break;
          }
        }
      }
      chunks.push({ start: i, end });
      i = end;
    }
    return chunks;
  }

  function cacheKey({ videoId, trackKey, chunkSize, cues }) {
    const sig = hash(cues.map((c) => c.s.toFixed(1) + c.text).join('|'));
    return `tr:${videoId}:${trackKey}:${chunkSize}:p${PROMPT_VERSION}:${sig}`;
  }

  /* ---------------- prompt ---------------- */

  function cleanGlossary(g) {
    return String(g || '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .join('\n');
  }

  function buildPrompt(settings, ctx) {
    const maxMerge = Math.max(1, Number(settings.maxMerge) || 4);
    const system = [
      'You are an expert subtitle translator for university computer-science / AI lectures.',
      'Translate English lecture captions into natural, accurate Vietnamese for Vietnamese IT students.',
      '',
      `Course context: ${settings.courseContext || '(none)'}`,
      `Video title: ${ctx.title || '(unknown)'}`,
      '',
      'RULES',
      '1. Translate the meaning, not word by word. Use clear spoken Vietnamese, the way a good Vietnamese lecturer would explain it.',
      '2. Technical terms: follow the GLOSSARY strictly. Terms that Vietnamese IT people normally keep in English (agent, prompt, token, benchmark, API names, model names) stay in English.',
      '3. Never translate code, identifiers, function/library names, file paths, math, or names of papers, models, products, people.',
      `4. Source lines are fragments of speech and may break mid-sentence. MERGE consecutive lines that form one sentence/idea into one group so each subtitle reads as a complete thought. A group has at most ${maxMerge} lines. Split very long sentences into several groups at natural boundaries.`,
      '5. Fix obvious speech-recognition errors using context (especially misheard technical terms). Drop fillers (um, uh, you know, like, so yeah) and false starts.',
      '6. Keep subtitles concise so they can be read at speaking speed.',
      '7. Every line id must appear exactly once, in order, and the ids in a group must be consecutive.',
      '8. "terms": up to 10 important technical terms you rendered in this batch, as {"English": "Vietnamese rendering"}, to keep later batches consistent.',
      settings.explain
        ? '9. "note" (optional, Vietnamese, 1-2 short sentences): add it ONLY to groups that mention a technical concept, paper, system, benchmark, person or implicit background a Vietnamese IT student may not know. Explain what it is or why it matters, concretely. Do not restate the sentence. Most groups have no note. If you fixed a misheard term, say so briefly.'
        : '',
      settings.extraInstructions ? `10. Extra instructions from the user: ${settings.extraInstructions}` : '',
      '',
      'Return ONLY a JSON object, no markdown:',
      settings.explain
        ? '{"groups":[{"ids":[1,2],"vi":"...","note":"..."},{"ids":[3],"vi":"..."}],"terms":{"tool call":"lời gọi công cụ (tool call)"}}'
        : '{"groups":[{"ids":[1,2],"vi":"..."},{"ids":[3],"vi":"..."}],"terms":{"tool call":"lời gọi công cụ (tool call)"}}',
    ]
      .filter((l) => l !== '')
      .join('\n');

    const parts = [];
    const glossary = cleanGlossary(settings.glossary);
    if (glossary) parts.push('GLOSSARY (bắt buộc tuân theo):\n' + glossary);
    const terms = Object.entries(ctx.terms || {}).slice(-60);
    if (terms.length) parts.push('TERMS ALREADY USED IN THIS VIDEO (stay consistent):\n' + terms.map(([k, v]) => `${k} = ${v}`).join('\n'));
    if (ctx.prev && ctx.prev.length) parts.push('PREVIOUS CONTEXT (do not translate):\n' + ctx.prev.join(' '));
    parts.push('LINES TO TRANSLATE:\n' + ctx.lines.map((t, i) => `[${i + 1}] ${t}`).join('\n'));
    if (ctx.next && ctx.next.length) parts.push('FOLLOWING CONTEXT (do not translate):\n' + ctx.next.join(' '));
    return { system, user: parts.join('\n\n') };
  }

  function parseLLMJson(text) {
    if (!text) return null;
    let t = String(text).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    t = t.slice(a, b + 1);
    try {
      return JSON.parse(t);
    } catch {
      try {
        return JSON.parse(t.replace(/,\s*([}\]])/g, '$1'));
      } catch {
        return null;
      }
    }
  }

  /* ---------------- ghép kết quả về dòng thời gian ---------------- */

  function splitLong(cues, from, to, vi) {
    // Nhóm quá dài -> tách đôi tại dấu câu gần giữa, chia thời gian theo tỉ lệ ký tự.
    const dur = cues[to].e - cues[from].s;
    if (to <= from || dur < 9 || vi.length < 110) return null;
    const mid = vi.length / 2;
    let best = -1;
    const re = /[.,;:?!]\s/g;
    let m;
    while ((m = re.exec(vi))) if (best < 0 || Math.abs(m.index - mid) < Math.abs(best - mid)) best = m.index;
    if (best < 0 || Math.abs(best - mid) > vi.length * 0.3) return null;
    const ratio = (best + 1) / vi.length;
    const total = cues.slice(from, to + 1).reduce((n, c) => n + c.text.length, 0);
    let acc = 0;
    let cut = from;
    for (let k = from; k < to; k++) {
      acc += cues[k].text.length;
      cut = k;
      if (acc / total >= ratio) break;
    }
    return [
      { from, to: cut, vi: vi.slice(0, best + 1).trim() },
      { from: cut + 1, to, vi: vi.slice(best + 1).trim() },
    ];
  }

  /**
   * groups: [{ids:[..], vi}] do model trả về (id bắt đầu từ 1).
   * Luôn tạo ra một phân hoạch hợp lệ: mỗi nhóm kéo dài từ id nhỏ nhất của nó tới trước nhóm kế.
   */
  function normalizeGroups(cues, groups, maxMerge) {
    const n = cues.length;
    const starts = new Map();
    const notes = new Map();
    for (const g of Array.isArray(groups) ? groups : []) {
      if (!g) continue;
      const raw = Array.isArray(g.ids) ? g.ids : g.id != null ? [g.id] : [];
      const ids = raw.map(Number).filter((x) => Number.isInteger(x) && x >= 1 && x <= n);
      if (!ids.length) continue;
      const st = Math.min(...ids);
      const vi = String(g.vi ?? g.text ?? '').trim();
      const note = typeof g.note === 'string' ? g.note.trim() : '';
      if (note) notes.set(st, notes.has(st) ? notes.get(st) + ' ' + note : note);
      starts.set(st, starts.has(st) ? (starts.get(st) + ' ' + vi).trim() : vi);
    }
    if (!starts.size) return null;
    let keys = [...starts.keys()].sort((a, b) => a - b);
    if (keys[0] !== 1) {
      starts.set(1, starts.get(keys[0]));
      starts.delete(keys[0]);
      if (notes.has(keys[0])) {
        notes.set(1, notes.get(keys[0]));
        notes.delete(keys[0]);
      }
      keys = [...starts.keys()].sort((a, b) => a - b);
    }
    const spans = [];
    keys.forEach((k, i) => {
      const from = k - 1;
      const to = (i + 1 < keys.length ? keys[i + 1] - 1 : n) - 1;
      const vi = starts.get(k);
      const parts = splitLong(cues, from, to, vi) || [{ from, to, vi }];
      if (notes.has(k)) parts[0].note = notes.get(k); // giải thích gắn vào phần đầu
      spans.push(...parts);
    });
    const items = spans.map(({ from, to, vi, note }) => {
      const it = { s: cues[from].s, e: cues[to].e, en: cues.slice(from, to + 1).map((c) => c.text).join(' '), vi };
      if (note) it.note = note;
      return it;
    });
    const limit = Math.max(1, Number(maxMerge) || 4) * 2;
    const suspicious = keys.length < Math.ceil(n / limit) || items.some((it) => !it.vi);
    return { items, suspicious };
  }

  function toSrt(items, mode) {
    return items
      .map((it, k) => {
        const body = mode === 'bi' ? [it.vi, it.en].filter(Boolean).join('\n') : it.vi || it.en;
        return `${k + 1}\n${srtTime(it.s)} --> ${srtTime(it.e)}\n${body}\n`;
      })
      .join('\n');
  }

  /* ---------------- nạp bản dịch có sẵn ---------------- */

  const VI_CHARS = /[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/i;

  /** SRT/VTT -> [{s, e, lines}] giữ nguyên từng dòng (để tách câu Việt / Anh). */
  function parseSubtitleBlocks(text) {
    const out = [];
    for (const block of String(text).replace(/^\uFEFF/, '').replace(/\r/g, '').split(/\n\s*\n/)) {
      const lines = block.split('\n');
      const k = lines.findIndex((l) => l.includes('-->'));
      if (k < 0) continue;
      const [a, b] = lines[k].split('-->');
      const s = parseTs(a);
      const e = parseTs((b || '').trim().split(/\s+/)[0]);
      const body = lines
        .slice(k + 1)
        .map((l) => decodeEntities(l.replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '')).trim())
        .filter(Boolean);
      if (Number.isFinite(s) && body.length) out.push({ s, e: Number.isFinite(e) ? e : s + 2, lines: body });
    }
    return out.sort((x, y) => x.s - y.s);
  }

  function num(x) {
    if (typeof x === 'number') return x;
    if (typeof x === 'string') return /:/.test(x) ? parseTs(x) : Number(x);
    return NaN;
  }

  /**
   * Đọc bản dịch do người dùng tự tạo:
   *  - SRT/VTT chỉ có tiếng Việt, hoặc song ngữ (dòng Việt trước, dòng Anh sau — như file "song ngữ" extension xuất ra)
   *  - JSON: [{s|start, e|end, vi, en?}] hoặc {items: [...]}; thời gian là giây hoặc "hh:mm:ss,mmm"
   * Trả về [{s, e, vi, en}] đã sắp xếp.
   */
  function importItems(text) {
    const t = String(text || '').replace(/^\uFEFF/, '').trim();
    let items = [];
    if (t.startsWith('{') || t.startsWith('[')) {
      let j;
      try {
        j = JSON.parse(t);
      } catch {
        return [];
      }
      const arr = Array.isArray(j) ? j : j.items || j.segments || j.subtitles || [];
      items = arr.map((x) => ({
        s: num(x.s ?? x.start ?? x.startTime),
        e: num(x.e ?? x.end ?? x.endTime),
        vi: String(x.vi ?? x.translation ?? x.text ?? '').trim(),
        en: String(x.en ?? x.source ?? x.original ?? '').trim(),
        note: String(x.note ?? x.explain ?? x.explanation ?? '').trim(),
      }));
    } else {
      items = parseSubtitleBlocks(t).map((b) => {
        // dòng bắt đầu bằng "💡" hoặc "Giải thích:"/"Note:" là phần giải thích
        const NOTE = /^(?:💡|(?:giải thích|ghi chú|note)\s*:)\s*/i;
        const note = b.lines.filter((l) => NOTE.test(l)).map((l) => l.replace(NOTE, '')).join(' ');
        const lines = b.lines.filter((l) => !NOTE.test(l));
        // dòng đầu tiên không có dấu tiếng Việt (sau ít nhất 1 dòng) coi như bắt đầu phần tiếng Anh
        let k = lines.findIndex((l, i) => i > 0 && /[a-z]/i.test(l) && !VI_CHARS.test(l));
        if (k < 0 || !lines.slice(0, k).some((l) => VI_CHARS.test(l))) k = lines.length;
        return { s: b.s, e: b.e, vi: lines.slice(0, k).join(' '), en: lines.slice(k).join(' '), note };
      });
    }
    items = items
      .filter((x) => Number.isFinite(x.s) && x.vi)
      .map((x) => {
        if (!x.note) delete x.note;
        return x;
      })
      .sort((a, b) => a.s - b.s);
    for (let i = 0; i < items.length; i++) {
      if (!Number.isFinite(items[i].e) || items[i].e <= items[i].s) {
        const nx = items[i + 1];
        items[i].e = nx ? nx.s : items[i].s + 3;
      }
    }
    return items;
  }

  /** Điền câu tiếng Anh từ phụ đề gốc cho các câu chưa có (khớp theo thời gian). */
  function attachEnglish(items, cues) {
    if (!cues || !cues.length) return items.map((x) => ({ ...x }));
    return items.map((it) => {
      if (it.en) return { ...it };
      const en = cues
        .filter((c) => {
          const mid = (c.s + c.e) / 2;
          return mid >= it.s - 0.05 && mid < it.e + 0.05;
        })
        .map((c) => c.text)
        .join(' ');
      return { ...it, en };
    });
  }

  /** Lấy video ID từ tên file: "Lecture 3 [dQw4w9WgXcQ].vi.srt", "v=dQw4w9WgXcQ.srt", "dQw4w9WgXcQ.vi.srt". */
  function extractVideoId(name) {
    const n = String(name || '');
    const m = n.match(/\[([A-Za-z0-9_-]{11})\]/) || n.match(/[?&]?v=([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/);
    if (m) return m[1];
    // "ID.vi.srt": chỉ nhận khi trông giống ID ngẫu nhiên (có số, -, _ hoặc chữ hoa giữa chừng)
    const b = n.match(/^([A-Za-z0-9_-]{11})\./);
    return b && /\d|[-_]|[a-z][A-Z]/.test(b[1]) ? b[1] : null;
  }

  const YTVI = {
    PROMPT_VERSION,
    PRESETS,
    DEFAULT_SETTINGS,
    DEFAULT_GLOSSARY,
    DEFAULT_COURSE,
    decodeEntities,
    hash,
    fmtTime,
    srtTime,
    cleanCues,
    parseJson3,
    parseXml,
    parseSrtVtt,
    parseTimedText,
    chunkCues,
    cacheKey,
    buildPrompt,
    parseLLMJson,
    normalizeGroups,
    toSrt,
    parseSubtitleBlocks,
    importItems,
    attachEnglish,
    extractVideoId,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = YTVI;
  else root.YTVI = YTVI;
})(typeof globalThis !== 'undefined' ? globalThis : self);
