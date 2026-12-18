const path = require('path');
const SRC = path.join(__dirname, '..', 'src');
const assert = require('assert');
const fs = require('fs'); const vm = require('vm');
const Y = require(path.join(SRC, 'core.js'));

// json3 (ASR-like, overlapping, append events)
const j3 = JSON.stringify({events:[
 {tStartMs:0,dDurationMs:200000,wWinId:1},
 {tStartMs:1000,dDurationMs:5000,wWinId:1,segs:[{utf8:"so"},{utf8:" the agent",tOffsetMs:300}]},
 {tStartMs:3000,dDurationMs:3000,wWinId:1,aAppend:1,segs:[{utf8:"\n"}]},
 {tStartMs:3000,dDurationMs:4000,wWinId:1,segs:[{utf8:"takes an action."}]},
]});
let c = Y.parseTimedText(j3);
assert.deepStrictEqual(c.map(x=>x.text), ['so the agent','takes an action.']);
assert.strictEqual(c[0].e, 3); // clamped
// srv3 xml + entities
c = Y.parseTimedText('<?xml version="1.0"?><timedtext><body><p t="1500" d="2000">it&#39;s <s>a</s> test</p><p t="4000" d="1000">x &amp;amp; y</p></body></timedtext>');
assert.deepStrictEqual(c.map(x=>x.text), ["it's a test", 'x & y']); assert.strictEqual(c[0].s, 1.5);
// srv1
c = Y.parseTimedText('<transcript><text start="0.5" dur="1.2">hello &amp;#39;world&amp;#39;</text></transcript>');
assert.strictEqual(c[0].text, "hello 'world'");
// srt / vtt
c = Y.parseTimedText("1\n00:00:01,000 --> 00:00:03,500\nHello <i>there</i>\n\n2\n00:00:04,000 --> 00:00:05,000\nNext line\nsecond\n");
assert.deepStrictEqual(c.map(x=>[x.s,x.e,x.text]), [[1,3.5,'Hello there'],[4,5,'Next line second']]);
c = Y.parseTimedText("WEBVTT\n\n00:01.000 --> 00:02.000 align:start\nVTT cue\n");
assert.deepStrictEqual([c[0].s,c[0].e,c[0].text],[1,2,'VTT cue']);

// chunking
const cues = Array.from({length:100},(_,i)=>({s:i*2,e:i*2+2,text: i%7===6? `line ${i}.` : `line ${i}`}));
const ch = Y.chunkCues(cues, 40);
assert.strictEqual(ch[0].start,0); assert.strictEqual(ch.at(-1).end,100);
for (let i=1;i<ch.length;i++) assert.strictEqual(ch[i].start, ch[i-1].end);
assert.ok(/\.$/.test(cues[ch[0].end-1].text), 'chunk ends at sentence');
console.log('chunks', ch.map(x=>x.end-x.start));

// normalize groups: well-formed
let n = Y.normalizeGroups(cues.slice(0,6), [{ids:[1,2],vi:'A'},{ids:[3],vi:'B'},{ids:[4,5,6],vi:'C'}], 4);
assert.deepStrictEqual(n.items.map(i=>[i.s,i.e,i.vi]), [[0,4,'A'],[4,6,'B'],[6,12,'C']]); assert.ok(!n.suspicious);
// missing ids / out of order / first group not starting at 1
n = Y.normalizeGroups(cues.slice(0,6), [{ids:[4,5],vi:'C'},{ids:[2],vi:'A'},{ids:[99],vi:'bad'}], 4);
assert.deepStrictEqual(n.items.map(i=>[i.s,i.e,i.vi]), [[0,6,'A'],[6,12,'C']]);
assert.strictEqual(Y.normalizeGroups(cues.slice(0,3), [], 4), null);
// long split
const lc = [{s:0,e:4,text:'aaaa aaaa aaaa'},{s:4,e:8,text:'bbbb bbbb bbbb'},{s:8,e:12,text:'cccc cccc cccc'}];
const longVi = 'Đây là một câu tiếng Việt khá dài để kiểm tra chức năng tách đôi, còn đây là nửa sau của câu cũng khá dài nữa.';
n = Y.normalizeGroups(lc, [{ids:[1,2,3], vi: longVi}], 4);
assert.strictEqual(n.items.length, 2); assert.strictEqual(n.items[0].s,0); assert.strictEqual(n.items[1].e,12);
assert.strictEqual(n.items[0].e, n.items[1].s === 4 ? 4 : n.items[0].e);
console.log('split', n.items.map(i=>[i.s,i.e,i.vi]));

// LLM json parsing
assert.deepStrictEqual(Y.parseLLMJson('```json\n{"groups":[{"ids":[1],"vi":"x"},],}\n```').groups[0].vi, 'x');
assert.strictEqual(Y.parseLLMJson('nope'), null);

// prompt + srt
const p = Y.buildPrompt(Y.DEFAULT_SETTINGS, {title:'Lecture 1', lines:['a','b'], prev:['p'], next:['n'], terms:{'tool call':'lời gọi công cụ'}});
assert.ok(p.user.includes('[2] b') && p.user.includes('GLOSSARY') && !p.user.includes('# Mỗi dòng'));
assert.ok(p.system.includes('CS329Z'));
const srt = Y.toSrt([{s:1.25,e:3,en:'hi',vi:'chào'}],'bi');
assert.strictEqual(srt, '1\n00:00:01,250 --> 00:00:03,000\nchào\nhi\n');
assert.strictEqual(Y.fmtTime(3725), '1:02:05'); assert.strictEqual(Y.fmtTime(65), '1:05');
// nạp bản dịch có sẵn
const bi = Y.toSrt([{s:1,e:3,vi:'Agent thực hiện một hành động.',en:'The agent takes an action.'}],'bi');
assert.deepStrictEqual(Y.importItems(bi), [{s:1,e:3,vi:'Agent thực hiện một hành động.',en:'The agent takes an action.'}]);
assert.deepStrictEqual(Y.importItems('1\n00:00:01,000 --> 00:00:02,000\nHôm nay ta học agent\nvà tool use\n').map(i=>[i.vi,i.en]), [['Hôm nay ta học agent và tool use','']]);
assert.deepStrictEqual(Y.importItems(JSON.stringify({items:[{start:'00:00:05,000',text:'Hai'},{start:1,end:2,vi:'Một'}]})).map(i=>[i.s,i.e,i.vi]), [[1,2,'Một'],[5,8,'Hai']]);
assert.deepStrictEqual(Y.importItems('không phải phụ đề'), []);
assert.strictEqual(Y.attachEnglish([{s:0,e:4,vi:'x',en:''}],[{s:0,e:2,text:'a'},{s:2,e:4,text:'b'},{s:4,e:6,text:'c'}])[0].en, 'a b');
assert.strictEqual(Y.extractVideoId('CS329Z Lecture 3 [dQw4w9WgXcQ].vi.srt'), 'dQw4w9WgXcQ');
assert.strictEqual(Y.extractVideoId('dQw4w9WgXcQ.vi.srt'), 'dQw4w9WgXcQ');
assert.strictEqual(Y.extractVideoId('Engineering.srt'), null);
// giải thích (note)
n = Y.normalizeGroups(cues.slice(0,3), [{ids:[1,2],vi:'A',note:'Giải thích A'},{ids:[3],vi:'B'}], 4);
assert.strictEqual(n.items[0].note, 'Giải thích A'); assert.ok(!('note' in n.items[1]));
assert.strictEqual(Y.importItems('1\n00:00:01,000 --> 00:00:02,000\nCâu tiếng Việt.\nEnglish line.\n💡 Giải thích ngắn.\n')[0].note, 'Giải thích ngắn.');
assert.strictEqual(Y.importItems(JSON.stringify([{start:1,end:2,vi:'Một',note:'N'}]))[0].note, 'N');
assert.ok(Y.buildPrompt({...Y.DEFAULT_SETTINGS, explain:true},{lines:['a']}).system.includes('"note"'));
assert.ok(!Y.buildPrompt({...Y.DEFAULT_SETTINGS, explain:false},{lines:['a']}).system.includes('"note"'));
console.log('core tests passed');

// ---- background pipeline with stubbed chrome + fetch ----
const store = {}; const posted = [];
let calls = 0;
const fakeModel = async (url, opt) => {
  calls++;
  const body = JSON.parse(opt.body);
  const user = body.messages[1].content;
  const ids = [...user.matchAll(/^\[(\d+)\]/gm)].map(m=>+m[1]);
  if (calls === 1) return { ok:false, status:429, headers:{get:()=> '0.01'}, text: async()=> '{"error":{"message":"rate"}}' };
  const groups = []; for (let i=0;i<ids.length;i+=2) groups.push({ids: ids.slice(i,i+2), vi: 'VI '+ids.slice(i,i+2).join('-')});
  const content = JSON.stringify({groups, terms:{agent:'agent'}});
  return { ok:true, status:200, headers:{get:()=>null}, text: async()=> JSON.stringify({choices:[{message:{content}}]}) };
};
let connectCb, msgCb;
const port = { name:'ytvi', postMessage: m=>posted.push(m), onMessage:{addListener:f=>port._m=f}, onDisconnect:{addListener:f=>port._d=f} };
const session = {}; let alarmCb, reloaded = 0; const files = { 'manifest.json': 'v1' };
const chrome = {
  storage:{local:{ get: async k => k==null? {...store} : (typeof k==='string'? {[k]:store[k]}: {}), set: async o => Object.assign(store,o), remove: async ks=>ks.forEach(k=>delete store[k]) },
           session:{ get: async k => ({[k]: session[k]}), set: async o => Object.assign(session,o) }},
  runtime:{ onInstalled:{addListener(){}}, onConnect:{addListener:f=>connectCb=f}, onMessage:{addListener:f=>msgCb=f}, openOptionsPage(){},
            getURL: f => 'ext://' + f, reload: () => reloaded++ },
  management:{ getSelf: async () => ({ installType: 'development' }) },
  alarms:{ get: async () => null, create(){}, onAlarm:{ addListener: f => alarmCb = f } },
  tabs:{ query: async () => [] }, scripting:{},
  action:{onClicked:{addListener(){}}},
};
const fileFetch = async (u) => ({ ok: true, text: async () => files[u.slice(6)] || '' });
store.settings = {...Y.DEFAULT_SETTINGS, apiKey:'k', concurrency:2};
const ctx = { chrome, fetch: (u, o) => String(u).startsWith('ext://') ? fileFetch(u) : fakeModel(u, o), console, setTimeout, clearTimeout, DOMException, AbortController, URL, JSON, Promise };
ctx.self = ctx; ctx.globalThis = ctx;
ctx.importScripts = (f) => vm.runInContext(fs.readFileSync(path.join(SRC, f),'utf8'), ctx);
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(SRC, 'background.js'),'utf8'), ctx);
connectCb(port);
const chunks = Y.chunkCues(cues, 40).map(c=>cues.slice(c.start,c.end));
(async () => {
  port._m({type:'open', key:'tr:vid:k', videoId:'vid', title:'T', chunks});
  await new Promise(r=>setTimeout(r,50));
  port._m({type:'start', priority:1});
  for (let i=0;i<100 && !posted.some(m=>m.type==='done');i++) await new Promise(r=>setTimeout(r,50));
  const got = posted.filter(m=>m.type==='chunk');
  assert.strictEqual(got.length, chunks.length, 'all chunks translated');
  assert.strictEqual(got[0].idx, 1, 'priority chunk first');
  assert.ok(posted.some(m=>m.type==='done'));
  assert.strictEqual(Object.keys(store['tr:vid:k'].chunks).length, chunks.length);
  assert.strictEqual(store['tr:vid:k'].terms.agent, 'agent');
  // re-open uses cache, no new calls
  const before = calls; posted.length = 0;
  port._m({type:'open', key:'tr:vid:k', videoId:'vid', title:'T', chunks});
  await new Promise(r=>setTimeout(r,50));
  assert.strictEqual(posted.filter(m=>m.type==='chunk' && m.cached).length, chunks.length);
  assert.strictEqual(calls, before);
  // missing api key -> fatal error
  store.settings.apiKey=''; posted.length=0;
  port._m({type:'open', key:'tr:vid2:k', videoId:'vid2', title:'T', chunks}); await new Promise(r=>setTimeout(r,30));
  port._m({type:'start', priority:0}); await new Promise(r=>setTimeout(r,30));
  assert.ok(posted.some(m=>m.type==='error' && m.fatal));
  // hết quota ngày -> lỗi fatal, dừng hàng đợi, báo retry trước đó không xảy ra
  store.settings.apiKey='k'; posted.length=0;
  ctx.fetch = async () => ({ ok:false, status:429, headers:{get:()=>null},
    text: async()=> '[{"error":{"code":429,"message":"Quota exceeded for metric generate_content_free_tier_requests","details":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"},{"retryDelay":"12s"}]}}]' });
  port._m({type:'open', key:'tr:vid3:k', videoId:'vid3', title:'T', chunks}); await new Promise(r=>setTimeout(r,30));
  port._m({type:'start', priority:0}); await new Promise(r=>setTimeout(r,50));
  const fe = posted.find(m=>m.type==='error');
  assert.ok(fe && fe.fatal && /hết lượt miễn phí/.test(fe.message), 'daily quota is fatal');
  assert.ok(!posted.some(m=>m.type==='retry'));
  // 429 theo phút -> báo retry với thời gian chờ lấy từ body
  posted.length=0; let n429 = 0;
  ctx.fetch = async (u, o) => n429++ === 0
    ? { ok:false, status:429, headers:{get:()=>null}, text: async()=> '{"error":{"message":"Please retry in 0.05s"}}' }
    : fakeModel(u, o);
  port._m({type:'open', key:'tr:vid4:k', videoId:'vid4', title:'T', chunks: chunks.slice(0,1)}); await new Promise(r=>setTimeout(r,30));
  port._m({type:'start', priority:0});
  for (let i=0;i<60 && !posted.some(m=>m.type==='done');i++) await new Promise(r=>setTimeout(r,50));
  const rt = posted.find(m=>m.type==='retry');
  assert.ok(rt && rt.status===429 && rt.wait < 1000, 'retry reported with body delay');
  assert.ok(posted.some(m=>m.type==='done'));
  // tự reload khi file trên đĩa thay đổi
  ctx.fetch = (u) => fileFetch(u);
  assert.ok(session.fp, 'fingerprint stored at startup');
  await alarmCb({ name: 'watch-files' }); await new Promise(r=>setTimeout(r,20));
  assert.strictEqual(reloaded, 0, 'no reload when files unchanged');
  files['src/content.js'] = 'new code';
  await alarmCb({ name: 'watch-files' }); await new Promise(r=>setTimeout(r,20));
  assert.strictEqual(reloaded, 1, 'reload after files changed');
  console.log('background pipeline passed; model calls =', calls);
})().catch(e=>{console.error(e); process.exit(1);});
