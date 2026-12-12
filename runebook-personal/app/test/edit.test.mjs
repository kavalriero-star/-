import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Store } from '../lib/store.mjs';
import * as wz from '../lib/wizard.mjs';
import * as wr from '../lib/write.mjs';
import * as ed from '../lib/edit.mjs';
import { tmp, fx } from './helpers.mjs';

async function work() {
  const st = new Store(await tmp('ed'));
  await st.init();
  const bank = await wz.loadBank(fx('bank'));
  const w = (await st.createWork({ title: '균열', genres: ['hunter'], logline: 'E급 헌터' })).id;
  await wz.confirm(st, w, bank, { qid: 'hero.name_role', value: { name: '한도윤', aliases: ['도윤'] } });
  await wr.createEpisode(st, w, { title: '1화' });
  const sc = await wr.addScene(st, w, 'ep001', { goal: '석비' });
  return { st, w, sc };
}
const MEM = { 장면요약: '도윤이 석비를 발견', 등장: ['한도윤'], 상태변화: [{ 이름: '한도윤', 항목: '부상', 값: '화상' }], 새설정후보: [{ 종류: '인물', 이름: '검은 사제', 설명: '' }], 떡밥: { 심음: ['두 번째 글자'], 회수: [] }, 훅유형: '반전' };
const text = async (st, w, id) => (await wr.readEpisode(st, w, 'ep001')).scenes.find((s) => s.id === id).text;

test('되돌리기: 받아들인 초안을 원고와 기억(요약·상태·떡밥·후보·등장)에서 함께 뺀다', async () => {
  const { st, w, sc } = await work();
  await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'draft', prose: '첫 문단.', memory: null });
  const r = await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'continue', prose: '도윤은 석비 앞에 섰다.', memory: MEM });
  assert.ok(r.undo);
  // 받아들인 뒤 사용자가 덧붙여 쓴 글은 살아남는다
  const e = await wr.readEpisode(st, w, 'ep001');
  await wr.saveEpisode(st, w, 'ep001', { scenes: e.scenes.map((s) => ({ id: s.id, text: s.id === sc.id ? `${s.text}\n\n내가 쓴 줄.` : s.text })), rev: e.rev });
  const u = await wr.undoAccept(st, w, { id: r.undo });
  assert.equal(u.scene.text, '첫 문단.\n\n내가 쓴 줄.');
  const src = await wr.loadMemorySources(st, w);
  assert.equal(src.summaries.scenes[sc.id], undefined);
  assert.equal(src.stateLog.length, 0);
  assert.equal(src.bible.thread.length, 0);
  const cands = await st.readJson(st.wp(w, 'memory/candidates.json'));
  assert.equal(cands.items.length, 0);
  const meta = (await wr.readEpisode(st, w, 'ep001')).scenes.find((s) => s.id === sc.id).meta;
  assert.deepEqual(meta.characters, []);
  assert.equal(meta.ai.accepted.length, 1);
  await assert.rejects(wr.undoAccept(st, w, { id: r.undo }), (x) => x.code === 'ALREADY_UNDONE');
  const list = await wr.listAccepts(st, w);
  assert.equal(list[0].undone !== null, true);
});

test('되돌리기: 다듬기는 원래 글로 돌아가고, 받아들인 글을 고쳤으면 멈춘다', async () => {
  const { st, w, sc } = await work();
  await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'draft', prose: '가나다라마바사', memory: null });
  const p = await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'polish', prose: 'XY', selection: { start: 2, end: 4, text: '다라' }, memory: null });
  assert.equal(await text(st, w, sc.id), '가나XY마바사');
  await wr.undoAccept(st, w, { id: p.undo });
  assert.equal(await text(st, w, sc.id), '가나다라마바사');
  const q = await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'continue', prose: '새 문장이다.', memory: null });
  const e = await wr.readEpisode(st, w, 'ep001');
  await wr.saveEpisode(st, w, 'ep001', { scenes: [{ id: sc.id, text: '가나다라마바사\n\n새 문장을 고쳤다.' }], rev: e.rev });
  await assert.rejects(wr.undoAccept(st, w, { id: q.undo }), (x) => x.code === 'TEXT_CHANGED');
});

test('되돌리기 글 계산: 앞의 빈 줄까지 함께 뺀다', () => {
  assert.equal(wr.revertText('A\n\nB', { before: 'A', after: 'A\n\nB', added: 'B', mode: 'continue' }), 'A');
  assert.equal(wr.revertText('B\n\n뒤', { before: '', after: 'B', added: 'B', mode: 'draft' }), '뒤');
  assert.equal(wr.revertText('AB B', { before: 'x', after: 'y', added: 'B', mode: 'continue' }), null);
});

test('버전: 받아들이기 전 원고가 남고, 불러오면 지금 원고도 버전으로 남는다', async () => {
  const { st, w, sc } = await work();
  await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'draft', prose: '하나.', memory: null });
  await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'continue', prose: '둘.', memory: null });
  const vs = await wr.listVersions(st, w, 'ep001');
  assert.equal(vs.length, 1, '빈 원고는 남기지 않는다');
  assert.equal(vs[0].reason, 'accept');
  const v = await wr.readVersion(st, w, 'ep001', vs[0].id);
  assert.equal(v.scenes[0].text, '하나.');
  await wr.restoreVersion(st, w, 'ep001', vs[0].id);
  assert.equal(await text(st, w, sc.id), '하나.');
  const after = await wr.listVersions(st, w, 'ep001');
  assert.equal(after[0].reason, 'restore');
  await assert.rejects(wr.readVersion(st, w, 'ep001', '../x'), (x) => x.code === 'BAD_ID');
  // 일반 저장은 10분에 한 번만 남긴다
  const e = await wr.readEpisode(st, w, 'ep001');
  await wr.saveEpisode(st, w, 'ep001', { scenes: [{ id: sc.id, text: '셋.' }], rev: e.rev });
  assert.equal((await wr.listVersions(st, w, 'ep001')).length, 2);
});

test('장면 지우기·순서 바꾸기, 마지막 회차만 지우기', async () => {
  const { st, w, sc } = await work();
  const sc2 = await wr.addScene(st, w, 'ep001', {});
  await wr.reorderScenes(st, w, 'ep001', [sc2.id, sc.id]);
  assert.deepEqual((await wr.readEpisode(st, w, 'ep001')).scenes.map((s) => s.id), [sc2.id, sc.id]);
  await assert.rejects(wr.reorderScenes(st, w, 'ep001', [sc.id]), (x) => x.code === 'BAD_ORDER');
  await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'draft', prose: '글.', memory: { 장면요약: '요약' } });
  await wr.deleteScene(st, w, 'ep001', sc.id);
  assert.deepEqual((await wr.readEpisode(st, w, 'ep001')).scenes.map((s) => s.id), [sc2.id]);
  assert.equal((await wr.loadMemorySources(st, w)).summaries.scenes[sc.id], undefined);
  assert.ok((await wr.listVersions(st, w, 'ep001')).some((v) => v.reason === 'delete'));
  await wr.createEpisode(st, w, { title: '2화' });
  await assert.rejects(wr.deleteEpisode(st, w, 'ep001'), (x) => x.code === 'NOT_LAST');
  await wr.deleteEpisode(st, w, 'ep002');
  assert.deepEqual((await wr.listEpisodes(st, w)).map((x) => x.id), ['ep001']);
});

test('설정집: 떡밥 만들기·회수 처리·지우기, 장소 고치기, 카드 지우면 고정 기억에서도 빠짐', async () => {
  const { st, w } = await work();
  const t = await ed.createListItem(st, w, 'thread', { title: '석비의 글자', planted_ep: '1' });
  assert.equal(t.planted_ep, 1);
  await ed.patchListItem(st, w, 'thread', t.id, { set: { resolved_ep: '3' } });
  assert.equal((await st.bible(w)).thread[0].resolved_ep, 3);
  await ed.patchListItem(st, w, 'thread', t.id, { set: { resolved_ep: '' } });
  assert.equal((await st.bible(w)).thread[0].resolved_ep, null);
  await assert.rejects(ed.patchListItem(st, w, 'thread', t.id, { set: { due_ep: 'x' } }), (x) => x.code === 'BAD_EP');
  const pl = await ed.createListItem(st, w, 'place', { name: '심층 3층' });
  await ed.patchListItem(st, w, 'place', pl.id, { set: { note: '어둡다' } });
  assert.equal((await st.bible(w)).world.places[0].note, '어둡다');
  await ed.deleteBibleItem(st, w, 'thread', t.id);
  assert.equal((await st.bible(w)).thread.length, 0);
  await st.writeJson(st.wp(w, 'memory/pins.json'), { cards: ['ch_0001'], notes: [] });
  await assert.rejects(ed.deleteBibleItem(st, w, 'character', 'ch_0001'), (x) => x.code === 'HERO');
  const trash = await fs.readdir(st.wp(w, 'trash'));
  assert.equal(trash.length, 1);
});

test('상태 기록: 고치기·지우기·직접 추가, 그사이 바뀌었으면 멈춤', async () => {
  const { st, w, sc } = await work();
  await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'draft', prose: '글.', memory: { 상태변화: [{ 이름: '한도윤', 항목: '부상', 값: '화상' }] } });
  let log = await ed.listStates(st, w);
  await ed.editState(st, w, { i: log[0].i, ts: log[0].ts, value: '회복' });
  log = await ed.listStates(st, w);
  assert.equal(log[0].value, '회복');
  assert.equal(log[0].source, 'author');
  await assert.rejects(ed.editState(st, w, { i: 0, ts: 'old', value: 'x' }), (x) => x.code === 'CONFLICT');
  const added = await ed.addState(st, w, { ep: 2, name: '도윤', field: '등급', value: 'D급' });
  assert.equal(added.entity, 'ch_0001');
  log = await ed.listStates(st, w);
  await ed.editState(st, w, { i: log[0].i, ts: log[0].ts, remove: true });
  assert.equal((await ed.listStates(st, w)).length, 1);
});

test('검색: 원고·설정집·요약에서 찾는다', async () => {
  const { st, w, sc } = await work();
  await wr.acceptDraft(st, w, { ep: 'ep001', sceneId: sc.id, mode: 'draft', prose: '도윤은 석비 앞에 섰다. 석비가 울었다.', memory: null });
  await ed.createListItem(st, w, 'thread', { title: '석비의 글자' });
  const r = await ed.search(st, w, '석비');
  assert.ok(r.results.some((x) => x.type === 'scene' && x.count === 2));
  assert.ok(r.results.some((x) => x.type === 'bible' && x.kind === 'thread'));
  assert.deepEqual((await ed.search(st, w, '  ')).results, []);
});
