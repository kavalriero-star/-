// 기억·설정 고치기와 작품 검색. 기준: docs/UX_REVIEW.md 5절(기억 고치기·검색).
import fs from 'node:fs/promises';
import { HttpError, nextIdIn, ENTITY, atomicWrite } from './store.mjs';
import { nameDictionary, findNames } from './memory.mjs';
import { listEpisodes, readEpisode, rewriteJsonl } from './write.mjs';

// 목록 파일에 사는 종류(떡밥·관계·사건)와 세계 파일 안의 장소
const LIST_KINDS = { thread: 'bible/threads.json', relation: 'bible/relations.json', event: 'bible/timeline.json' };
const FILE_KINDS = ['character', 'faction', 'system', 'monster'];
const LOCKED = ['id', 'rev', 'schemaVersion', 'slot', 'ai_filled', 'kind', 'role'];
const ID_RE = /^[a-z]{2,3}_\d{4}$/;

function applySet(obj, set) {
  for (const [k, raw] of Object.entries(set && typeof set === 'object' ? set : {})) {
    if (LOCKED.includes(k)) continue;
    let v = raw;
    // 회차 번호 칸(…_ep)은 숫자나 빈 값으로 맞춘다
    if (k.endsWith('_ep')) v = v === '' || v === null ? null : Number(v);
    if (k.endsWith('_ep') && v !== null && !(Number.isInteger(v) && v > 0)) throw new HttpError(422, 'BAD_EP', '회차 번호는 1 이상의 숫자로 적어 주세요');
    if (!(v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || Array.isArray(v) || typeof v === 'object')) continue;
    if (JSON.stringify(v ?? '').length > 20000) throw new HttpError(413, 'TOO_LARGE', `${k} 값이 너무 길어요`);
    obj[k] = v;
    obj.ai_filled = (obj.ai_filled || []).filter((p) => p !== k && !p.startsWith(`${k}.`));
  }
  return obj;
}

export const LIST_EDITABLE = [...Object.keys(LIST_KINDS), 'place'];

export async function patchListItem(store, w, kind, id, { set, clearAiFilled } = {}) {
  if (!ID_RE.test(id)) throw new HttpError(400, 'BAD_ID', 'id 형식이 아니에요');
  return store.withLock(w, async () => {
    if (kind === 'place') {
      const file = store.wp(w, 'bible/world.json');
      const world = await store.readJson(file, {});
      const it = (world.places || []).find((x) => x.id === id);
      if (!it) throw new HttpError(404, 'NOT_FOUND', '장소를 찾을 수 없어요');
      applySet(it, set);
      await store.writeJson(file, world);
      return it;
    }
    const file = store.wp(w, LIST_KINDS[kind]);
    const list = await store.readJson(file, { items: [] });
    const it = list.items.find((x) => x.id === id);
    if (!it) throw new HttpError(404, 'NOT_FOUND', '찾을 수 없어요');
    applySet(it, set);
    if (clearAiFilled) it.ai_filled = [];
    await store.writeJson(file, list);
    return it;
  });
}

export async function createListItem(store, w, kind, body = {}) {
  const name = String(body.title || body.name || '').trim().slice(0, 60);
  if (!name) throw new HttpError(422, 'NAME', kind === 'thread' ? '떡밥 내용을 적어 주세요' : '이름을 적어 주세요');
  return store.withLock(w, async () => {
    const work = await store.readJson(store.wp(w, 'work.json'));
    let item;
    if (kind === 'place') {
      const file = store.wp(w, 'bible/world.json');
      const world = await store.readJson(file, {});
      item = { id: nextIdIn(work, 'pl'), name, aliases: [], note: String(body.note || '').slice(0, 500) };
      world.places = [...(world.places || []), item];
      await store.writeJson(file, world);
    } else if (kind === 'thread') {
      const file = store.wp(w, LIST_KINDS.thread);
      const list = await store.readJson(file, { items: [] });
      const n = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
      item = { id: nextIdIn(work, 'th'), title: name, planted_ep: n(body.planted_ep), due_ep: n(body.due_ep), resolved_ep: null, links: [], note: String(body.note || '').slice(0, 500), ai_filled: [] };
      list.items.push(item);
      await store.writeJson(file, list);
    } else throw new HttpError(400, 'BAD_KIND', '여기서는 떡밥·장소만 만들 수 있어요');
    await store.writeJson(store.wp(w, 'work.json'), work);
    return item;
  });
}

// 지운 카드는 trash 폴더로 옮겨 두고, 고정 기억에서도 뺀다
export async function deleteBibleItem(store, w, kind, id) {
  if (!ID_RE.test(id)) throw new HttpError(400, 'BAD_ID', 'id 형식이 아니에요');
  return store.withLock(w, async () => {
    let removed = null;
    if (FILE_KINDS.includes(kind)) {
      const file = store.wp(w, ENTITY[kind].dir, `${id}.json`);
      removed = await store.readJson(file);
      if (removed.slot === 'hero') throw new HttpError(409, 'HERO', '주인공 카드는 지울 수 없어요. 내용을 고쳐 주세요');
    } else if (kind === 'place') {
      const file = store.wp(w, 'bible/world.json');
      const world = await store.readJson(file, {});
      removed = (world.places || []).find((x) => x.id === id);
      if (!removed) throw new HttpError(404, 'NOT_FOUND', '장소를 찾을 수 없어요');
      world.places = world.places.filter((x) => x.id !== id);
      await store.writeJson(file, world);
    } else if (LIST_KINDS[kind]) {
      const file = store.wp(w, LIST_KINDS[kind]);
      const list = await store.readJson(file, { items: [] });
      removed = list.items.find((x) => x.id === id);
      if (!removed) throw new HttpError(404, 'NOT_FOUND', '찾을 수 없어요');
      list.items = list.items.filter((x) => x.id !== id);
      await store.writeJson(file, list);
    } else throw new HttpError(400, 'BAD_KIND', '지울 수 없는 종류예요');
    await atomicWrite(store.wp(w, 'trash', `${kind}-${id}-${Date.now()}.json`), `${JSON.stringify(removed, null, 2)}\n`);
    if (FILE_KINDS.includes(kind)) await fs.rm(store.wp(w, ENTITY[kind].dir, `${id}.json`), { force: true });
    const pinFile = store.wp(w, 'memory/pins.json');
    const pins = await store.readJson(pinFile, { cards: [], notes: [] });
    if ((pins.cards || []).includes(id)) await store.writeJson(pinFile, { ...pins, cards: pins.cards.filter((x) => x !== id) });
    return { ok: true };
  });
}

// ---------- 상태 기록 고치기 ----------
// 기록 한 줄은 파일 안 순서(i)와 기록 시각(ts)으로 가리킨다. 그사이 파일이 바뀌었으면 멈춘다
const STATE_FIELDS = ['부상', '위치', '등급', '소속', '소지품', '생존', '관계', '비밀'];

async function stateLines(store, w) {
  return store.readJsonl(store.wp(w, 'memory/state_log.jsonl'));
}

export async function listStates(store, w, limit = 200) {
  const all = await stateLines(store, w);
  return all.map((x, i) => ({ ...x, i })).slice(-limit);
}

export async function editState(store, w, { i, ts, value, field, remove }) {
  return store.withLock(w, async () => {
    const file = store.wp(w, 'memory/state_log.jsonl');
    const all = await stateLines(store, w);
    const cur = all[i];
    if (!Number.isInteger(i) || !cur || cur.ts !== ts) throw new HttpError(409, 'CONFLICT', '기록이 그사이 바뀌었어요. 새로고침한 뒤 다시 해 주세요');
    if (remove) all.splice(i, 1);
    else {
      if (field !== undefined) { if (!STATE_FIELDS.includes(field)) throw new HttpError(422, 'FIELD', '항목이 맞지 않아요'); cur.field = field; }
      if (value !== undefined) { const v = String(value).trim().slice(0, 200); if (!v) throw new HttpError(422, 'EMPTY', '값을 적어 주세요'); cur.value = v; }
      cur.source = 'author';
    }
    await atomicWrite(file, all.length ? `${all.map((x) => JSON.stringify(x)).join('\n')}\n` : '');
    return { ok: true };
  });
}

export async function addState(store, w, { ep, name, field, value }) {
  const n = String(name || '').trim().slice(0, 30);
  const v = String(value || '').trim().slice(0, 200);
  if (!n || !v) throw new HttpError(422, 'EMPTY', '이름과 값을 적어 주세요');
  if (!STATE_FIELDS.includes(field)) throw new HttpError(422, 'FIELD', '항목이 맞지 않아요');
  const no = Number(ep);
  if (!(Number.isInteger(no) && no > 0)) throw new HttpError(422, 'BAD_EP', '회차 번호를 적어 주세요');
  return store.withLock(w, async () => {
    const bible = await store.bible(w);
    const hit = findNames(n, nameDictionary({ ...bible, monster: bible.monster || [] }));
    const line = { ep: no, scene: null, entity: hit.size ? [...hit.keys()][0] : null, name: n, field, value: v, source: 'author', ts: new Date().toISOString() };
    await store.appendJsonl(store.wp(w, 'memory/state_log.jsonl'), line);
    return line;
  });
}

// ---------- 작품 검색 ----------
function snippet(text, q, pad = 30) {
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return null;
  const a = Math.max(0, at - pad);
  const b = Math.min(text.length, at + q.length + pad);
  return `${a > 0 ? '…' : ''}${text.slice(a, b).replace(/\s+/g, ' ')}${b < text.length ? '…' : ''}`;
}

const BIB_LABEL = { character: '인물', faction: '세력', system: '체계', monster: '몬스터', thread: '떡밥', relation: '관계', event: '사건', place: '장소', world: '세계' };

export async function search(store, w, qRaw) {
  const q = String(qRaw || '').trim().slice(0, 50);
  if (!q) return { q, results: [] };
  const results = [];
  const MAX = 60;
  for (const it of await listEpisodes(store, w)) {
    const ep = await readEpisode(store, w, it.id);
    for (const [n, s] of ep.scenes.entries()) {
      const hit = snippet(s.text, q) || snippet(s.meta?.goal || '', q);
      if (hit) results.push({ type: 'scene', ep: it.id, epNo: it.no, epTitle: ep.title, sceneId: s.id, label: `${ep.title} · ${n + 1}. 장면${s.meta?.goal ? ` · ${s.meta.goal}` : ''}`, text: hit, count: s.text.toLowerCase().split(q.toLowerCase()).length - 1 });
      if (results.length >= MAX) break;
    }
  }
  const bible = await store.bible(w);
  const lists = { character: bible.character, faction: bible.faction, system: bible.system, monster: bible.monster, thread: bible.thread, relation: bible.relation, event: bible.event, place: bible.world?.places || [], world: [{ ...bible.world, id: 'wd_0001', name: '세계' }] };
  for (const [kind, items] of Object.entries(lists)) {
    for (const x of items || []) {
      const name = x.name || x.title || x.a_to_b || x.id;
      const strings = [];
      const walk = (v, k) => { if (typeof v === 'string') strings.push([k, v]); else if (Array.isArray(v)) v.forEach((y) => walk(y, k)); else if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v)) if (!['id', 'rev', 'schemaVersion', 'ai_filled', 'portrait'].includes(kk)) walk(vv, kk); };
      walk(x, '');
      const hit = strings.map(([, v]) => snippet(v, q)).find(Boolean);
      if (hit) results.push({ type: 'bible', kind, kindLabel: BIB_LABEL[kind], id: x.id, label: `${BIB_LABEL[kind]} · ${name}`, text: hit });
    }
  }
  const sums = await store.readJson(store.wp(w, 'memory/summaries.json'), { scenes: {}, episodes: {}, arcs: [] });
  for (const [no, s] of Object.entries(sums.episodes || {})) { const hit = snippet(s.text || '', q); if (hit) results.push({ type: 'summary', epNo: Number(no), label: `${no}화 요약`, text: hit }); }
  return { q, results: results.slice(0, MAX), more: results.length > MAX };
}

