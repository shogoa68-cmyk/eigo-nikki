// ドライブへの自動バックアップの「頭脳」（index.html の BACKUP-START〜BACKUP-END）のテスト
// 動かし方：node --test tests/   （Node 18 以上。ほかに入れるものはありません）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const m = html.match(/\/\* =+ BACKUP-START[\s\S]*?BACKUP-END =+ \*\//);
assert.ok(m, 'index.html に BACKUP-START〜BACKUP-END の区切りがありません');
const NAMES = ['trimEssays', 'normalizeData', 'bkSave', 'storageBytes', 'bkDecide', 'bkPayload', 'bkApi', 'bkRun', 'bkRestore', 'BK'];
const B = new Function(m[0] + '\nreturn {' + NAMES.join(',') + '};')();

const essay = i => ({ id: 'e' + i, title: 'T' + i, text: 'x', createdAt: 1000 - i });
const baseS = () => ({ cards: [{ id: 'c1', word: 'apple' }], settings: { cap: 8, rate: 0.9 }, diaries: [], essays: [], dictCache: {}, outputs: [] });

/* ---------- 50件で黙って消えないこと ---------- */
test('英文が50件をこえても消さず、古いものを「保管待ち」に移す', () => {
  const S = baseS(); S.essays = Array.from({ length: 53 }, (_, i) => essay(i));
  const n = B.trimEssays(S, 50);
  assert.equal(n, 3);
  assert.equal(S.essays.length, 50);
  assert.deepEqual(S.oldEssays.map(e => e.id), ['e50', 'e51', 'e52']);
  B.trimEssays(S, 50);                                   // 2回やっても、ふえない
  assert.equal(S.oldEssays.length, 3);
});
test('50件以下なら何もしない', () => {
  const S = baseS(); S.essays = [essay(1)];
  assert.equal(B.trimEssays(S, 50), 0); assert.equal(S.essays.length, 1);
});

/* ---------- 読み込み（手動のファイル・ドライブのファイル、どちらも） ---------- */
test('手動の書き出しファイルも、ドライブのバックアップも読み込める', () => {
  const raw = baseS();
  assert.equal(B.normalizeData(JSON.parse(JSON.stringify(raw))).cards.length, 1);
  const wrapped = JSON.parse(B.bkPayload(raw, 123, 'dev1', 'iPhone'));
  assert.equal(wrapped.app, 'my-eigo'); assert.equal(wrapped.kind, 'backup'); assert.equal(wrapped.savedAt, 123);
  const d = B.normalizeData(wrapped);
  assert.equal(d.cards[0].word, 'apple');
  assert.deepEqual(d.oldEssays, []);
  assert.ok(d.autoState && d.dictCache && Array.isArray(d.diaries));
});
test('形のおかしいファイルは読み込まない', () => {
  assert.throws(() => B.normalizeData({ hello: 1 }));
  assert.throws(() => B.normalizeData(null));
});
test('バックアップには、APIキーなどの秘密が入る場所がない（S だけを入れる）', () => {
  const p = JSON.parse(B.bkPayload(baseS(), 1, 'd', 'PC'));
  assert.deepEqual(Object.keys(p).sort(), ['app', 'data', 'device', 'dname', 'kind', 'savedAt', 'v']);
});

/* ---------- 容量がいっぱいのとき ---------- */
function fakeLS(limit) {
  const m = new Map();
  const size = () => [...m].reduce((s, [k, v]) => s + (k.length + v.length) * 2, 0);
  return {
    get length() { return m.size; }, key: i => [...m.keys()][i] ?? null,
    getItem: k => (m.has(k) ? m.get(k) : null), removeItem: k => { m.delete(k); },
    setItem(k, v) { const old = m.get(k); m.set(k, String(v)); if (size() > limit) { if (old === undefined) m.delete(k); else m.set(k, old); const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; } }
  };
}
test('ふつうに保存できる', () => {
  const ls = fakeLS(1e6), S = baseS();
  assert.deepEqual(B.bkSave(ls, 'k', S, 'snap'), { ok: true, freed: [] });
  assert.equal(JSON.parse(ls.getItem('k')).cards.length, 1);
});
test('いっぱいのときは、作り直せる一時データ（前回の全文→辞書の結果）から消して、学習データを守る', () => {
  const S = baseS(); S.dictCache = { a: 'x'.repeat(4000) };
  const ls = fakeLS(8000); ls.setItem('snap', 'y'.repeat(2500));
  const r = B.bkSave(ls, 'k', S, 'snap');
  assert.equal(r.ok, true);
  assert.deepEqual(r.freed, ['snap', 'dict']);
  assert.equal(ls.getItem('snap'), null);
  assert.deepEqual(JSON.parse(ls.getItem('k')).dictCache, {});
});
test('それでも入らないときは ok:false を返す（あとで画面で知らせる）', () => {
  const S = baseS(); S.essays = [{ id: 'big', text: 'z'.repeat(10000) }];
  const r = B.bkSave(fakeLS(5000), 'k', S, 'snap');
  assert.equal(r.ok, false);
});
test('使っている量を数える', () => {
  const ls = fakeLS(1e6); ls.setItem('ab', 'cd');
  assert.equal(B.storageBytes(ls), 8);
});

/* ---------- スマホとPC：ぶつかったとき ---------- */
test('ぶつかりの判定', () => {
  assert.equal(B.bkDecide(null, {}, 'me'), 'create');
  assert.equal(B.bkDecide({ savedAt: 5, device: 'pc' }, { lastSeen: 5 }, 'me'), 'update');        // 前回この端末が見たまま
  assert.equal(B.bkDecide({ savedAt: 9, device: 'me' }, { lastSeen: 5 }, 'me'), 'update');        // 自分が書いたもの
  assert.equal(B.bkDecide({ savedAt: 9, device: 'pc' }, { lastSeen: 5 }, 'me'), 'conflict');      // ほかの端末があとで書いた
  assert.equal(B.bkDecide({ savedAt: 9, device: 'old' }, {}, 'new'), 'conflict');                 // 新しいスマホ：先に戻すか聞く
});

/* ---------- ドライブとのやりとり（にせものの fetch で確かめる） ---------- */
function fakeDrive() {
  const files = {}; let n = 0; const calls = [];
  const res = (status, obj) => ({ ok: status < 300, status, json: async () => obj, text: async () => (typeof obj === 'string' ? obj : JSON.stringify(obj)) });
  const parseMultipart = body => { const parts = body.split(/--myeigo[a-z0-9]+/).filter(p => p.includes('\r\n\r\n')); const get = p => p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''); return { meta: JSON.parse(get(parts[0])), body: get(parts[1]) }; };
  const fetch = async (url, o = {}) => {
    const u = new URL(url), method = o.method || 'GET'; calls.push(method + ' ' + u.pathname);
    assert.match(o.headers.Authorization, /^Bearer tok/);
    const idm = u.pathname.match(/files\/([^/]+)(\/copy)?$/);
    if (method === 'GET' && !idm) {   // 一覧（appProperties でさがす）
      const v = (u.searchParams.get('q').match(/value='([a-z]+)'/) || [])[1];
      return res(200, { files: Object.values(files).filter(f => !f.trashed && f.appProperties && f.appProperties.myEigo === v) });
    }
    if (method === 'GET' && idm) { const f = files[idm[1]]; if (!f) return res(404, { error: { code: 404 } }); return u.searchParams.get('alt') === 'media' ? res(200, f.body) : res(200, f); }
    if (method === 'POST' && idm && idm[2]) { const src = files[idm[1]], id = 'f' + (++n), meta = JSON.parse(o.body); files[id] = Object.assign({}, src, meta, { id, appProperties: meta.appProperties }); return res(200, { id }); }
    if (method === 'POST' && u.pathname === '/drive/v3/files') { const meta = JSON.parse(o.body), id = 'f' + (++n); files[id] = Object.assign({ id }, meta); return res(200, { id }); }   // フォルダ
    if (method === 'POST') { const p = parseMultipart(o.body), id = 'f' + (++n); files[id] = Object.assign({ id }, p.meta, { body: p.body }); return res(200, { id, appProperties: p.meta.appProperties }); }
    if (method === 'PATCH') { const p = parseMultipart(o.body), f = files[idm[1]]; f.appProperties = Object.assign({}, f.appProperties, p.meta.appProperties); f.body = p.body; return res(200, { id: f.id, appProperties: f.appProperties }); }
    return res(400, {});
  };
  return { files, fetch, calls, byKind: k => Object.values(files).filter(f => f.appProperties && f.appProperties.myEigo === k) };
}

test('はじめての保存：フォルダとバックアップのファイルを作り、日時と端末を記録する', async () => {
  const D = fakeDrive(), S = baseS(), st = {};
  const r = await B.bkRun({ S, st, device: 'me', dname: 'iPhone', api: B.bkApi(D.fetch, 'tok'), now: 1000 });
  assert.equal(r.status, 'ok');
  assert.equal(D.byKind('folder').length, 1);
  const f = D.byKind('backup')[0];
  assert.equal(f.name, B.BK.FILE); assert.deepEqual(f.parents, [st.folderId]);
  assert.equal(f.appProperties.savedAt, '1000'); assert.equal(f.appProperties.device, 'me'); assert.equal(f.appProperties.cards, '1');
  assert.equal(JSON.parse(f.body).data.cards[0].word, 'apple');
  assert.equal(st.fileId, f.id); assert.equal(st.lastSeen, 1000);
});
test('2回目は同じファイルを上書き（ファイルはふえない）', async () => {
  const D = fakeDrive(), S = baseS(), st = {}, api = B.bkApi(D.fetch, 'tok');
  await B.bkRun({ S, st, device: 'me', dname: 'iPhone', api, now: 1000 });
  S.cards.push({ id: 'c2', word: 'banana' });
  const r = await B.bkRun({ S, st, device: 'me', dname: 'iPhone', api, now: 2000 });
  assert.equal(r.status, 'ok'); assert.equal(D.byKind('backup').length, 1); assert.equal(D.byKind('folder').length, 1);
  assert.equal(JSON.parse(D.byKind('backup')[0].body).data.cards.length, 2);
});
test('ほかの端末があとで保存していたら、上書きせずに「ぶつかり」を返す', async () => {
  const D = fakeDrive(), api = B.bkApi(D.fetch, 'tok');
  const pc = {}; await B.bkRun({ S: baseS(), st: pc, device: 'pc', dname: 'パソコン', api, now: 1000 });
  const phone = {}; const S = baseS(); S.cards = [];
  const r = await B.bkRun({ S, st: phone, device: 'phone', dname: 'iPhone', api, now: 2000 });
  assert.equal(r.status, 'conflict'); assert.equal(r.remote.dname, 'パソコン'); assert.equal(r.remote.cards, 1);
  assert.equal(JSON.parse(D.byKind('backup')[0].body).data.cards.length, 1);   // 消えていない
});
test('「この端末で上書き」を選んだら、前のバックアップを「置きかえ前」として残してから上書き', async () => {
  const D = fakeDrive(), api = B.bkApi(D.fetch, 'tok');
  await B.bkRun({ S: baseS(), st: {}, device: 'pc', dname: 'パソコン', api, now: 1000 });
  const st = {}, S = baseS(); S.cards.push({ id: 'c9', word: 'cherry' });
  const r = await B.bkRun({ S, st, device: 'phone', dname: 'iPhone', api, now: 2000, mode: 'overwrite' });
  assert.equal(r.status, 'ok');
  assert.equal(D.byKind('copy').length, 1);
  assert.equal(JSON.parse(D.byKind('backup')[0].body).data.cards.length, 2);
});
test('古い英文がたまったら、ドライブに別のファイルで保管し、この端末からは外す', async () => {
  const D = fakeDrive(), S = baseS(), st = {};
  S.oldEssays = Array.from({ length: B.BK.ARCH_MIN }, (_, i) => essay(100 + i));
  const r = await B.bkRun({ S, st, device: 'me', dname: 'iPhone', api: B.bkApi(D.fetch, 'tok'), now: 1000 });
  assert.equal(r.archived, B.BK.ARCH_MIN);
  assert.deepEqual(S.oldEssays, []);
  assert.equal(S.archivedCount, B.BK.ARCH_MIN);
  const a = D.byKind('archive'); assert.equal(a.length, 1);
  assert.equal(JSON.parse(a[0].body).essays.length, B.BK.ARCH_MIN);
});
test('古い英文が少ないうちは、この端末に置いておく（今すぐ保存なら保管する）', async () => {
  const D = fakeDrive(), S = baseS(), api = B.bkApi(D.fetch, 'tok');
  S.oldEssays = [essay(1)];
  await B.bkRun({ S, st: {}, device: 'me', dname: 'iPhone', api, now: 1000 });
  assert.equal(S.oldEssays.length, 1); assert.equal(D.byKind('archive').length, 0);
  await B.bkRun({ S, st: {}, device: 'me', dname: 'iPhone', api, now: 2000, force: true });
  assert.equal(S.oldEssays.length, 0); assert.equal(D.byKind('archive').length, 1);
});
test('ドライブから戻す：中身を返し、いまのデータを「置きかえ前」として先に残す', async () => {
  const D = fakeDrive(), api = B.bkApi(D.fetch, 'tok');
  const pc = baseS(); pc.cards.push({ id: 'c3', word: 'grape' });
  await B.bkRun({ S: pc, st: {}, device: 'pc', dname: 'パソコン', api, now: 1000 });
  const st = {}, local = baseS();
  const r = await B.bkRestore({ S: local, st, device: 'phone', dname: 'iPhone', api, now: 2000 });
  assert.equal(r.data.cards.length, 2); assert.equal(r.savedAt, 1000);
  assert.equal(st.lastSeen, 1000);
  assert.equal(D.byKind('copy').length, 1);
  assert.equal(JSON.parse(D.byKind('copy')[0].body).data.cards.length, 1);
});
test('ドライブにバックアップがないときは、戻さずに知らせる', async () => {
  const D = fakeDrive();
  await assert.rejects(B.bkRestore({ S: baseS(), st: {}, device: 'x', dname: 'x', api: B.bkApi(D.fetch, 'tok'), now: 1 }), /ありません/);
});
test('許可（スコープ）が足りないときは、それとわかる印をつけて失敗する', async () => {
  const fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: { code: 403, status: 'PERMISSION_DENIED', details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }) });
  await assert.rejects(B.bkRun({ S: baseS(), st: {}, device: 'x', dname: 'x', api: B.bkApi(fetch, 'tok'), now: 1 }), e => e.scope === true && e.status === 403);
});
test('ログインの期限切れ（401）は status 401 で失敗する', async () => {
  const fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: { code: 401 } }) });
  await assert.rejects(B.bkRun({ S: baseS(), st: {}, device: 'x', dname: 'x', api: B.bkApi(fetch, 'tok'), now: 1 }), e => e.status === 401);
});
