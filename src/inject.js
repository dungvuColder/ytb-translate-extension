/* Chạy trong MAIN world của trang YouTube (document_start).
 * - Bắt các response /api/timedtext mà chính player tải (có PoToken hợp lệ).
 * - Trả lời content script: danh sách track phụ đề, response đã bắt, yêu cầu player bật track. */
(() => {
  'use strict';
  if (window.__ytviInjected) return;
  window.__ytviInjected = true;

  const captured = [];
  const isTimedText = (u) => typeof u === 'string' && u.includes('/api/timedtext');

  function emit(url, text) {
    if (!text || text.length < 20) return;
    captured.push({ url, text });
    if (captured.length > 12) captured.shift();
    window.postMessage({ __ytvi: 'captured', url, text }, location.origin);
  }

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || String(input || '');
    const p = origFetch.apply(this, arguments);
    if (isTimedText(url)) {
      p.then((r) => r.clone().text())
        .then((t) => emit(url, t))
        .catch(() => {});
    }
    return p;
  };

  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__ytviUrl = String(url || '');
    return XO.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    if (isTimedText(this.__ytviUrl)) {
      this.addEventListener('load', () => {
        try {
          const t =
            this.responseType === '' || this.responseType === 'text'
              ? this.responseText
              : typeof this.response === 'string'
                ? this.response
                : '';
          emit(this.responseURL || this.__ytviUrl, t);
        } catch {}
      });
    }
    return XS.apply(this, arguments);
  };

  const player = () => document.getElementById('movie_player');

  function trackName(t) {
    const n = t.name || {};
    return n.simpleText || (n.runs || []).map((r) => r.text).join('') || t.languageCode;
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__ytviReq == null) return;
    const { __ytviReq: id, cmd, arg } = e.data;
    let result = null;
    try {
      if (cmd === 'info') {
        const p = player();
        const pr = (p && p.getPlayerResponse && p.getPlayerResponse()) || window.ytInitialPlayerResponse;
        const tracks = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
        result = {
          videoId: pr?.videoDetails?.videoId || null,
          title: pr?.videoDetails?.title || document.title,
          tracks: tracks.map((t) => ({
            baseUrl: t.baseUrl,
            lang: t.languageCode,
            kind: t.kind || '',
            name: trackName(t),
            vssId: t.vssId || '',
          })),
        };
      } else if (cmd === 'captured') {
        result = captured.filter((c) => c.url.includes('v=' + arg)).map((c) => ({ url: c.url, text: c.text }));
      } else if (cmd === 'enableTrack') {
        const p = player();
        try {
          p.loadModule && p.loadModule('captions');
        } catch {}
        try {
          const opt = { languageCode: arg.lang };
          if (arg.kind) opt.kind = arg.kind;
          p.setOption('captions', 'track', opt);
        } catch {}
        result = true;
      }
    } catch (err) {
      result = { error: String(err) };
    }
    window.postMessage({ __ytviRes: id, result }, location.origin);
  });
})();
