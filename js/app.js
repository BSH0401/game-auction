import { GAMES, DEFAULT_SETTINGS, ROOM_KEEP_DAYS } from './games.js';
import { playShuffle } from './shuffle.js';
import { icon, hydrateIcons, gameArt } from './icons.js';
import {
  now, roomExists, createRoomData, watchRoom, mutateRoom, joinPresence, watchPresence, updatePresence, cleanupRooms,
} from './firebase.js';

/* ───────────── 공용 도우미 ───────────── */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);
const fmt = (n) => `${Number(n || 0).toLocaleString()}P`;

const me = {
  id: localStorage.getItem('auction.clientId') || (() => {
    const id = uid() + uid();
    localStorage.setItem('auction.clientId', id);
    return id;
  })(),
  get name() { return localStorage.getItem('auction.name') || ''; },
  set name(v) { localStorage.setItem('auction.name', v); },
};

let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${isError ? ' error' : ''}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
}

// 확인 창. 확인을 누르면 true(비밀번호 창이면 입력값), 취소하면 false
function ask({ title, text = '', ok = '확인', danger = false, password = false }) {
  const d = $('#dlg-ask');
  $('#ask-title').textContent = title;
  $('#ask-text').textContent = text;
  $('#ask-text').hidden = !text;
  $('#ask-field').hidden = !password;
  $('#ask-input').value = '';
  $('#ask-ok').textContent = ok;
  $('#ask-ok').className = `btn ${danger ? 'danger-fill' : 'primary'}`;
  $('#ask-cancel').onclick = () => d.close('');
  d.returnValue = '';
  d.showModal();
  if (password) $('#ask-input').focus();
  return new Promise((done) => {
    d.onclose = () => done(d.returnValue === 'ok' && (password ? $('#ask-input').value : true));
  });
}

// 효과음 (첫 클릭 이후에만 재생 가능)
let audio;
document.addEventListener('pointerdown', () => { audio ??= new AudioContext(); }, { once: true });
let muted = localStorage.getItem('auction.muted') === '1'; // 이 브라우저에만 저장
function renderSound() {
  const b = $('#btn-sound');
  b.innerHTML = `${icon(muted ? 'mute' : 'sound')}<span>${muted ? '소리 꺼짐' : '소리 켜짐'}</span>`;
  b.setAttribute('aria-label', muted ? '효과음 켜기' : '효과음 끄기');
  b.classList.toggle('off', muted);
  b.title = muted ? '누르면 효과음을 켭니다' : '누르면 효과음을 끕니다';
}
function toggleSound() {
  muted = !muted;
  localStorage.setItem('auction.muted', muted ? '1' : '0');
  renderSound();
  if (!muted) beep(880); // 켰을 때 소리로 확인
}
function beep(freq, dur = 0.15, type = 'sine') {
  if (!audio || muted) return;
  const o = audio.createOscillator(); const g = audio.createGain();
  o.type = type; o.frequency.value = freq; o.connect(g); g.connect(audio.destination);
  g.gain.setValueAtTime(0.08, audio.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + dur);
  o.start(); o.stop(audio.currentTime + dur);
}

/* ───────────── 방 데이터 해석 ───────────── */
const values = (o) => Object.values(o || {});
const captainsOf = (r) => values(r.captains).sort((a, b) => a.order - b.order);
const playersOf = (r) => values(r.players).sort((a, b) => a.order - b.order);
const rosterOf = (r, cid) => playersOf(r).filter((p) => p.status === 'sold' && p.captainId === cid);
const isDirector = (r) => r.settings.mode === 'director';
// 경매로 채울 자리 수: 팀장 경매는 팀장 본인이 한 자리를 차지, 감독 경매는 전원 경매
const slotsOf = (r) => (isDirector(r) ? r.settings.teamSize : r.settings.teamSize - 1);
const R = (r) => (isDirector(r) ? '감독' : '팀장'); // 화면에 쓸 호칭
const myCaptainOf = (r) => captainsOf(r).find((c) => c.clientId === me.id);
const myPlayerOf = (r) => playersOf(r).find((p) => p.clientId === me.id);
const editable = (p) => p.status === 'waiting' || p.status === 'unsold';
const GRADES = [1, 2, 3, 4, 5];
const toGrade = (v) => (GRADES.includes(Number(v)) ? Number(v) : null);
const uniqueGradeOn = (r) => r.settings.uniqueGrade !== false;
// 이 팀이 이미 같은 경매 티어 선수를 가지고 있으면 그 티어 번호를 돌려줌
// 팀이 이미 가진 경매 티어들 (팀장 경매면 팀장 본인 티어 포함)
const teamGrades = (r, cid) => [
  ...(isDirector(r) ? [] : [r.captains?.[cid]?.grade]),
  ...rosterOf(r, cid).map((x) => x.grade),
].filter(Boolean);
// 이 팀이 이미 같은 경매 티어를 가지고 있으면 그 티어 번호를 돌려줌
const gradeBlocked = (r, cid, p) => (uniqueGradeOn(r) && p?.grade && teamGrades(r, cid).includes(p.grade) ? p.grade : 0);
// 이 선수에 입찰할 수 있는 최대 금액 (남은 빈자리마다 최소 입찰 단위를 남겨 둠)
const maxBidOf = (r, c) => {
  if (r.settings.reserveMin === false) return c.points;
  const emptyAfter = Math.max(0, slotsOf(r) - rosterOf(r, c.id).length - 1);
  return c.points - emptyAfter * r.settings.minIncrement;
};

// 선수가 직접 쓴 프로필을 게임 설정에 맞게 정리
function cleanProfile(r, prof) {
  const g = GAMES[r.game];
  const name = String(prof.name || '').trim().slice(0, 20);
  need(name, '이름을 입력하세요.');
  return {
    name,
    nick: String(prof.nick || '').trim().slice(0, 32),
    tier: g?.tiers.includes(prof.tier) ? prof.tier : '',
    positions: (prof.positions || []).filter((x) => g?.positions.includes(x)),
    memo: String(prof.memo || '').trim().slice(0, 40),
  };
}
const isHost = (r) => r?.hostId === me.id;
const minBidOf = (r) => (r.auction?.bidderId ? r.auction.bid + r.settings.minIncrement : r.settings.minIncrement);

// 경매 순서 (선수 id 배열)
const shuffled = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const queueOf = (r) => (r.queue || []).filter((id) => r.players?.[id]);
function moveToEnd(r, ids) { r.queue = [...queueOf(r).filter((id) => !ids.includes(id)), ...ids]; }
function drawOrder(r, ids) {
  const order = shuffled(ids);
  r.queue = [...queueOf(r).filter((id) => !ids.includes(id)), ...order];
  r.shuffle = { id: uid(), at: now(), order };
  addLog(r, `🎲 경매 순서 추첨: ${order.map((id, i) => `${i + 1}.${r.players[id].name}`).join(' ')}`);
}

function need(cond, msg) { if (!cond) throw msg; }
function hostOnly(r) { need(r.hostId === me.id, '진행자만 할 수 있습니다.'); }
function addLog(r, msg) {
  r.logs = [...(r.logs || []), { t: now(), msg }].slice(-100);
}

/* ───────────── 방 변경 동작 (모두 트랜잭션) ───────────── */
let code = null;
let room = null;

function mutate(fn, { silent = false } = {}) {
  // 성공하면 true, 실패하면(에러 메시지 표시 후) false
  return mutateRoom(code, fn).then(() => true).catch((e) => {
    if (!silent) toast(typeof e === 'string' ? e : (e?.message || '오류가 발생했습니다.'), true);
    return false;
  });
}

function startPlayer(r, p) {
  need(p && (p.status === 'waiting' || p.status === 'unsold'), '경매할 수 없는 선수입니다.');
  need(!r.auction, '이미 진행 중인 경매가 있습니다.');
  p.status = 'current';
  r.auction = { playerId: p.id, bid: 0, bidderId: null, endsAt: now() + r.settings.bidTime * 1000, paused: false };
  addLog(r, `▶ ${p.name} 경매 시작`);
}

function settle(r, force) {
  const a = r.auction;
  need(a, '진행 중인 경매가 없습니다.');
  if (!force) need(!a.paused && now() >= a.endsAt, '아직 시간이 남았습니다.');
  const p = r.players[a.playerId];
  const c = a.bidderId && r.captains?.[a.bidderId];
  if (p && c) {
    p.status = 'sold'; p.price = a.bid; p.captainId = c.id;
    c.points -= a.bid;
    addLog(r, `🔨 ${p.name} → ${c.name} 팀 (${fmt(a.bid)})`);
  } else if (p) {
    p.status = 'unsold';
    addLog(r, `⏭ ${p.name} 유찰`);
  }
  r.auction = null;
  finishIfFull(r);
}

function finishIfFull(r) {
  const allFull = captainsOf(r).every((cap) => rosterOf(r, cap.id).length >= slotsOf(r));
  if (allFull) { r.phase = 'done'; addLog(r, '🏁 모든 팀이 꽉 찼습니다. 경매 종료!'); }
}

// 진행자 비밀번호는 방 코드와 섞어 해시로만 저장
async function hashPw(roomCode, pw) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`naejeon:${roomCode}:${pw}`));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const actions = {
  claimCaptain: (id) => mutate((r) => {
    const c = r.captains?.[id];
    need(c, `없는 ${R(r)}입니다.`);
    need(!c.clientId || c.clientId === me.id, `이미 다른 사람이 맡은 ${R(r)}입니다.`);
    need(!myPlayerOf(r), `선수로 등록한 사람은 ${R(r)}이 될 수 없습니다. 먼저 선수 등록을 취소하세요.`);
    captainsOf(r).forEach((o) => { if (o.clientId === me.id) { o.clientId = null; o.clientName = null; } });
    c.clientId = me.id; c.clientName = me.name;
    addLog(r, `🙋 ${me.name} 님이 ${c.name} ${R(r)}(으)로 참가`);
  }),
  releaseCaptain: (id) => mutate((r) => {
    const c = r.captains?.[id];
    need(c && (c.clientId === me.id || isHost(r)), '해제할 수 없습니다.');
    c.clientId = null; c.clientName = null;
  }),
  addCaptain: (name, points, grade) => mutate((r) => {
    hostOnly(r);
    const id = uid();
    const pts = Number.isFinite(points) ? points : r.settings.startPoints;
    r.captains = r.captains || {};
    r.captains[id] = { id, name, points: pts, basePoints: pts, order: now(), grade: toGrade(grade) };
    addLog(r, `${isDirector(r) ? '🎩' : '👑'} ${R(r)} 추가: ${name}`);
  }),
  removeCaptain: (id) => mutate((r) => {
    hostOnly(r);
    need(rosterOf(r, id).length === 0, `선수가 있는 ${R(r)}은 삭제할 수 없습니다.`);
    need(r.auction?.bidderId !== id, '현재 최고 입찰자는 삭제할 수 없습니다.');
    delete r.captains[id];
  }),
  editPoints: (id, pts) => mutate((r) => {
    hostOnly(r);
    const c = r.captains?.[id]; need(c, `없는 ${R(r)}입니다.`);
    const spent = rosterOf(r, id).reduce((s, p) => s + p.price, 0);
    need(Number.isInteger(pts) && pts >= 0, '포인트는 0 이상의 정수로 입력하세요.');
    need(pts >= spent, `이미 ${fmt(spent)}를 썼기 때문에 그보다 적게 설정할 수 없습니다.`);
    need(r.auction?.bidderId !== id || pts - spent >= r.auction.bid, '현재 입찰 금액보다 적게 설정할 수 없습니다.');
    c.basePoints = pts; c.points = pts - spent;
    addLog(r, `✏ ${c.name} ${R(r)} 포인트 ${fmt(pts)}로 변경`);
  }),
  addPlayers: (list) => mutate((r) => {
    hostOnly(r);
    r.players = r.players || {};
    list.forEach((p, i) => {
      const id = uid();
      r.players[id] = { id, ...p, status: 'waiting', order: now() + i };
      if (r.queue) r.queue = [...queueOf(r), id]; // 경매 중에 추가하면 순서 맨 뒤로
    });
    addLog(r, `➕ 선수 ${list.length}명 추가`);
  }),
  removePlayer: (id) => mutate((r) => {
    hostOnly(r);
    const p = r.players?.[id];
    need(p && (p.status === 'waiting' || p.status === 'unsold'), '대기/유찰 선수만 삭제할 수 있습니다.');
    delete r.players[id];
    if (r.queue) r.queue = queueOf(r);
  }),
  // 입장 창에서 고른 역할로 참가 (선수 / 팀장 / 감독)
  join: ({ role, slot, claim, prof }) => mutate((r) => {
    need(!myCaptainOf(r) && !myPlayerOf(r), '이미 이 방에서 역할을 맡고 있습니다.');
    if (role === 'player') {
      need(r.phase !== 'done', '경매가 이미 끝났습니다.');
      const data = cleanProfile(r, prof);
      if (claim) {
        const p = r.players?.[claim];
        need(p && !p.clientId && editable(p), '이미 다른 사람이 가져간 프로필입니다. 다시 골라 주세요.');
        Object.assign(p, data, { clientId: me.id });
        addLog(r, `🙋 ${data.name} 님이 진행자가 등록해 둔 프로필로 참가`);
      } else {
        const id = uid();
        r.players = r.players || {};
        r.players[id] = { id, ...data, clientId: me.id, self: true, status: 'waiting', order: now() };
        if (r.queue) r.queue = [...queueOf(r), id];
        addLog(r, `🙋 ${data.name} 님이 선수로 등록`);
      }
      return;
    }
    need(role === (isDirector(r) ? 'director' : 'captain'), `이 방은 ${R(r)} 경매입니다. ${R(r)}을 골라 주세요.`);
    if (slot === 'new') {
      need(r.phase === 'setup', `경매가 시작된 뒤에는 새 ${R(r)} 자리를 만들 수 없습니다.`);
      const id = uid();
      const pts = r.settings.startPoints;
      r.captains = r.captains || {};
      r.captains[id] = { id, name: me.name, points: pts, basePoints: pts, order: now(), clientId: me.id, clientName: me.name };
      addLog(r, `${isDirector(r) ? '🎩' : '👑'} ${me.name} 님이 ${R(r)}(으)로 참가 (새 팀)`);
    } else {
      const c = r.captains?.[slot];
      need(c && !c.clientId, `이미 다른 사람이 맡은 자리입니다. 다시 골라 주세요.`);
      c.clientId = me.id; c.clientName = me.name;
      addLog(r, `${isDirector(r) ? '🎩' : '👑'} ${me.name} 님이 ${c.name} ${R(r)}(으)로 참가`);
    }
  }),
  // 진행자는 어떤 선수의 프로필이든 수정 가능 (경매 중인 선수 제외)
  editPlayer: (id, prof, grade) => mutate((r) => {
    hostOnly(r);
    const p = r.players?.[id];
    need(p, '없는 선수입니다.');
    need(p.status !== 'current', '지금 경매 중인 선수는 수정할 수 없습니다.');
    Object.assign(p, cleanProfile(r, prof));
    if (p.status !== 'sold') p.grade = toGrade(grade);
    addLog(r, `✏ 진행자가 ${p.name} 선수 프로필을 수정`);
  }),
  // 진행자: 팀장 본인 경매 티어 지정
  setCaptainGrade: (id, grade) => mutate((r) => {
    hostOnly(r);
    const c = r.captains?.[id];
    need(c, `없는 ${R(r)}입니다.`);
    const g = toGrade(grade);
    need(!g || !uniqueGradeOn(r) || !rosterOf(r, id).some((p) => p.grade === g), `이 팀은 이미 ${g}티어 선수를 낙찰받았습니다.`);
    c.grade = g;
  }),
  // 남은 선수(대기·유찰)를 빈자리에 0P로 자동 배정. 인원이 적은 팀부터, 티어 중복은 피해서.
  autoAssign: () => mutate((r) => {
    hostOnly(r);
    need(r.phase === 'auction' && !r.auction, '선수 경매가 진행 중일 때는 할 수 없습니다.');
    const left = playersOf(r).filter(editable).sort((x, y) => (x.grade || 9) - (y.grade || 9));
    need(left.length, '남은 선수가 없습니다.');
    let n = 0;
    const missed = [];
    left.forEach((p) => {
      const cands = captainsOf(r).filter((c) => rosterOf(r, c.id).length < slotsOf(r) && !gradeBlocked(r, c.id, p));
      if (!cands.length) { missed.push(p.name); return; }
      const fewest = Math.min(...cands.map((c) => rosterOf(r, c.id).length));
      const pick = cands.filter((c) => rosterOf(r, c.id).length === fewest);
      const c = pick[Math.floor(Math.random() * pick.length)];
      p.status = 'sold'; p.price = 0; p.captainId = c.id;
      n += 1;
    });
    need(n, '배정할 수 있는 빈자리가 없습니다. (자리가 꽉 찼거나 티어가 겹침)');
    addLog(r, `🧩 남은 선수 ${n}명을 0P로 자동 배정${missed.length ? ` · 배정 못 함: ${missed.join(', ')}` : ''}`);
    finishIfFull(r);
  }),
  // 진행자 비밀번호
  setHostPassword: async (pw) => {
    const h = await hashPw(code, pw);
    return mutate((r) => { hostOnly(r); r.hostHash = h; addLog(r, '🔑 진행자 비밀번호 변경'); });
  },
  claimHost: async (pw) => {
    const h = await hashPw(code, pw);
    return mutate((r) => {
      need(r.hostHash, '이 방은 진행자 비밀번호가 설정되어 있지 않습니다.');
      need(r.hostHash === h, '비밀번호가 틀렸습니다.');
      r.hostId = me.id;
      addLog(r, `🛠 ${me.name || '누군가'} 님이 진행자 권한을 가져감`);
    });
  },
  // 진행자: 선수 경매 티어(1~5) 지정
  setGrade: (id, grade) => mutate((r) => {
    hostOnly(r);
    const p = r.players?.[id];
    need(p && editable(p), '대기/유찰 중인 선수만 티어를 바꿀 수 있습니다.');
    p.grade = toGrade(grade);
  }),
  updateSelf: (prof) => mutate((r) => {
    const p = myPlayerOf(r);
    need(p, '등록된 내 프로필이 없습니다.');
    need(editable(p), '경매에 나간 뒤에는 수정할 수 없습니다.');
    Object.assign(p, cleanProfile(r, prof));
  }),
  withdrawSelf: () => mutate((r) => {
    const p = myPlayerOf(r);
    need(p, '등록된 내 프로필이 없습니다.');
    need(editable(p), '경매에 나간 뒤에는 취소할 수 없습니다.');
    if (p.self) { // 직접 등록한 프로필은 삭제, 진행자가 등록한 걸 가져온 경우엔 연결만 해제
      delete r.players[p.id];
      if (r.queue) r.queue = queueOf(r);
    } else p.clientId = null;
    addLog(r, `👋 ${p.name} 님이 선수 등록을 취소`);
  }),
  saveSettings: (s) => mutate((r) => {
    hostOnly(r);
    need(r.phase === 'setup' || s.mode === r.settings.mode, '경매 방식은 준비 단계에서만 바꿀 수 있습니다.');
    const old = r.settings.startPoints;
    r.settings = { ...r.settings, ...s };
    if (r.phase === 'setup' && old !== s.startPoints) {
      captainsOf(r).forEach((c) => { if (c.basePoints === old) { c.basePoints = s.startPoints; c.points = s.startPoints; } });
    }
    addLog(r, '⚙ 경매 규칙 변경');
  }),
  start: () => mutate((r) => {
    hostOnly(r);
    need(captainsOf(r).length >= 2, `${R(r)}을 2명 이상 추가하세요.`);
    const waiting = playersOf(r).filter((p) => p.status === 'waiting');
    need(waiting.length > 0, '선수를 추가하세요.');
    r.phase = 'auction';
    addLog(r, '📢 경매 시작!');
    r.queue = [];
    drawOrder(r, waiting.map((p) => p.id)); // 첫 선수는 애니메이션이 끝난 뒤 진행자 화면에서 자동 시작
  }),
  shuffle: () => mutate((r) => {
    hostOnly(r);
    need(r.phase === 'auction' && !r.auction, '선수 경매 중에는 섞을 수 없습니다.');
    const waiting = queueOf(r).filter((id) => r.players[id].status === 'waiting');
    need(waiting.length > 1, '섞을 대기 선수가 2명 이상 있어야 합니다.');
    drawOrder(r, waiting);
  }),
  next: (playerId) => mutate((r) => {
    hostOnly(r);
    need(r.phase === 'auction', '경매 진행 중이 아닙니다.');
    let p;
    if (playerId) p = r.players?.[playerId];
    else {
      // 추첨된 순서대로. (순서에 없는 선수가 있으면 그 뒤에 랜덤)
      const inQueue = queueOf(r).map((id) => r.players[id]).filter((x) => x.status === 'waiting');
      const rest = playersOf(r).filter((x) => x.status === 'waiting' && !inQueue.includes(x));
      need(inQueue.length || rest.length, '대기 중인 선수가 없습니다. 유찰 선수를 재경매하거나 경매를 종료하세요.');
      p = inQueue[0] || rest[Math.floor(Math.random() * rest.length)];
    }
    startPlayer(r, p);
  }),
  bid: (amount) => mutate((r) => {
    const c = myCaptainOf(r);
    const a = r.auction;
    need(c, `${R(r)}만 입찰할 수 있습니다.`);
    need(a && !a.paused, '지금은 입찰할 수 없습니다.');
    need(now() < a.endsAt, '시간이 종료되었습니다.');
    need(a.bidderId !== c.id, '이미 최고 입찰자입니다.');
    need(rosterOf(r, c.id).length < slotsOf(r), '팀이 이미 꽉 찼습니다.');
    need(Number.isInteger(amount) && amount >= minBidOf(r), `최소 ${fmt(minBidOf(r))} 이상 입찰해야 합니다.`);
    need(amount <= c.points, `포인트가 부족합니다. (보유 ${fmt(c.points)})`);
    need(amount <= maxBidOf(r, c), `남은 빈자리를 채울 포인트를 남겨야 해서 최대 ${fmt(maxBidOf(r, c))}까지만 입찰할 수 있습니다.`);
    const g = gradeBlocked(r, c.id, r.players?.[a.playerId]);
    need(!g, `이미 ${g}티어 선수가 있어서 이 선수에게는 입찰할 수 없습니다.`);
    a.bid = amount; a.bidderId = c.id;
    a.endsAt = Math.max(a.endsAt, now() + r.settings.extendTime * 1000);
    addLog(r, `💰 ${c.name}: ${fmt(amount)}`);
  }),
  autoSettle: () => mutate((r) => settle(r, false), { silent: true }),
  sellNow: () => mutate((r) => { hostOnly(r); need(r.auction?.bidderId, '입찰자가 없습니다.'); settle(r, true); }),
  pass: () => mutate((r) => {
    hostOnly(r); need(r.auction, '진행 중인 경매가 없습니다.');
    r.auction.bidderId = null; settle(r, true);
  }),
  pause: () => mutate((r) => {
    hostOnly(r); const a = r.auction; need(a && !a.paused, '일시정지할 경매가 없습니다.');
    a.paused = true; a.remaining = Math.max(0, a.endsAt - now());
    addLog(r, '⏸ 일시정지');
  }),
  resume: () => mutate((r) => {
    hostOnly(r); const a = r.auction; need(a?.paused, '일시정지 상태가 아닙니다.');
    a.paused = false; a.endsAt = now() + Math.max(a.remaining, 5000); a.remaining = null;
    addLog(r, '▶ 재개');
  }),
  requeue: () => mutate((r) => {
    hostOnly(r);
    const unsold = playersOf(r).filter((p) => p.status === 'unsold');
    need(unsold.length, '유찰된 선수가 없습니다.');
    unsold.forEach((p) => { p.status = 'waiting'; });
    moveToEnd(r, unsold.map((p) => p.id)); // 유찰 선수는 순서 맨 뒤로
    addLog(r, `♻ 유찰 선수 ${unsold.length}명 재경매 대기`);
  }),
  finish: () => mutate((r) => {
    hostOnly(r); need(!r.auction, '진행 중인 선수 경매를 먼저 끝내세요.');
    r.phase = 'done'; addLog(r, '🏁 경매 종료');
  }),
  revertSale: (id) => mutate((r) => {
    hostOnly(r);
    const p = r.players?.[id]; need(p?.status === 'sold', '낙찰된 선수가 아닙니다.');
    const c = r.captains?.[p.captainId];
    if (c) c.points += p.price;
    addLog(r, `↩ ${p.name} 낙찰 취소 (${fmt(p.price)} 환불)`);
    p.status = 'waiting'; p.price = null; p.captainId = null;
    moveToEnd(r, [p.id]);
    if (r.phase === 'done') r.phase = 'auction';
  }),
  reset: () => mutate((r) => {
    hostOnly(r);
    playersOf(r).forEach((p) => { p.status = 'waiting'; p.price = null; p.captainId = null; });
    captainsOf(r).forEach((c) => { c.points = c.basePoints; });
    r.auction = null; r.phase = 'setup'; r.queue = null; r.shuffle = null;
    addLog(r, '⟲ 경매를 처음 상태로 되돌림');
  }),
};

/* ───────────── 홈 화면 ───────────── */
let selectedGame = null;

const isPhone = () => matchMedia('(max-width: 700px)').matches;

function renderHome() {
  const grid = $('#game-grid');
  grid.innerHTML = Object.values(GAMES).map((g) => `
    <button class="game-card" data-game="${g.id}" style="--c:${g.color}">
      ${gameArt(g.id)}
      <span class="gc-short">${esc(g.short)}</span>
      <span class="gc-name">${esc(g.name)}</span>
      <span class="gc-info">${g.teamSize}인 팀</span>
    </button>`).join('');
  grid.onclick = (e) => {
    const card = e.target.closest('.game-card');
    if (!card) return;
    selectedGame = card.dataset.game;
    grid.querySelectorAll('.game-card').forEach((el) => {
      el.classList.toggle('selected', el === card);
      el.setAttribute('aria-pressed', el === card);
    });
    grid.classList.add('picked');
    const g = GAMES[selectedGame];
    document.documentElement.style.setProperty('--accent', g.color);
    $('#create-game-label').textContent = g.name;
    $('#btn-create').disabled = false;
    $('#btn-create').textContent = `${g.short} 경매방 만들기`;
    if (isPhone()) $('#create-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    else $('#create-name').focus();
  };
  $('#create-name').value = me.name;
  $('#join-code').onkeydown = (e) => { if (e.key === 'Enter') $('#btn-join').click(); };

  $('#btn-create').onclick = async () => {
    const name = $('#create-name').value.trim();
    if (!selectedGame) return toast('게임을 선택하세요.', true);
    if (!name) return toast('닉네임을 입력하세요.', true);
    me.name = name;
    $('#btn-create').disabled = true;
    try {
      const newCode = await makeRoom(selectedGame, name, $('#create-mode input:checked').value, $('#create-pw').value);
      location.search = `?room=${newCode}`;
    } catch (e) {
      console.error(e);
      toast('방을 만들지 못했습니다. (Firebase 연결/권한 확인)', true);
      $('#btn-create').disabled = false;
    }
  };

  $('#btn-join').onclick = async () => {
    const c = $('#join-code').value.trim().toUpperCase();
    if (!c) return toast('방 코드를 입력하세요.', true);
    if (!(await roomExists(c))) return toast('존재하지 않는 방입니다.', true);
    location.search = `?room=${c}`;
  };
}

async function makeRoom(gameId, hostName, mode = 'captain', pw = '') {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let newCode;
  do {
    newCode = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (await roomExists(newCode));
  await createRoomData(newCode, {
    code: newCode,
    game: gameId,
    hostId: me.id,
    hostName,
    hostHash: pw ? await hashPw(newCode, pw) : null,
    phase: 'setup',
    createdAt: now(),
    settings: { ...DEFAULT_SETTINGS, teamSize: GAMES[gameId].teamSize, mode },
    logs: [{ t: now(), msg: `🏠 ${hostName} 님이 ${GAMES[gameId].name} 경매방을 만들었습니다.` }],
  });
  return newCode;
}

/* ───────────── 경매 방 화면 ───────────── */
let game = null;
let lastBidKey = '';
let bidBlocked = false;
let lastShuffleId = null;
let lastCurrentId = '';
let lastSettingsJson = '';
let lastStageHtml = '';
let lastPhase = '';

// 휴대폰 하단 탭 (넓은 화면에서는 모든 칸이 한꺼번에 보임)
function showTab(tab) {
  const changed = $('#view-room').dataset.tab !== tab;
  $('#view-room').dataset.tab = tab;
  document.querySelectorAll('.tabs [data-tab]').forEach((b) => {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  if (changed && isPhone()) scrollTo(0, 0);
}

function renderTabs(r, caps, players) {
  $('#tab-teams').textContent = caps.length || '';
  $('#tab-players').textContent = players.length || '';
  $('#tab-setup').hidden = !isHost(r);
  const tab = $('#view-room').dataset.tab;
  // 경매가 시작되거나 끝나면 경매 탭으로, 진행자 권한이 없어지면 설정 탭에서 나옴
  if ((lastPhase && lastPhase !== r.phase) || (tab === 'setup' && !isHost(r))) showTab('stage');
  lastPhase = r.phase;
  $('#team-mini').innerHTML = caps.map((c) => `
    <div class="tm ${c.clientId === me.id ? 'mine' : ''} ${r.auction?.bidderId === c.id ? 'leading' : ''}">
      <span>${esc(c.name)}</span><b>${fmt(c.points)}</b><small>선수 ${rosterOf(r, c.id).length}/${slotsOf(r)}</small>
    </div>`).join('');
  const a = r.auction;
  $('#mini-live').hidden = !a;
  if (a) {
    const bidder = r.captains?.[a.bidderId];
    $('#mini-live').innerHTML = `<b>${esc(r.players?.[a.playerId]?.name)}</b><span>${bidder ? `${esc(bidder.name)} ${fmt(a.bid)}` : '입찰 없음'}</span><em id="mini-time"></em>`;
  }
}

function enterRoom() {
  $('#tabbar').hidden = false;
  document.body.classList.add('in-room');
  showTab('stage');
  $('#tabbar').onclick = (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) showTab(b.dataset.tab);
  };
  $('#view-home').hidden = true;
  $('#view-room').hidden = false;
  $('#room-meta').hidden = false;
  $('#meta-code').textContent = code;

  $('#btn-copy-link').onclick = () => {
    navigator.clipboard.writeText(`${location.origin}${location.pathname}?room=${code}`);
    toast('링크를 복사했습니다.');
  };
  renderSound();
  $('#btn-sound').onclick = toggleSound;
  $('#btn-save-image').onclick = () => captureResult('save');
  $('#btn-copy-image').onclick = () => captureResult('copy');
  $('#btn-copy-result').onclick = () => {
    navigator.clipboard.writeText($('#result-text').textContent);
    toast('결과를 복사했습니다.');
  };

  document.querySelectorAll('[data-host]').forEach((btn) => {
    btn.onclick = async () => {
      const a = btn.dataset.host;
      if (a === 'reset' && !await ask({ title: '처음부터 다시 할까요?', text: '모든 낙찰을 취소하고 준비 단계로 돌아갑니다.', ok: '처음부터 다시', danger: true })) return;
      if (a === 'finish' && !await ask({ title: '경매를 종료할까요?', text: '지금까지의 낙찰 결과로 결과 화면을 보여줍니다.', ok: '경매 종료' })) return;
      if (a === 'autoAssign' && !await ask({ title: '남은 선수를 자동 배정할까요?', text: '대기·유찰 선수를 빈자리가 많은 팀부터 0P로 넣습니다. 티어가 겹치는 팀에는 넣지 않습니다.', ok: '자동 배정' })) return;
      actions[a]();
    };
  });

  $('#btn-bid').onclick = () => actions.bid(parseInt($('#bid-amount').value, 10));
  $('#bid-amount').onkeydown = (e) => { if (e.key === 'Enter') $('#btn-bid').click(); };
  $('#quick-bids').onclick = (e) => {
    const b = e.target.closest('[data-amount]');
    if (b) actions.bid(Number(b.dataset.amount));
  };

  $('#teams').onchange = (e) => {
    const sel = e.target.closest('[data-cap-grade]');
    if (sel) actions.setCaptainGrade(sel.dataset.capGrade, sel.value);
  };
  $('#btn-host-login').onclick = async () => {
    const pw = await ask({ title: '진행자 로그인', text: '방을 만들 때 정한 비밀번호를 입력하면 이 기기로 진행자 권한이 넘어옵니다.', ok: '로그인', password: true });
    if (!pw) return;
    if (await actions.claimHost(pw)) toast('진행자 권한을 가져왔습니다.');
  };
  $('#teams').onkeydown = (e) => {
    const inp = e.target.closest('[data-points-input]');
    if (inp && e.key === 'Enter') document.querySelector(`[data-team-act="savePoints"][data-id="${inp.dataset.pointsInput}"]`).click();
  };
  $('#teams').onclick = async (e) => {
    const b = e.target.closest('[data-team-act]');
    if (!b) return;
    const id = b.dataset.id;
    const act = b.dataset.teamAct;
    if (act === 'savePoints') {
      const v = document.querySelector(`[data-points-input="${id}"]`).value;
      if (v === '') return toast('포인트를 입력하세요.', true);
      actions.editPoints(id, Number(v)).then((ok) => ok && toast(`${room.captains[id]?.name} ${R(room)} 포인트를 저장했습니다.`));
    } else if (act === 'removeCaptain') {
      if (await ask({ title: `${room.captains[id]?.name} ${R(room)} 자리를 삭제할까요?`, ok: '삭제', danger: true })) actions.removeCaptain(id);
    } else actions[act](id);
  };

  document.querySelector('.pool-grid').onchange = (e) => {
    const sel = e.target.closest('[data-grade-for]');
    if (sel) actions.setGrade(sel.dataset.gradeFor, sel.value);
  };
  document.querySelector('.pool-grid').onclick = async (e) => {
    const b = e.target.closest('[data-pool-act]');
    if (!b) return;
    const act = b.dataset.poolAct;
    if (act === 'removePlayer' && !await ask({ title: `${room.players[b.dataset.id]?.name} 선수를 삭제할까요?`, ok: '삭제', danger: true })) return;
    if (act === 'revertSale' && !await ask({ title: '낙찰을 취소할까요?', text: '선수는 다시 대기 상태가 되고, 쓴 포인트는 팀에 돌아갑니다.', ok: '낙찰 취소' })) return;
    if (act === 'editPlayer') return openEditDialog(b.dataset.id);
    actions[act](b.dataset.id);
  };

  setupForms();
  setupJoinDialog();
  setupEditDialog();

  joinPresence(code, me.id, () => me.name);
  watchPresence(code, (p) => {
    const names = values(p).map((x) => x.name);
    $('#meta-online').textContent = `접속 ${names.length}명`;
    $('#meta-online').title = names.join(', ');
  });

  watchRoom(code, (r) => {
    if (!r) {
      toast('방이 존재하지 않습니다.', true);
      setTimeout(() => { location.href = location.pathname; }, 1200);
      return;
    }
    const isFirst = !room;
    room = r;
    if (isFirst) onFirstLoad();
    render();
    // 처음 들어왔고 아직 역할이 없으면 입장 창 열기
    if (isFirst && needsJoin(r) && !localStorage.getItem(seenKey())) openJoinDialog();
  });

  setInterval(tick, 100);
}

function onFirstLoad() {
  game = GAMES[room.game] || Object.values(GAMES)[0];
  document.documentElement.style.setProperty('--accent', game.color);
  document.title = `${game.short} 내전 경매 · ${code}`;
  $('#meta-game').textContent = game.name;
  const hasTier = game.tiers.length > 0;
  document.querySelectorAll('.tier-field').forEach((el) => { el.hidden = !hasTier; });
  document.querySelectorAll('.sel-tier').forEach((el) => {
    el.innerHTML = `<option value="">(티어 선택 안 함)</option>${game.tiers.map((t) => `<option>${esc(t)}</option>`).join('')}`;
  });
  $('#bulk-text').placeholder = hasTier
    ? `한 줄에 한 명: 이름, 인게임닉, 티어, 경매티어, 포지션/포지션, 메모\n예) 홍길동, Faker#KR1, ${game.tiers[3] || game.tiers[0]}, 1티어, ${game.positions.slice(0, 2).join('/')}, 장인\n\n· 경매티어(1티어~5티어)는 빼도 되고, 어느 칸에 써도 됩니다.`
    : `한 줄에 한 명: 이름, 인게임닉, 경매티어, 포지션/포지션, 메모\n예) 홍길동, Hong#1234, 1티어, ${game.positions[0]}, 장인\n\n· 경매티어(1티어~5티어)는 빼도 되고, 어느 칸에 써도 됩니다.`;
  document.querySelectorAll('.pos-checks').forEach((el) => {
    el.innerHTML = game.positions.map((p) => `
      <label><input type="checkbox" name="pos" value="${esc(p)}">${esc(p)}</label>`).join('');
  });
}

function setupForms() {
  $('#form-settings').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const s = {};
    for (const k of ['teamSize', 'startPoints', 'bidTime', 'extendTime', 'minIncrement']) s[k] = Number(f.get(k));
    if (Object.values(s).some((v) => !Number.isFinite(v) || v < 0) || s.teamSize < 2 || s.minIncrement < 1) {
      return toast('규칙 값을 확인하세요.', true);
    }
    s.mode = e.target.mode.value === 'director' ? 'director' : 'captain'; // 잠긴(disabled) 선택칸도 값 읽기
    s.uniqueGrade = e.target.uniqueGrade.checked;
    s.reserveMin = e.target.reserveMin.checked;
    const pw = e.target.hostPw.value;
    if (pw) { actions.setHostPassword(pw).then((ok) => ok && toast('진행자 비밀번호를 바꿨습니다.')); e.target.hostPw.value = ''; }
    actions.saveSettings(s).then((ok) => ok && toast('규칙을 저장했습니다.'));
  };
  $('#form-captain').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const name = f.get('name').trim();
    const pts = f.get('points') === '' ? NaN : Number(f.get('points'));
    if (!name) return;
    actions.addCaptain(name, pts, f.get('grade'));
    e.target.reset();
    e.target.elements.name.focus();
  };
  $('#form-profile').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const prof = { name: f.get('name'), nick: f.get('nick'), tier: f.get('tier'), positions: f.getAll('pos'), memo: f.get('memo') };
    actions.updateSelf(prof).then((ok) => ok && toast('프로필을 저장했습니다.'));
  };
  $('#btn-profile-withdraw').onclick = async () => {
    if (await ask({ title: '선수 등록을 취소할까요?', text: '취소하면 관전자가 됩니다.', ok: '등록 취소', danger: true })) actions.withdrawSelf();
  };
  $('#form-player').onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const name = f.get('name').trim();
    if (!name) return;
    actions.addPlayers([{
      name,
      nick: f.get('nick').trim(),
      tier: game.tiers.length ? (f.get('tier') || '') : '',
      positions: f.getAll('pos'),
      memo: f.get('memo').trim(),
      grade: toGrade(f.get('grade')),
    }]);
    e.target.reset();
    e.target.elements.name.focus();
  };
  $('#form-bulk').onsubmit = (e) => {
    e.preventDefault();
    const lines = e.target.text.value.split('\n').map((l) => l.trim()).filter(Boolean);
    const list = lines.map((l) => {
      let cols = l.split(',').map((x) => x.trim());
      // "1티어"~"5티어" 칸은 위치와 상관없이 경매 티어로 읽고 나머지 칸에서 뺌
      let grade = null;
      const gi = cols.findIndex((x, i) => i > 0 && /^[1-5]\s*티어$/.test(x));
      if (gi > 0) { grade = Number(cols[gi][0]); cols = cols.filter((_, i) => i !== gi); }
      const [name, nick = ''] = cols;
      const tier = game.tiers.length ? (cols[2] || '') : '';
      const rest = cols.slice(game.tiers.length ? 3 : 2);
      const [pos = '', ...memo] = rest;
      return { name, nick, tier, grade, positions: pos ? pos.split('/').map((x) => x.trim()).filter(Boolean) : [], memo: memo.join(', ') };
    }).filter((p) => p.name);
    if (!list.length) return toast('추가할 선수가 없습니다.', true);
    actions.addPlayers(list);
    e.target.reset();
  };
}

const gradeTag = (p) => (p.grade ? `<span class="tag grade g${p.grade}">${p.grade}티어</span>` : '');
function playerTags(p) {
  return [
    gradeTag(p),
    p.tier ? `<span class="tag tier">${esc(p.tier)}</span>` : '',
    ...(p.positions || []).map((x) => `<span class="tag">${esc(x)}</span>`),
  ].join('');
}
function playerSub(p) {
  return [p.tier, (p.positions || []).join('/'), p.memo].filter(Boolean).map(esc).join(' · ');
}

function render() {
  const r = room;
  const host = isHost(r);
  const mine = myCaptainOf(r);
  const a = r.auction;
  const caps = captainsOf(r);
  const players = playersOf(r);

  renderTabs(r, caps, players);

  // 상단 정보
  const myP = myPlayerOf(r);
  const roles = [host && '진행자', mine && `${mine.name} ${R(r)}`, myP && '선수'].filter(Boolean);
  $('#meta-me').textContent = `${me.name || '이름 없음'} · ${roles.join(' + ') || '관전자'}`;
  $('#btn-open-join').hidden = !!(myCaptainOf(r) || myPlayerOf(r)) || r.phase === 'done'; // 진행자도 팀장·선수로 참가 가능
  $('#btn-host-login').hidden = host || !r.hostHash;
  document.querySelectorAll('.captain-only').forEach((el) => { el.hidden = isDirector(r); });

  // 단계 표시
  $('#view-room').dataset.phase = r.phase;
  const cur = a && r.players?.[a.playerId];
  const order = queueOf(r);
  const waitingCount = players.filter((p) => p.status === 'waiting').length;
  $('#phase-label').textContent = {
    setup: '준비 중',
    auction: a ? `${a.paused ? '일시정지' : '경매 중'} · ${order.length}명 중 ${order.indexOf(a.playerId) + 1}번째` : '다음 선수 대기 중',
    done: '경매 종료',
  }[r.phase];

  // 경매 무대
  const stageHtml = cur
    ? `<div class="sp-name">${esc(cur.name)}</div>
       ${cur.nick ? `<div class="sp-nick">${esc(cur.nick)}</div>` : ''}
       <div class="sp-tags">${playerTags(cur)}</div>
       ${cur.memo ? `<div class="sp-memo">${esc(cur.memo)}</div>` : ''}`
    : r.phase === 'setup'
      ? `<div class="sp-invite"><span>방 코드</span><strong>${esc(code)}</strong></div>
         <p class="sp-guide">${host ? '코드나 링크를 공유해 사람을 모은 뒤 경매를 시작하세요.' : '진행자가 경매를 시작하면 여기에 선수가 나옵니다.'}</p>
         <div class="sp-counts"><span><b>${caps.length}</b>팀</span><span><b>${players.length}</b>선수</span><span><b>${caps.length * slotsOf(r)}</b>채울 자리</span></div>`
      : `<div class="sp-name sm">${r.phase === 'done' ? '모든 경매가 끝났습니다' : waitingCount ? `다음 선수를 기다리는 중` : '대기 중인 선수가 없습니다'}</div>
         ${r.phase === 'done' ? '' : `<p class="sp-guide">대기 ${waitingCount}명 · 유찰 ${players.filter((p) => p.status === 'unsold').length}명</p>`}`;
  if (stageHtml !== lastStageHtml) { lastStageHtml = stageHtml; $('#stage-player').innerHTML = stageHtml; }
  $('.stage').classList.toggle('live', !!a);
  $('#stage-bid').textContent = a ? fmt(a.bid) : '-';
  const bidder = a?.bidderId && r.captains?.[a.bidderId];
  $('#stage-bidder').textContent = a ? (bidder ? `${bidder.name} 팀이 최고 입찰` : `첫 입찰을 기다립니다 · 최소 ${fmt(minBidOf(r))}`) : '';

  // 새 입찰 효과음
  const bidKey = a ? `${a.playerId}:${a.bid}` : '';
  if (bidKey !== lastBidKey && a?.bid) {
    beep(880);
    $('#stage-bid').getAnimations().forEach((x) => x.cancel());
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      $('#stage-bid').animate([{ transform: 'scale(1.12)' }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }
  if (lastBidKey && !a) beep(330, 0.4, 'triangle');
  lastBidKey = bidKey;

  // 순서 추첨 애니메이션 (새 추첨이 생기면 모두의 화면에서 재생)
  if (r.shuffle?.id && r.shuffle.id !== lastShuffleId) {
    lastShuffleId = r.shuffle.id;
    if (now() - r.shuffle.at < 15000) {
      const sid = r.shuffle.id;
      playShuffle(r.shuffle.order.map((id) => r.players?.[id]).filter(Boolean), {
        onDeal: (i) => beep(500 + i * 25, 0.06, 'triangle'),
        onDone: () => {
          if (isHost(room) && room.phase === 'auction' && !room.auction && room.shuffle?.id === sid) actions.next();
        },
      });
    }
  }

  renderProfile(r);

  // 경매 순서 카드
  const queue = queueOf(r).map((id) => r.players[id]);
  $('#order-panel').hidden = !queue.length;
  $('#order-strip').innerHTML = queue.map((p, i) => {
    const state = {
      current: '경매 중',
      waiting: '대기',
      unsold: '유찰',
      sold: `→ ${esc(r.captains?.[p.captainId]?.name || '?')} · ${fmt(p.price)}`,
    }[p.status] || '';
    return `<div class="o-card ${p.status}" data-pid="${p.id}">
      <div class="o-no">${i + 1}</div>
      <div class="o-name">${esc(p.name)}</div>
      ${p.grade || p.tier ? `<div class="o-sub">${gradeTag(p)} ${p.tier ? `<span class="tier">${esc(p.tier)}</span>` : ''}</div>` : ''}
      <div class="o-state">${state}</div>
    </div>`;
  }).join('');
  const curId = a?.playerId || '';
  if (curId && curId !== lastCurrentId) {
    $(`#order-strip [data-pid="${curId}"]`)?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }
  lastCurrentId = curId;

  // 입찰 패널 (팀장만)
  const canBid = !!(mine && r.phase === 'auction');
  $('#bid-controls').hidden = !canBid;
  if (canBid) {
    const roster = rosterOf(r, mine.id).length;
    const maxBid = maxBidOf(r, mine);
    $('#my-team-line').innerHTML = `내 팀 <b>${esc(mine.name)}</b> · 잔여 <b>${fmt(mine.points)}</b> · 선수 ${roster}/${slotsOf(r)}`
      + (maxBid < mine.points ? ` · 최대 입찰 <b>${fmt(Math.max(0, maxBid))}</b> <span class="hint">(빈자리 몫 남김)</span>` : '');
    const base = minBidOf(r);
    const inc = r.settings.minIncrement;
    const amounts = [...new Set([base, (a?.bid || 0) + inc * 5, (a?.bid || 0) + inc * 10, (a?.bid || 0) + inc * 20])]
      .filter((x) => x >= base && x <= maxBid);
    $('#quick-bids').innerHTML = a
      ? amounts.map((x) => `<button class="btn" data-amount="${x}">${fmt(x)}</button>`).join('')
        + (maxBid >= base ? `<button class="btn" data-amount="${maxBid}">최대 ${fmt(maxBid)}</button>` : '<span class="hint">포인트가 부족해 입찰할 수 없습니다.</span>')
      : '';
    $('#bid-amount').placeholder = a ? `최소 ${fmt(base)}` : '입찰 대기';
    const g = a ? gradeBlocked(r, mine.id, r.players?.[a.playerId]) : 0;
    bidBlocked = !!g;
    $('#bid-blocked').hidden = !g;
    $('#bid-blocked').textContent = g ? `우리 팀에 이미 ${g}티어 선수가 있어서 이 선수에게는 입찰할 수 없습니다.` : '';
    $('#quick-bids').querySelectorAll('button').forEach((b) => { b.disabled = !!g; });
  } else bidBlocked = false;

  // 진행자 버튼
  $('#host-controls').hidden = !host;
  if (host) {
    const unsold = players.filter((p) => p.status === 'unsold').length;
    const show = {
      start: r.phase === 'setup',
      next: r.phase === 'auction' && !a,
      shuffle: r.phase === 'auction' && !a && players.filter((p) => p.status === 'waiting').length > 1,
      pause: !!a && !a.paused,
      resume: !!a?.paused,
      sellNow: !!a?.bidderId,
      pass: !!a,
      requeue: r.phase === 'auction' && !a && unsold > 0,
      autoAssign: r.phase === 'auction' && !a && players.some((p) => editable(p)),
      finish: r.phase === 'auction' && !a,
      reset: r.phase !== 'setup',
    };
    document.querySelectorAll('[data-host]').forEach((b) => { b.hidden = !show[b.dataset.host]; });
  }

  // 팀 현황 (진행자가 포인트를 입력하는 중이면 입력값과 커서를 유지)
  const focused = document.activeElement?.dataset?.pointsInput;
  const typed = {};
  document.querySelectorAll('[data-points-input]').forEach((el) => {
    if (el.value !== el.defaultValue) typed[el.dataset.pointsInput] = el.value;
  });
  $('#teams-sub').textContent = `${R(r)} 경매 · 팀마다 ${slotsOf(r)}명`;
  const anyGrade = players.some((p) => p.grade) || caps.some((c) => c.grade);
  $('#teams').innerHTML = caps.length ? caps.map((c) => {
    const roster = rosterOf(r, c.id);
    const empty = Math.max(0, slotsOf(r) - roster.length);
    const btns = [];
    if (c.clientId === me.id) btns.push(`<button class="btn small ghost" data-team-act="releaseCaptain" data-id="${c.id}">나가기</button>`);
    else if (host && c.clientId) btns.push(`<button class="btn small ghost" data-team-act="releaseCaptain" data-id="${c.id}">해제</button>`);
    const removeBtn = r.phase === 'setup' ? `<button class="btn small ghost danger" data-team-act="removeCaptain" data-id="${c.id}" title="자리 삭제" aria-label="${esc(c.name)} 자리 삭제">${icon('x')}</button>` : '';
    return `
      <div class="team ${c.clientId === me.id ? 'mine' : ''} ${a?.bidderId === c.id ? 'leading' : ''}">
        <div class="team-head">
          <div><div class="team-name">${icon(isDirector(r) ? 'headset' : 'crown')}${esc(c.name)}${c.clientId === me.id ? ' <span class="me-tag">나</span>' : ''}</div>
            <div class="team-sub"><span class="dot ${c.clientId ? 'on' : ''}"></span>${c.clientId ? `${esc(c.clientName)} 참가` : '비어 있는 자리'} · 선수 ${roster.length}/${slotsOf(r)}</div></div>
          <div class="team-points">${fmt(c.points)}<small>시작 ${fmt(c.basePoints)}</small></div>
        </div>
        <div class="team-bar"><i style="width:${c.basePoints ? Math.max(0, Math.min(100, (c.points / c.basePoints) * 100)) : 0}%"></i></div>
        ${host ? `<div class="points-edit">
          <input type="number" inputmode="numeric" min="0" step="10" value="${c.basePoints}" data-points-input="${c.id}" aria-label="${esc(c.name)} 시작 포인트">
          <button class="btn small" data-team-act="savePoints" data-id="${c.id}">저장</button>
          ${isDirector(r) ? '' : `<select class="grade-sel ${c.grade ? `g${c.grade}` : ''}" data-cap-grade="${c.id}" title="팀장 본인 경매 티어">${['', ...GRADES].map((g) => `<option value="${g}" ${(c.grade || '') === g ? 'selected' : ''}>${g ? `팀장 ${g}티어` : '팀장 티어 -'}</option>`).join('')}</select>`}
          ${removeBtn}
        </div>` : ''}
        ${!host && !isDirector(r) && c.grade ? `<div class="team-sub">팀장 <span class="tag grade g${c.grade}">${c.grade}티어</span></div>` : ''}
        <div class="roster">
          ${roster.map((p) => `<span class="slot" title="${esc([p.nick, p.tier, (p.positions || []).join('/')].filter(Boolean).join(' · '))}">${p.grade ? `<span class="slot-g g${p.grade}">${p.grade}</span>` : ''}<span class="slot-n">${esc(p.name)}</span><span class="price">${fmt(p.price)}</span></span>`).join('')}
          ${'<span class="slot empty">빈 자리</span>'.repeat(empty)}
        </div>
        ${anyGrade && r.phase !== 'setup' ? `<div class="grade-dots" title="이미 뽑은 경매 티어">${GRADES.map((g) => `<span class="gd g${g} ${teamGrades(r, c.id).includes(g) ? 'on' : ''}">${g}</span>`).join('')}</div>` : ''}
        ${btns.length ? `<div class="btn-row">${btns.join('')}</div>` : ''}
      </div>`;
  }).join('') : `<div class="empty-box">아직 ${R(r)}이 없습니다.<br><small>들어오는 사람이 ${R(r)} 역할을 고르거나, 진행자가 아래 설정에서 자리를 만들 수 있어요.</small></div>`;

  Object.entries(typed).forEach(([id, v]) => {
    const el = document.querySelector(`[data-points-input="${id}"]`);
    if (el) el.value = v;
  });
  if (focused) document.querySelector(`[data-points-input="${focused}"]`)?.focus();

  // 선수 목록
  const canStartOne = host && r.phase === 'auction' && !a;
  const item = (p, extra = '') => `
    <li class="${p.status === 'current' ? 'current' : ''}">
      <div class="p-info">
        <div class="p-line">${p.clientId ? `<span class="p-self" title="본인이 접속해서 작성">${icon('user')}</span>` : ''}<b>${esc(p.name)}</b>${p.nick ? `<span class="p-nick">${esc(p.nick)}</span>` : ''}</div>
        <div class="p-tags">${playerTags(p)}${p.memo ? `<span class="p-memo">${esc(p.memo)}</span>` : ''}${extra}</div>
      </div>
      <div class="p-actions">${poolButtons(p, host, canStartOne, r)}</div>
    </li>`;
  const by = (st) => players.filter((p) => (Array.isArray(st) ? st.includes(p.status) : p.status === st));
  const qIndex = Object.fromEntries(queueOf(r).map((id, i) => [id, i]));
  const waiting = by(['current', 'waiting']).sort((x, y) => (qIndex[x.id] ?? 1e9) - (qIndex[y.id] ?? 1e9));
  const unsold = by('unsold');
  const sold = by('sold');
  $('#pool-waiting').innerHTML = waiting.map((p) => item(p)).join('') || '<li class="empty">없음</li>';
  $('#pool-unsold').innerHTML = unsold.map((p) => item(p)).join('') || '<li class="empty">없음</li>';
  $('#pool-sold').innerHTML = sold.map((p) => item(p, `<span class="p-sold">→ ${esc(r.captains?.[p.captainId]?.name || '?')} · ${fmt(p.price)}</span>`)).join('') || '<li class="empty">없음</li>';
  $('#cnt-waiting').textContent = waiting.length;
  $('#cnt-unsold').textContent = unsold.length;
  $('#cnt-sold').textContent = sold.length;

  // 경매 방식에 따라 호칭/안내 문구 바꾸기
  document.querySelectorAll('.role').forEach((el) => { el.textContent = R(r); });
  $('#teamsize-label').textContent = isDirector(r) ? '팀 인원 (전원 경매)' : '팀 인원 (팀장 포함)';
  $('#form-settings').mode.disabled = r.phase !== 'setup';

  // 진행자 설정 패널
  $('#setup-panel').hidden = !host;
  const sJson = JSON.stringify(r.settings);
  if (host && sJson !== lastSettingsJson) {
    lastSettingsJson = sJson;
    const form = $('#form-settings');
    for (const [k, v] of Object.entries(r.settings)) if (form[k]) form[k].value = v;
    form.uniqueGrade.checked = uniqueGradeOn(r);
    form.reserveMin.checked = r.settings.reserveMin !== false;
  }

  // 결과
  const wasHidden = $('#result-panel').hidden;
  $('#result-panel').hidden = r.phase !== 'done';
  if (r.phase === 'done') {
    renderResultCards(r, caps);
    if (wasHidden) $('#result-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('#result-text').textContent = [`[${game.name} 내전 경매 결과]`, ...caps.map((c) => [
      `\n■ ${c.name} 팀 (잔여 ${fmt(c.points)})`,
      ...rosterOf(r, c.id).map((p) => ` - ${p.name}${p.nick ? ` [${p.nick}]` : ''}${playerSub(p) ? ` (${[p.tier, (p.positions || []).join('/')].filter(Boolean).join(', ')})` : ''} : ${fmt(p.price)}`),
    ].join('\n'))].join('\n');
  }

  // 로그
  $('#logs').innerHTML = [...(r.logs || [])].reverse().map((l) => {
    const t = new Date(l.t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return `<li><time>${t}</time>${esc(l.msg.replace(/^[\p{Extended_Pictographic}\uFE0F\s⟲]+/u, ''))}</li>`;
  }).join('');

  tick();
}

// 이미지에 글꼴을 넣기 위한 CSS. 결과 화면에 실제로 쓰인 글자가 든 글꼴 조각만 내려받음
async function fontCssFor(node) {
  const chars = [...new Set(node.textContent)].map((c) => c.codePointAt(0));
  const inRange = (range) => !range || range.split(',').some((part) => {
    const [a, b = a] = part.trim().replace(/^U\+/i, '').split('-');
    const lo = parseInt(a.replace(/\?/g, '0'), 16); const hi = parseInt(b.replace(/\?/g, 'F'), 16);
    return chars.some((c) => c >= lo && c <= hi);
  });
  const jobs = [];
  for (const sheet of document.styleSheets) {
    let rules = [];
    try { rules = [...sheet.cssRules]; } catch { continue; }
    for (const rule of rules) {
      if (!(rule instanceof CSSFontFaceRule) || !inRange(rule.style.getPropertyValue('unicode-range'))) continue;
      const src = rule.style.getPropertyValue('src');
      const url = src.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
      if (!url) continue;
      jobs.push((async () => {
        const blob = await (await fetch(new URL(url, sheet.href || location.href))).blob();
        const data = await new Promise((ok, no) => {
          const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = no; fr.readAsDataURL(blob);
        });
        return `@font-face{font-family:${rule.style.getPropertyValue('font-family')};font-weight:${rule.style.getPropertyValue('font-weight') || 'normal'};src:url(${data}) format("woff2");}`;
      })().catch(() => ''));
    }
  }
  return (await Promise.all(jobs)).join('\n');
}

// 결과 화면을 PNG로 만들기 (필요할 때만 라이브러리를 불러옴)
let toPngLib = null;
async function captureResult(mode) {
  const btns = [$('#btn-save-image'), $('#btn-copy-image')];
  btns.forEach((b) => { b.disabled = true; });
  toast('이미지를 만드는 중…');
  try {
    toPngLib ??= (await import('https://cdn.jsdelivr.net/npm/html-to-image@1.11.11/+esm')).toBlob;
    const node = $('#result-panel');
    node.classList.add('capturing'); // 등장 애니메이션을 꺼서 투명하게 찍히지 않게
    const blob = await toPngLib(node, {
      pixelRatio: 2,
      fontEmbedCSS: await fontCssFor(node),
      backgroundColor: getComputedStyle(document.body).backgroundColor || '#141416',
      filter: (el) => !el.classList?.contains('no-capture'),
      style: { margin: '0' },
    });
    if (mode === 'copy') {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      toast('이미지를 복사했습니다. 디스코드·카톡에 바로 붙여넣으세요.');
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `내전경매-결과-${game.short}-${code}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast('이미지를 저장했습니다.');
    }
  } catch (e) {
    console.error(e);
    toast(mode === 'copy' ? '이미지 복사에 실패했습니다. “이미지로 저장”을 써 보세요.' : '이미지를 만들지 못했습니다.', true);
  } finally {
    $('#result-panel').classList.remove('capturing');
    btns.forEach((b) => { b.disabled = false; });
  }
}

// 경매 결과: 팀별 카드
function renderResultCards(r, caps) {
  const sold = playersOf(r).filter((p) => p.status === 'sold');
  const top = sold.reduce((m, p) => (!m || p.price > m.price ? p : m), null);
  const total = sold.reduce((s, p) => s + p.price, 0);
  $('#result-sub').textContent = `${new Date().toLocaleDateString('ko-KR')} · ${game.name} · 팀 ${caps.length}개 · 낙찰 ${sold.length}명 · 총 ${fmt(total)}`
    + (top ? ` · 최고가 ${top.name} ${fmt(top.price)}` : '');
  const leaderIcon = icon(isDirector(r) ? 'headset' : 'crown');
  const html = caps.map((c, i) => {
    const roster = rosterOf(r, c.id).sort((x, y) => (x.grade || 9) - (y.grade || 9) || y.price - x.price);
    const spent = roster.reduce((s, p) => s + p.price, 0);
    const members = isDirector(r) ? roster.length : roster.length + 1;
    return `
      <article class="rc" style="--i:${i}">
        <header class="rc-head">
          <h3>${esc(c.name)} 팀</h3>
          <div class="rc-leader">${leaderIcon}${R(r)} ${esc(c.clientName || c.name)}</div>
        </header>
        <div class="rc-stats">
          <div><small>사용</small><b>${fmt(spent)}</b></div>
          <div><small>잔여</small><b>${fmt(c.points)}</b></div>
          <div><small>인원</small><b>${members}명</b></div>
        </div>
        <ul class="rc-list">
          ${isDirector(r) ? '' : `<li class="rc-captain">${c.grade ? `<span class="tag grade g${c.grade}">${c.grade}티어</span>` : '<span class="rc-badge">팀장</span>'}<div class="rc-p"><b>${esc(c.name)}</b>${c.grade ? '<span class="rc-meta">팀장</span>' : ''}</div></li>`}
          ${roster.map((p) => `
            <li class="${p === top ? 'rc-top' : ''}">
              ${p.grade ? `<span class="tag grade g${p.grade}">${p.grade}티어</span>` : '<span class="rc-badge">-</span>'}
              <div class="rc-p">
                <b>${esc(p.name)}</b>${p.nick ? `<span class="rc-nick">${esc(p.nick)}</span>` : ''}
                <span class="rc-meta">${[p.tier, (p.positions || []).join('/')].filter(Boolean).map(esc).join(' · ')}</span>
              </div>
              <span class="rc-price">${p === top ? icon('star') : ''}${fmt(p.price)}</span>
            </li>`).join('') || '<li class="rc-empty">낙찰된 선수 없음</li>'}
        </ul>
      </article>`;
  }).join('');
  // 내용이 바뀔 때만 다시 그림 (등장 애니메이션이 매번 다시 재생되지 않게)
  if (html !== lastResultHtml) { lastResultHtml = html; $('#result-cards').innerHTML = html; }
}
let lastResultHtml = '';

// 내 선수 프로필 칸
let lastProfileKey = null;
function renderProfile(r) {
  const p = myPlayerOf(r);
  const panel = $('#profile-panel');
  panel.hidden = !p;
  if (!p) { lastProfileKey = null; return; }
  const form = $('#form-profile');
  const canEdit = editable(p);
  form.querySelectorAll('input, select, button').forEach((el) => { el.disabled = !canEdit; });
  $('#btn-profile-withdraw').hidden = !canEdit;
  const team = p.captainId && r.captains?.[p.captainId];
  $('#profile-note').innerHTML = p.status === 'sold' ? `<b>${esc(team?.name || '?')}</b> 팀에 ${fmt(p.price)}로 낙찰되었습니다!`
    : p.status === 'current' ? '지금 경매 중입니다!'
      : '경매에 나가기 전까지 언제든 수정할 수 있습니다.';

  // 저장된 값이 바뀌었을 때만 입력칸을 채움 (입력 중인 내용은 유지)
  const key = JSON.stringify([p.id, p.name, p.nick, p.tier, p.positions, p.memo]);
  if (key === lastProfileKey) return;
  lastProfileKey = key;
  fillProfile(form, p);
}

// 프로필 입력칸 채우기/읽기 (내 프로필, 입장 창, 진행자 수정 창 공용)
function fillProfile(form, p) {
  const el = form.elements;
  if (el.name) el.name.value = p?.name ?? '';
  el.nick.value = p?.nick ?? '';
  el.tier.value = p?.tier ?? '';
  el.memo.value = p?.memo ?? '';
  form.querySelectorAll('[name=pos]').forEach((x) => { x.checked = !!p?.positions?.includes(x.value); });
}
function readProfile(form, name) {
  const f = new FormData(form);
  return { name: name ?? f.get('name'), nick: f.get('nick'), tier: f.get('tier'), positions: f.getAll('pos'), memo: f.get('memo') };
}

/* 입장 창: 닉네임 · 역할 · (선수면) 게임별 프로필 · (팀장/감독이면) 맡을 팀 */
const seenKey = () => `auction.joined.${code}`;
function needsJoin(r) { return !isHost(r) && !myCaptainOf(r) && !myPlayerOf(r); }

function openJoinDialog() {
  const r = room;
  const form = $('#form-join');
  const el = form.elements;
  const leaderRole = isDirector(r) ? 'director' : 'captain';
  $('#join-game').textContent = game.name;
  $('#join-game-short').textContent = `· ${game.short}에 맞는 항목`;
  $('#join-desc').textContent = `${R(r)} 경매 · 팀 ${r.settings.teamSize}인 · 방 코드 ${code}`;
  el.nickname.value = me.name;
  // 이 방의 경매 방식과 다른 리더 역할은 고를 수 없게
  for (const opt of el.role.options) {
    if (opt.value === 'captain' || opt.value === 'director') {
      opt.disabled = opt.value !== leaderRole;
      opt.textContent = opt.textContent.replace(/ \(.*방은.*\)$/, '') + (opt.disabled ? ` (이 방은 ${R(r)} 경매라 선택 불가)` : '');
    }
  }
  if (r.phase === 'done') el.role.value = 'spectator';
  else if (el.role.selectedOptions[0]?.disabled) el.role.value = 'player';

  // 진행자가 미리 등록해 둔 선수 (아직 주인 없는 프로필)
  const free = playersOf(r).filter((p) => !p.clientId && editable(p));
  el.claim.innerHTML = '<option value="">새로 작성할게요</option>'
    + free.map((p) => `<option value="${p.id}">${esc(p.name)}${p.nick ? ` (${esc(p.nick)})` : ''}</option>`).join('');
  $('#claim-field').hidden = !free.length;
  el.claim.value = '';
  fillProfile(form, null);

  // 남은 팀 자리
  const open = captainsOf(r).filter((c) => !c.clientId);
  el.slot.innerHTML = open.map((c) => `<option value="${c.id}">${esc(c.name)} 자리 (${fmt(c.points)})</option>`).join('')
    + (r.phase === 'setup' ? `<option value="new">+ 내 닉네임으로 새 팀 만들기 (${fmt(r.settings.startPoints)})</option>` : '');
  if (!el.slot.options.length) el.slot.innerHTML = '<option value="" disabled selected>남은 자리가 없습니다</option>';

  updateJoinRole();
  $('#dlg-join').showModal();
}

function updateJoinRole() {
  const r = room;
  const el = $('#form-join').elements;
  const role = el.role.value;
  const isLeader = role === 'captain' || role === 'director';
  $('#join-player').hidden = role !== 'player';
  $('#join-leader').hidden = !isLeader;
  $('#role-hint').textContent = {
    player: '경매에 나갈 선수 프로필을 작성합니다. 경매에 나가기 전까지 수정할 수 있어요.',
    captain: '팀장은 본인도 선수로 뛰고, 나머지 팀원을 포인트로 입찰합니다.',
    director: '감독은 직접 뛰지 않고, 팀원 전원을 포인트로 입찰합니다.',
    spectator: '경매 화면을 구경만 합니다. 나중에 상단의 “참가하기”로 역할을 고를 수 있어요.',
  }[role];
  $('#btn-join-submit').textContent = role === 'spectator' ? '관전하기' : '입장하기';
  el.nick.required = false;
  el.slot.required = isLeader;
  if (r.phase === 'done' && role !== 'spectator') $('#role-hint').textContent = '경매가 끝난 방입니다. 관전만 할 수 있어요.';
}

function setupJoinDialog() {
  const form = $('#form-join');
  form.elements.role.onchange = updateJoinRole;
  form.elements.claim.onchange = () => {
    const p = room.players?.[form.elements.claim.value];
    fillProfile(form, p || null);
    if (p) form.elements.nickname.value = p.name;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const el = form.elements;
    const name = el.nickname.value.trim();
    if (!name) return toast('닉네임을 입력하세요.', true);
    const role = el.role.value;
    me.name = name;
    updatePresence(code, me.id, name);
    if (role === 'spectator') {
      localStorage.setItem(seenKey(), '1');
      $('#dlg-join').close();
      render();
      return;
    }
    if (room.phase === 'done') return toast('경매가 끝난 방입니다.', true);
    if ((role === 'captain' || role === 'director') && !el.slot.value) return toast('맡을 수 있는 자리가 없습니다.', true);
    const ok = await actions.join({ role, slot: el.slot.value, claim: el.claim.value, prof: readProfile(form, name) });
    if (ok) {
      localStorage.setItem(seenKey(), '1');
      $('#dlg-join').close();
      toast(role === 'player' ? '선수로 참가했습니다!' : `${R(room)}(으)로 참가했습니다!`);
    }
  };
  // ESC로 닫으면 관전자로 둠
  $('#dlg-join').addEventListener('cancel', () => { localStorage.setItem(seenKey(), '1'); });
  $('#btn-open-join').onclick = openJoinDialog;
}

/* 진행자: 선수 프로필 수정 창 */
let editingId = null;
function openEditDialog(id) {
  const p = room.players?.[id];
  if (!p) return;
  editingId = id;
  const form = $('#form-edit');
  fillProfile(form, p);
  form.elements.grade.value = p.grade || '';
  form.elements.grade.disabled = p.status === 'sold';
  $('#edit-desc').textContent = p.clientId ? '본인이 접속해서 작성한 프로필입니다. 수정하면 본인 화면에도 바로 반영됩니다.' : '진행자가 등록한 프로필입니다.';
  $('#dlg-edit').showModal();
}
function setupEditDialog() {
  $('#btn-edit-cancel').onclick = () => $('#dlg-edit').close();
  $('#form-edit').onsubmit = async (e) => {
    e.preventDefault();
    const ok = await actions.editPlayer(editingId, readProfile(e.target), e.target.elements.grade.value);
    if (ok) { $('#dlg-edit').close(); toast('프로필을 수정했습니다.'); }
  };
}

function poolButtons(p, host, canStartOne, r) {
  const b = [];
  if (!host) return '';
  if (editable(p)) {
    b.push(`<select class="grade-sel ${p.grade ? `g${p.grade}` : ''}" data-grade-for="${p.id}" title="경매 티어">${['', ...GRADES].map((g) => `<option value="${g}" ${(p.grade || '') === g ? 'selected' : ''}>${g ? `${g}티어` : '티어 -'}</option>`).join('')}</select>`);
  }
  if (p.status !== 'current') {
    b.push(`<button class="btn small ghost" data-pool-act="editPlayer" data-id="${p.id}" title="프로필 수정" aria-label="프로필 수정">${icon('edit')}</button>`);
  }
  if (canStartOne && (p.status === 'waiting' || p.status === 'unsold')) {
    b.push(`<button class="btn small" data-pool-act="next" data-id="${p.id}">경매</button>`);
  }
  if (p.status === 'waiting' || p.status === 'unsold') {
    b.push(`<button class="btn small ghost danger" data-pool-act="removePlayer" data-id="${p.id}" title="삭제" aria-label="삭제">${icon('x')}</button>`);
  }
  if (p.status === 'sold' && !r.auction) {
    b.push(`<button class="btn small ghost" data-pool-act="revertSale" data-id="${p.id}">낙찰취소</button>`);
  }
  return b.join('');
}

/* 타이머: 화면 갱신 + 시간이 끝나면 낙찰/유찰 처리 */
let settleKey = '';
let lastSecond = null;
function tick() {
  if (!room) return;
  const a = room.auction;
  const text = $('#timer-text');
  const fill = $('#timer-fill');
  if (!a) {
    text.textContent = ''; text.classList.remove('danger'); fill.style.width = '0';
    $('#btn-bid').disabled = true;
    return;
  }
  const left = a.paused ? a.remaining : Math.max(0, a.endsAt - now());
  const sec = Math.ceil(left / 1000);
  text.textContent = sec;
  const mini = $('#mini-time');
  if (mini) mini.textContent = a.paused ? '정지' : sec;
  text.classList.toggle('danger', sec <= 5);
  fill.style.width = `${Math.min(100, (left / (room.settings.bidTime * 1000)) * 100)}%`;
  $('#btn-bid').disabled = a.paused || left <= 0 || bidBlocked;
  if (!a.paused && sec <= 5 && sec > 0 && sec !== lastSecond) beep(600, 0.05, 'square');
  lastSecond = sec;

  // 시간이 지나면 낙찰 처리. 진행자가 먼저 시도하고, 진행자가 없으면 다른 사람이 대신 처리.
  if (!a.paused && left <= 0) {
    const grace = isHost(room) ? 300 : 2000;
    const key = `${a.playerId}:${a.endsAt}`;
    if (now() - a.endsAt >= grace && settleKey !== key) {
      settleKey = key;
      actions.autoSettle();
    }
  }
}

/* ───────────── 시작 ───────────── */
hydrateIcons();
const params = new URLSearchParams(location.search);
code = (params.get('room') || '').toUpperCase() || null;
renderHome();
$('#keep-days').textContent = ROOM_KEEP_DAYS;
if (code) enterRoom();

// 서버가 없어서, 접속한 사람의 브라우저가 가끔(6시간에 한 번) 오래된 방을 대신 정리
setTimeout(() => {
  const last = Number(localStorage.getItem('auction.sweptAt')) || 0;
  if (Math.abs(Date.now() - last) < 6 * 3600000) return;
  cleanupRooms(code)
    .then(() => localStorage.setItem('auction.sweptAt', Date.now()))
    .catch((e) => console.warn('오래된 방 정리 실패', e)); // 정리에 실패해도 사용에는 지장 없음
}, 4000);
