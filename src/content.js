/* Content script (isolated world): lấy phụ đề gốc, điều phối dịch, overlay trên video, panel transcript. */
(() => {
  'use strict';
  if (window.top !== window) return;
  const Y = globalThis.YTVI;

  /* Khi extension tự cập nhật, bản mới được nạp vào tab đang mở: bản cũ nhường chỗ và dọn giao diện. */
  const INSTANCE = Math.random().toString(36).slice(2);
  let dead = false;
  function retire() {
    if (dead) return;
    dead = true;
    st.loadToken++;
    closePort();
    ui.panel?.remove();
    ui.overlay?.remove();
    ui.oNote?.remove();
    document.documentElement.classList.remove('ytvi-hide-native');
  }
  // Dùng thuộc tính DOM (chung giữa các world) để biết bản nào là mới nhất.
  document.addEventListener('ytvi-takeover', () => document.documentElement.dataset.ytviInstance !== INSTANCE && retire());

  /* ---------------- tiện ích DOM (không dùng innerHTML vì YouTube bật Trusted Types) ---------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null) el.append(c);
    return el;
  }
  const video = () => $('#movie_player video');
  const playerEl = () => $('#movie_player');

  function send(msg) {
    try {
      return chrome.runtime.sendMessage(msg);
    } catch {
      setStatus('Extension vừa được cập nhật — tải lại trang (F5).', true);
      return Promise.resolve(null);
    }
  }

  /* ---------------- trạng thái ---------------- */
  const st = {
    settings: { ...Y.DEFAULT_SETTINGS },
    videoId: null,
    title: '',
    track: null,
    cues: [],
    chunks: [], // {start,end,items,state,el,view}
    flat: [],
    activeIdx: -1,
    port: null,
    pingTimer: null,
    translating: false,
    done: 0,
    autoPending: false,
    userScrollUntil: 0,
    loadToken: 0,
    capturedWaiters: [],
    key: null,
    trackKey: null,
    srcCues: [], // phụ đề gốc lấy từ YouTube
    imported: null, // bản dịch người dùng tự nạp: {name, items, updated}
    query: '',
  };
  const ui = {};

  /* ---------------- cầu nối với inject.js (MAIN world) ---------------- */
  let seq = 0;
  const pending = new Map();
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data) return;
    const d = e.data;
    if (d.__ytviRes != null && pending.has(d.__ytviRes)) {
      pending.get(d.__ytviRes)(d.result);
      pending.delete(d.__ytviRes);
    } else if (d.__ytvi === 'captured') {
      for (const w of st.capturedWaiters.slice()) w(d);
    }
  });
  function pageCall(cmd, arg, timeout = 2000) {
    return new Promise((res) => {
      const id = 'q' + ++seq + Math.random().toString(36).slice(2, 7);
      const t = setTimeout(() => {
        pending.delete(id);
        res(null);
      }, timeout);
      pending.set(id, (r) => {
        clearTimeout(t);
        res(r);
      });
      window.postMessage({ __ytviReq: id, cmd, arg }, location.origin);
    });
  }
  function waitCaptured(vid, ms) {
    return new Promise((res) => {
      const w = (d) => {
        if (!String(d.url).includes('v=' + vid)) return;
        done(d);
      };
      const done = (v) => {
        clearTimeout(t);
        st.capturedWaiters = st.capturedWaiters.filter((x) => x !== w);
        res(v);
      };
      const t = setTimeout(() => done(null), ms);
      st.capturedWaiters.push(w);
    });
  }

  /* ---------------- cài đặt ---------------- */
  async function loadSettings() {
    const s = await send({ type: 'getSettings' });
    if (s && !s.error) st.settings = s;
    applyStyle();
  }
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.settings) {
      st.settings = { ...Y.DEFAULT_SETTINGS, ...(ch.settings.newValue || {}) };
      applyStyle();
      updateButtons();
    }
    // bản dịch của video đang xem được nạp/bỏ từ trang Cài đặt
    const imp = st.videoId && ch['imp:' + st.videoId];
    if (imp && imp.newValue?.updated !== st.imported?.updated) loadVideo(st.videoId);
  });
  async function getImported(vid) {
    try {
      const k = 'imp:' + vid;
      return (await chrome.storage.local.get(k))[k] || null;
    } catch {
      return null;
    }
  }
  function patchSettings(p) {
    Object.assign(st.settings, p);
    applyStyle();
    updateButtons();
    send({ type: 'patchSettings', patch: p });
  }

  /* ---------------- lấy phụ đề gốc ---------------- */
  function pickTrack(tracks, pref) {
    pref = (pref || 'en').toLowerCase();
    const isPref = (t) => t.lang.toLowerCase().startsWith(pref);
    return (
      tracks.find((t) => isPref(t) && t.kind !== 'asr') ||
      tracks.find((t) => isPref(t)) ||
      tracks.find((t) => t.kind !== 'asr') ||
      tracks[0]
    );
  }

  async function fetchParsed(url) {
    try {
      const r = await fetch(url, { credentials: 'include' });
      return Y.parseTimedText(await r.text());
    } catch {
      return [];
    }
  }

  async function fromCaptured(list, track) {
    for (const rec of list.slice().reverse()) {
      try {
        const u = new URL(rec.url, location.origin);
        const same =
          u.searchParams.get('lang') === track.lang &&
          !u.searchParams.get('tlang') &&
          (u.searchParams.get('kind') || '') === (track.kind || '');
        if (same) {
          const c = Y.parseTimedText(rec.text);
          if (c.length) return c;
        }
        // Dùng lại URL có PoToken của player nhưng đổi sang track gốc mong muốn.
        u.searchParams.set('lang', track.lang);
        u.searchParams.delete('tlang');
        u.searchParams.set('fmt', 'json3');
        if (track.kind) u.searchParams.set('kind', track.kind);
        else u.searchParams.delete('kind');
        const c = await fetchParsed(u.toString());
        if (c.length) return c;
      } catch {}
    }
    return null;
  }

  function pressCC() {
    const btn = $('.ytp-subtitles-button');
    if (btn && btn.getAttribute('aria-pressed') !== 'true') btn.click();
  }

  async function fetchTrack(track, vid, token) {
    // 1) URL trực tiếp (chạy được với nhiều video có phụ đề thủ công)
    const u = new URL(track.baseUrl, location.origin);
    u.searchParams.set('fmt', 'json3');
    let cues = await fetchParsed(u.toString());
    if (cues.length) return cues;
    // 2) Player đã tự tải phụ đề trước đó
    cues = await fromCaptured((await pageCall('captured', vid)) || [], track);
    if (cues) return cues;
    // 3) Bật CC để player tải (kèm PoToken), rồi bắt response
    setStatus('Đang bật CC để lấy phụ đề gốc…');
    const wait = waitCaptured(vid, 10000);
    pressCC();
    await sleep(150);
    await pageCall('enableTrack', { lang: track.lang, kind: track.kind });
    const rec = await wait;
    if (token !== st.loadToken || !rec) return null;
    return fromCaptured([rec], track);
  }

  async function loadVideo(vid) {
    const token = ++st.loadToken;
    closePort();
    st.cues = [];
    st.chunks = [];
    st.flat = [];
    st.activeIdx = -1;
    st.done = 0;
    st.translating = false;
    st.srcCues = [];
    st.imported = null;
    ensureUI();
    ui.list.replaceChildren();
    showOverlayItem(null);
    setProgress(0);
    setStatus('Đang tìm phụ đề…');
    updateButtons();

    let info = null;
    for (let i = 0; i < 24; i++) {
      info = await pageCall('info');
      if (token !== st.loadToken) return;
      if (info && info.videoId === vid) break;
      await sleep(500);
    }
    const imp = await getImported(vid);
    if (token !== st.loadToken) return;
    const fail = (msg) => (imp ? setImported(imp, []) : setStatus(msg, true));
    if (!info || info.videoId !== vid) return fail('Không đọc được thông tin video — thử tải lại trang (F5).');
    st.title = info.title || '';
    if (!info.tracks.length) return fail('Video không có phụ đề. Có thể nạp bản dịch có sẵn trong menu ⋯');

    const track = pickTrack(info.tracks, st.settings.sourceLang);
    st.track = track;
    setStatus(`Đang tải phụ đề gốc (${track.name})…`);
    const cues = await fetchTrack(track, vid, token);
    if (token !== st.loadToken) return;
    if (!cues || !cues.length) return fail('Không lấy được phụ đề. Bật CC (phím C) rồi chọn "Lấy lại phụ đề" trong menu ⋯');
    st.trackKey = `${track.lang}-${track.kind || 'std'}`;
    if (imp) setImported(imp, cues);
    else setCues(cues, st.trackKey);
  }

  /** Hiển thị bản dịch người dùng tự nạp — không gọi API. */
  function setImported(imp, cues) {
    closePort();
    st.imported = imp;
    if (cues && cues.length) st.srcCues = cues;
    const items = Y.attachEnglish(imp.items, st.srcCues);
    st.cues = items.map((i) => ({ s: i.s, e: i.e, text: i.en || i.vi }));
    st.chunks = [];
    for (let i = 0; i < items.length; i += 100)
      st.chunks.push({ start: i, end: Math.min(i + 100, items.length), items: items.slice(i, i + 100), state: 'done' });
    st.done = st.chunks.length;
    st.translating = false;
    st.autoPending = false;
    renderList();
    applyStyle();
    setProgress(1);
    updateButtons();
    setStatus(`Đang dùng bản dịch đã nạp: ${imp.name} (${items.length} câu) — không gọi API.`);
  }

  function setCues(cues, trackKey) {
    st.imported = null;
    st.srcCues = cues;
    st.cues = cues;
    st.trackKey = trackKey;
    st.chunks = Y.chunkCues(cues, st.settings.chunkSize).map((c) => ({ ...c, items: null, state: 'idle' }));
    st.key = Y.cacheKey({ videoId: st.videoId, trackKey, chunkSize: st.settings.chunkSize, cues });
    renderList();
    applyStyle();
    const kw = String(st.settings.autoKeywords || '')
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    st.autoPending = kw.some((k) => st.title.toLowerCase().includes(k));
    openPort();
    setStatus(`${cues.length} dòng phụ đề gốc${st.track ? ' · ' + st.track.name : ''}. Bấm "Dịch" để bắt đầu.`);
  }

  /* ---------------- giao tiếp với service worker ---------------- */
  function openPort() {
    closePort();
    let p;
    try {
      p = chrome.runtime.connect({ name: 'ytvi' });
    } catch {
      return setStatus('Extension vừa được cập nhật — tải lại trang (F5).', true);
    }
    st.port = p;
    p.onMessage.addListener(onPortMsg);
    p.onDisconnect.addListener(() => {
      if (st.port !== p) return;
      st.port = null;
      st.translating = false;
      stopPing();
      updateButtons();
    });
    p.postMessage({
      type: 'open',
      key: st.key,
      videoId: st.videoId,
      title: st.title,
      chunks: st.chunks.map((c) => st.cues.slice(c.start, c.end)),
    });
  }
  function closePort() {
    stopPing();
    if (st.port) {
      const p = st.port;
      st.port = null;
      try {
        p.disconnect();
      } catch {}
    }
  }
  function ensurePort() {
    if (!st.port) openPort();
    return st.port;
  }
  function startPing() {
    stopPing();
    st.pingTimer = setInterval(() => {
      try {
        st.port?.postMessage({ type: 'ping' });
      } catch {}
    }, 20000);
  }
  function stopPing() {
    clearInterval(st.pingTimer);
    st.pingTimer = null;
  }

  function onPortMsg(m) {
    const c = st.chunks[m.idx];
    switch (m.type) {
      case 'chunk':
        if (!c) return;
        c.items = m.items;
        c.state = 'done';
        renderChunk(m.idx);
        rebuildFlat();
        break;
      case 'chunkState':
        if (!c) return;
        c.state = m.state;
        c.el?.classList.toggle('working', m.state === 'working');
        break;
      case 'progress':
        st.done = m.done;
        st.translating = m.running;
        setProgress(m.total ? m.done / m.total : 0);
        if (m.running) {
          setStatus(`Đang dịch… ${m.done}/${m.total} đoạn`);
          startPing();
        } else {
          stopPing();
          if (m.total && m.done === m.total) setStatus(`Đã dịch xong ✓ (${st.flat.length} câu)`);
          else if (m.done) setStatus(`Đã dịch ${m.done}/${m.total} đoạn. Bấm "Dịch" để tiếp tục.`);
          if (st.autoPending && m.done < m.total) {
            st.autoPending = false;
            startTranslate();
            return;
          }
        }
        st.autoPending = false;
        updateButtons();
        break;
      case 'error':
        if (c) {
          c.state = 'error';
          c.el?.classList.remove('working');
          c.el?.classList.add('error');
        }
        setStatus('Lỗi: ' + m.message, true);
        if (m.fatal) {
          st.translating = false;
          stopPing();
          updateButtons();
        }
        break;
      case 'retry': {
        const sec = Math.round(m.wait / 1000);
        const why = m.status === 429 ? 'Bị giới hạn tốc độ (429)' : `Lỗi ${m.status ? 'HTTP ' + m.status : 'mạng'}`;
        setStatus(`${why} — tự thử lại sau ${sec}s… (${st.done}/${st.chunks.length} đoạn)`, true);
        break;
      }
      case 'done':
        setStatus(`Đã dịch xong ✓ (${st.flat.length} câu)`);
        break;
    }
  }

  function startTranslate() {
    if (!st.cues.length) return;
    const p = ensurePort();
    if (!p) return;
    p.postMessage({ type: 'start', priority: chunkIndexAt(video()?.currentTime || 0) });
    st.translating = true;
    startPing();
    setStatus('Đang dịch…');
    updateButtons();
  }
  function stopTranslate() {
    st.port?.postMessage({ type: 'stop' });
    st.translating = false;
    stopPing();
    updateButtons();
  }

  function chunkIndexAt(t) {
    let lo = 0;
    let hi = st.cues.length - 1;
    let ci = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (st.cues[mid].s <= t) {
        ci = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const k = st.chunks.findIndex((c) => ci >= c.start && ci < c.end);
    return Math.max(0, k);
  }

  /* ---------------- danh sách transcript ---------------- */
  function itemsOf(c) {
    return c.items || st.cues.slice(c.start, c.end).map((q) => ({ s: q.s, e: q.e, en: q.text, vi: null }));
  }
  function rowEl(it) {
    const el = h(
      'div',
      { class: 'ytvi-row', onclick: () => seek(it.s) },
      h('span', { class: 'ytvi-time', text: Y.fmtTime(it.s) }),
      h(
        'div',
        { class: 'ytvi-txt' },
        h('div', { class: 'ytvi-vi', text: it.vi || '' }),
        h('div', { class: 'ytvi-en', text: it.en }),
        it.note ? h('div', { class: 'ytvi-note', text: '💡 ' + it.note }) : null
      )
    );
    return el;
  }
  function renderList() {
    ui.list.replaceChildren();
    st.chunks.forEach((c, i) => {
      c.el = h('div', { class: 'ytvi-chunk' });
      ui.list.append(c.el);
      renderChunk(i);
    });
    rebuildFlat();
  }
  function renderChunk(i) {
    const c = st.chunks[i];
    c.view = itemsOf(c).map((it) => ({ ...it }));
    c.el.replaceChildren(...c.view.map((it) => (it.el = rowEl(it))));
    c.el.classList.toggle('pending', !c.items);
    c.el.classList.remove('working', 'error');
  }
  function rebuildFlat() {
    st.flat = st.chunks.flatMap((c) => c.view || []);
    for (let k = 0; k < st.flat.length; k++) {
      const it = st.flat[k];
      const nx = st.flat[k + 1];
      it.showEnd = nx ? Math.max(it.e, Math.min(nx.s, it.e + 1.5)) : it.e + 1.5;
    }
    st.activeIdx = -1;
    applySearch();
    applyStyle();
  }
  function applySearch() {
    const q = st.query.trim().toLowerCase();
    for (const it of st.flat)
      it.el.hidden = !!q && !((it.vi || '') + ' ' + it.en + ' ' + (it.note || '')).toLowerCase().includes(q);
  }
  function seek(t) {
    const v = video();
    if (v) v.currentTime = Math.max(0, t - 0.05);
    st.userScrollUntil = 0;
  }

  /* ---------------- đồng bộ theo thời gian ---------------- */
  function findIdx(t) {
    const a = st.flat;
    let lo = 0;
    let hi = a.length - 1;
    let k = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid].s <= t) {
        k = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return k >= 0 && t < a[k].showEnd ? k : -1;
  }
  function setActive(k) {
    const prev = st.flat[st.activeIdx];
    prev?.el.classList.remove('active');
    st.activeIdx = k;
    const it = st.flat[k];
    showOverlayItem(it || null);
    showNote(k);
    if (!it) return;
    it.el.classList.add('active');
    const following = Date.now() > st.userScrollUntil && !st.query;
    ui.follow.hidden = following;
    if (following && !st.settings.panelCollapsed) {
      const lr = ui.list.getBoundingClientRect();
      const rr = it.el.getBoundingClientRect();
      const top = ui.list.scrollTop + (rr.top - lr.top) - ui.list.clientHeight / 2 + rr.height / 2;
      ui.list.scrollTo({ top, behavior: 'smooth' });
    }
  }
  function tick() {
    if (dead) return;
    requestAnimationFrame(tick);
    const v = video();
    if (!v || !st.flat.length || !ui.overlay) return;
    const k = findIdx(v.currentTime);
    if (k !== st.activeIdx) setActive(k);
  }

  /* ---------------- giải thích ---------------- */
  // Giải thích của câu đang phát; nếu câu này không có thì giữ giải thích của 1–3 câu ngay trước (để kịp đọc).
  function noteFor(k) {
    for (let j = k; j >= 0 && j > k - 4; j--) if (st.flat[j]?.note) return { it: st.flat[j], current: j === k };
    return null;
  }
  function showNote(k) {
    if (!ui.noteCard || k < 0) return; // khoảng lặng giữa hai câu: giữ nguyên
    const n = noteFor(k);
    ui.noteCard.classList.toggle('empty', !n);
    ui.noteCard.classList.toggle('stale', !!n && !n.current);
    ui.noteText.textContent = n ? n.it.note : 'Câu đang phát không có giải thích.';
    ui.noteTime.textContent = n ? Y.fmtTime(n.it.s) : '';
    ui.noteCard.onclick = n ? () => seek(n.it.s) : null;
    ui.oNote.textContent = n ? n.it.note : '';
    ui.oNote.classList.toggle('empty', !n);
  }

  /* ---------------- overlay trên video ---------------- */
  function showOverlayItem(it) {
    if (!ui.overlay) return;
    const vi = it ? it.vi || '' : '';
    ui.oVi.textContent = vi || (it ? it.en : '');
    ui.oVi.classList.toggle('untranslated', !!it && !vi);
    ui.oEn.textContent = it && vi ? it.en : '';
    ui.overlay.classList.toggle('empty', !it);
  }

  function setupOverlayDrag() {
    const o = ui.overlay;
    for (const ev of ['click', 'dblclick', 'mouseup']) o.addEventListener(ev, (e) => e.stopPropagation());
    o.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const p = playerEl();
      if (!p) return;
      const rect = p.getBoundingClientRect();
      o.classList.add('dragging');
      let val = st.settings.overlayBottom;
      const move = (ev) => {
        val = Math.max(2, Math.min(85, ((rect.bottom - ev.clientY) / rect.height) * 100 - 3));
        o.style.setProperty('--ytvi-bottom', val + '%');
      };
      const up = () => {
        o.classList.remove('dragging');
        document.removeEventListener('mousemove', move, true);
        document.removeEventListener('mouseup', up, true);
        patchSettings({ overlayBottom: Math.round(val * 10) / 10 });
      };
      document.addEventListener('mousemove', move, true);
      document.addEventListener('mouseup', up, true);
    });
  }

  /* ---------------- dựng giao diện ---------------- */
  function btn(act, label, title, extra) {
    return h('button', { class: 'ytvi-btn' + (extra ? ' ' + extra : ''), 'data-act': act, title, text: label });
  }
  function ensureUI() {
    if (ui.panel) return;
    ui.oVi = h('div', { class: 'ytvi-o-vi' });
    ui.oEn = h('div', { class: 'ytvi-o-en' });
    ui.overlay = h('div', { class: 'ytvi-overlay empty', title: 'Kéo để đổi vị trí' }, h('div', { class: 'ytvi-box' }, ui.oVi, ui.oEn));
    ui.oNote = h('div', { class: 'ytvi-onote empty' });
    for (const ev of ['click', 'dblclick', 'mousedown']) ui.oNote.addEventListener(ev, (e) => e.stopPropagation());
    ui.noteText = h('div', { class: 'ytvi-note-text' });
    ui.noteTime = h('span', { class: 'ytvi-note-time' });
    ui.noteCard = h(
      'div',
      { class: 'ytvi-note-card empty', title: 'Bấm để tua tới câu được giải thích' },
      h('div', { class: 'ytvi-note-head' }, h('span', { text: '💡 Giải thích' }), ui.noteTime),
      ui.noteText
    );
    setupOverlayDrag();

    ui.status = h('span', { class: 'ytvi-status-text' });
    ui.bar = h('div', { class: 'ytvi-bar' });
    ui.search = h('input', { class: 'ytvi-search', type: 'search', placeholder: 'Tìm trong phụ đề (EN/VI)…' });
    ui.list = h('div', { class: 'ytvi-list' });
    ui.follow = h('button', { class: 'ytvi-follow', hidden: true, text: '↓ Về câu đang phát' });
    ui.fileInput = h('input', { type: 'file', accept: '.srt,.vtt,.xml,.json', hidden: true });
    ui.importInput = h('input', { type: 'file', accept: '.srt,.vtt,.json', hidden: true });
    ui.menu = h(
      'div',
      { class: 'ytvi-menu', hidden: true },
      btn('bigger', 'Chữ phụ đề lớn hơn (A+)'),
      btn('smaller', 'Chữ phụ đề nhỏ hơn (A−)'),
      btn('notes-video', 'Bật/tắt giải thích trên video'),
      btn('retranslate', 'Dịch lại đoạn đang xem'),
      btn('export-vi', 'Tải .srt tiếng Việt'),
      btn('export-bi', 'Tải .srt song ngữ'),
      btn('import', 'Nạp bản dịch có sẵn (.srt / .vtt / .json)…'),
      btn('export-src', 'Tải phụ đề gốc (.srt) để tự dịch'),
      btn('remove-import', 'Bỏ bản dịch đã nạp'),
      btn('load-file', 'Mở file phụ đề gốc (.srt / .vtt)…'),
      btn('reload', 'Lấy lại phụ đề gốc'),
      btn('clear-cache', 'Xóa bản dịch đã lưu của video này'),
      btn('options', 'Cài đặt (API key, thuật ngữ…)')
    );
    ui.btnTranslate = btn('translate', 'Dịch', 'Dịch toàn bộ video', 'primary');
    ui.btnBi = btn('bilingual', 'EN', 'Hiện thêm câu tiếng Anh (Alt+B)');
    ui.btnOverlay = btn('overlay', 'CC', 'Hiện/ẩn phụ đề trên video (Alt+V)');
    ui.btnNotes = btn('notes', '💡', 'Hiện/ẩn giải thích (Alt+N)');
    ui.panel = h(
      'div',
      { id: 'ytvi-panel' },
      h(
        'div',
        { class: 'ytvi-head' },
        h('div', { class: 'ytvi-title', text: 'Vietsub', title: 'YT Vietsub — phụ đề tiếng Việt' }),
        h(
          'div',
          { class: 'ytvi-actions' },
          ui.btnTranslate,
          ui.btnBi,
          ui.btnOverlay,
          ui.btnNotes,
          btn('menu', '⋯', 'Thêm'),
          (ui.btnCollapse = btn('collapse', '▾', 'Thu gọn / mở rộng'))
        )
      ),
      h('div', { class: 'ytvi-status' }, ui.status, h('div', { class: 'ytvi-progress' }, ui.bar)),
      ui.noteCard,
      ui.menu,
      h('div', { class: 'ytvi-body' }, ui.search, ui.list, ui.follow),
      ui.fileInput,
      ui.importInput
    );

    ui.panel.addEventListener('click', onAction);
    ui.search.addEventListener('input', () => {
      st.query = ui.search.value;
      applySearch();
    });
    ui.search.addEventListener('keydown', (e) => e.stopPropagation()); // không để YouTube bắt phím khi gõ
    const userScroll = () => (st.userScrollUntil = Date.now() + 5000);
    ui.list.addEventListener('wheel', userScroll, { passive: true });
    ui.list.addEventListener('touchmove', userScroll, { passive: true });
    ui.list.addEventListener('mousedown', (e) => e.target === ui.list && userScroll());
    ui.follow.addEventListener('click', () => {
      st.userScrollUntil = 0;
      const k = st.activeIdx;
      st.activeIdx = -1;
      if (k >= 0) setActive(k);
    });
    ui.importInput.addEventListener('change', async () => {
      const f = ui.importInput.files[0];
      ui.importInput.value = '';
      if (!f || !st.videoId) return;
      const items = Y.importItems(await f.text());
      if (!items.length) return setStatus('Không đọc được bản dịch trong file này (cần .srt/.vtt có mốc thời gian hoặc .json).', true);
      const other = Y.extractVideoId(f.name);
      if (other && other !== st.videoId && !confirm(`Tên file có ID video ${other}, khác video đang xem (${st.videoId}). Vẫn nạp cho video này?`)) return;
      const imp = { name: f.name, items, updated: Date.now() };
      setImported(imp);
      try {
        await chrome.storage.local.set({ ['imp:' + st.videoId]: imp });
      } catch {
        setStatus('Không lưu được bản dịch — tải lại trang (F5) rồi thử lại.', true);
      }
    });
    ui.fileInput.addEventListener('change', async () => {
      const f = ui.fileInput.files[0];
      ui.fileInput.value = '';
      if (!f) return;
      const text = await f.text();
      const cues = Y.parseTimedText(text);
      if (!cues.length) return setStatus('Không đọc được file phụ đề này.', true);
      st.loadToken++;
      st.track = { name: f.name };
      setCues(cues, 'file-' + Y.hash(text));
    });
    document.addEventListener('click', (e) => {
      if (!ui.menu.hidden && !ui.menu.contains(e.target) && e.target.dataset?.act !== 'menu') ui.menu.hidden = true;
    });

    const ro = new ResizeObserver(() => layout());
    const watch = () => {
      const p = playerEl();
      if (p && !p.__ytviObserved) {
        p.__ytviObserved = true;
        ro.observe(p);
      }
    };
    setInterval(() => {
      watch();
      mount();
    }, 1000);
    watch();
    mount();
    applyStyle();
    updateButtons();
  }

  function mount() {
    if (dead || !ui.panel || !st.videoId) return;
    const p = playerEl();
    if (p && ui.overlay.parentElement !== p) p.append(ui.overlay);
    if (p && ui.oNote.parentElement !== p) p.append(ui.oNote);
    const sec = $('#secondary-inner') || $('#secondary');
    if (sec && ui.panel.parentElement !== sec) {
      ui.panel.classList.remove('floating');
      sec.prepend(ui.panel);
      layout();
    } else if (!sec && !ui.panel.isConnected) {
      ui.panel.classList.add('floating');
      document.body.append(ui.panel);
    }
  }
  function layout() {
    const p = playerEl();
    if (!p || !ui.panel) return;
    const ph = p.clientHeight;
    ui.overlay.style.setProperty('--ytvi-base', Math.max(13, Math.min(42, ph * 0.042)) + 'px');
    ui.panel.style.setProperty('--ytvi-panel-h', Math.min(Math.max(ph, 380), window.innerHeight - 100) + 'px');
  }

  function applyStyle() {
    const s = st.settings;
    if (ui.overlay) {
      ui.overlay.style.setProperty('--ytvi-scale', s.fontScale);
      ui.overlay.style.setProperty('--ytvi-bottom', s.overlayBottom + '%');
      ui.overlay.style.setProperty('--ytvi-bg', `rgba(8,8,8,${s.bgOpacity})`);
      ui.overlay.classList.toggle('hidden', !s.showOverlay);
      ui.overlay.classList.toggle('bi', !!s.bilingual);
      ui.overlay.classList.toggle('en-above', s.enPosition === 'above');
    }
    if (ui.panel) {
      ui.panel.classList.toggle('collapsed', !!s.panelCollapsed);
      ui.panel.classList.toggle('notes-off', !s.showNotes);
      // chỉ hiện thẻ giải thích khi video đang xem có ít nhất một câu được giải thích
      ui.panel.classList.toggle('has-notes', st.flat.some((it) => it.note));
    }
    if (ui.oNote) {
      ui.oNote.classList.toggle('hidden', !(s.showNotes && s.notesOnVideo));
      ui.oNote.style.setProperty('--ytvi-scale', s.fontScale);
    }
    const hide = s.showOverlay && s.hideNative && st.cues.length > 0 && !!st.videoId;
    document.documentElement.classList.toggle('ytvi-hide-native', hide);
  }

  function updateButtons() {
    if (!ui.panel) return;
    const total = st.chunks.length;
    const s = st.settings;
    ui.btnTranslate.disabled = !total || !!st.imported;
    ui.btnTranslate.textContent = st.translating ? 'Dừng' : total && st.done === total ? 'Đã dịch ✓' : st.done ? 'Dịch tiếp' : 'Dịch';
    if (st.imported) ui.btnTranslate.textContent = 'Bản đã nạp';
    ui.btnTranslate.classList.toggle('stop', st.translating);
    ui.btnBi.classList.toggle('on', !!s.bilingual);
    ui.btnOverlay.classList.toggle('on', !!s.showOverlay);
    ui.btnNotes.classList.toggle('on', !!s.showNotes);
    ui.btnCollapse.textContent = s.panelCollapsed ? '▸' : '▾';
  }
  function setStatus(text, isErr) {
    if (!ui.status) return;
    ui.status.textContent = text;
    ui.status.classList.toggle('err', !!isErr);
  }
  function setProgress(f) {
    if (ui.bar) ui.bar.style.width = Math.round(f * 100) + '%';
  }

  function download(name, text) {
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' })), download: name });
    document.body.append(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 1000);
  }
  const safeName = () => (st.title || st.videoId || 'video').replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 90).trim();

  async function onAction(e) {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act !== 'menu') ui.menu.hidden = true;
    const s = st.settings;
    switch (act) {
      case 'translate':
        if (st.translating) stopTranslate();
        else startTranslate();
        break;
      case 'bilingual':
        patchSettings({ bilingual: !s.bilingual });
        break;
      case 'overlay':
        patchSettings({ showOverlay: !s.showOverlay });
        break;
      case 'smaller':
        patchSettings({ fontScale: Math.max(0.6, Math.round((s.fontScale - 0.1) * 10) / 10) });
        break;
      case 'bigger':
        patchSettings({ fontScale: Math.min(2.2, Math.round((s.fontScale + 0.1) * 10) / 10) });
        break;
      case 'notes':
        patchSettings({ showNotes: !s.showNotes });
        break;
      case 'notes-video':
        patchSettings({ notesOnVideo: !s.notesOnVideo, showNotes: true });
        break;
      case 'collapse':
        patchSettings({ panelCollapsed: !s.panelCollapsed });
        break;
      case 'menu':
        ui.menu.hidden = !ui.menu.hidden;
        break;
      case 'retranslate': {
        if (!st.chunks.length) return;
        if (st.imported) return setStatus('Đang dùng bản dịch đã nạp. Chọn "Bỏ bản dịch đã nạp" để dịch bằng API.');
        const i = chunkIndexAt(video()?.currentTime || 0);
        st.chunks[i].items = null;
        renderChunk(i);
        rebuildFlat();
        st.chunks[i].el.classList.add('working');
        ensurePort()?.postMessage({ type: 'retranslate', idx: i });
        setStatus(`Đang dịch lại đoạn ${i + 1}…`);
        break;
      }
      case 'export-vi':
      case 'export-bi':
        if (!st.flat.length) return;
        download(`${safeName()}.${act === 'export-vi' ? 'vi' : 'vi-en'}.srt`, Y.toSrt(st.flat, act === 'export-vi' ? 'vi' : 'bi'));
        break;
      case 'import':
        ui.importInput.click();
        break;
      case 'export-src':
        if (!st.srcCues.length) return setStatus('Chưa có phụ đề gốc của video này.', true);
        download(
          `${safeName()} [${st.videoId}].en.srt`,
          Y.toSrt(st.srcCues.map((c) => ({ s: c.s, e: c.e, en: c.text, vi: '' })), 'vi')
        );
        break;
      case 'remove-import':
        if (!st.imported) return setStatus('Video này chưa có bản dịch nạp từ file.');
        st.imported = null;
        await chrome.storage.local.remove('imp:' + st.videoId);
        if (st.srcCues.length) setCues(st.srcCues, st.trackKey || 'src');
        else loadVideo(st.videoId);
        break;
      case 'load-file':
        ui.fileInput.click();
        break;
      case 'reload':
        if (st.videoId) loadVideo(st.videoId);
        break;
      case 'clear-cache':
        if (!st.videoId || !confirm('Xóa mọi bản dịch đã lưu của video này?')) return;
        stopTranslate();
        await send({ type: 'clearCache', videoId: st.videoId });
        st.chunks.forEach((c) => (c.items = null));
        st.done = 0;
        renderList();
        openPort();
        setProgress(0);
        setStatus('Đã xóa bản dịch đã lưu.');
        updateButtons();
        break;
      case 'options':
        send({ type: 'openOptions' });
        break;
    }
  }

  /* ---------------- phím tắt ---------------- */
  document.addEventListener(
    'keydown',
    (e) => {
      if (dead || !st.videoId || !e.altKey || e.ctrlKey || e.metaKey) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.code === 'KeyV') patchSettings({ showOverlay: !st.settings.showOverlay });
      else if (e.code === 'KeyB') patchSettings({ bilingual: !st.settings.bilingual });
      else if (e.code === 'KeyN') patchSettings({ showNotes: !st.settings.showNotes });
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    true
  );

  /* ---------------- điều hướng SPA của YouTube ---------------- */
  function currentVideoId() {
    return location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null;
  }
  function onNav() {
    if (dead) return;
    const id = currentVideoId();
    if (id === st.videoId) return;
    st.videoId = id;
    if (id) {
      loadVideo(id);
    } else {
      st.loadToken++;
      closePort();
      st.cues = [];
      st.flat = [];
      ui.panel?.remove();
      ui.overlay?.remove();
      ui.oNote?.remove();
      applyStyle();
    }
  }

  document.documentElement.dataset.ytviInstance = INSTANCE;
  document.dispatchEvent(new Event('ytvi-takeover'));
  // Bản này bị vô hiệu (extension đã reload) mà chưa có bản mới thay: nhắc tải lại trang
  const orphanTimer = setInterval(() => {
    if (dead) return clearInterval(orphanTimer);
    if (!chrome.runtime?.id) {
      clearInterval(orphanTimer);
      setStatus('Extension vừa được cập nhật — tải lại trang (F5) để dùng bản mới.', true);
    }
  }, 3000);

  loadSettings().then(() => {
    document.addEventListener('yt-navigate-finish', () => setTimeout(onNav, 50));
    setInterval(onNav, 1000);
    onNav();
    requestAnimationFrame(tick);
  });
})();
