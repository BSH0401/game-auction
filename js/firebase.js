import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js';
import {
  getDatabase, ref, onValue, runTransaction, get, set, onDisconnect,
} from 'https://www.gstatic.com/firebasejs/12.7.0/firebase-database.js';

import { firebaseConfig } from './config.js';
import { ROOM_KEEP_DAYS } from './games.js';
import { sweepRooms } from './cleanup.js';

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
const ROOT = 'auction_rooms';

// 서버 시간 보정값 (모든 사람이 같은 타이머를 보도록)
let serverOffset = 0;
onValue(ref(db, '.info/serverTimeOffset'), (s) => { serverOffset = s.val() || 0; });
export const now = () => Date.now() + serverOffset;

export const roomRef = (code) => ref(db, `${ROOT}/${code}`);

export async function roomExists(code) {
  return (await get(roomRef(code))).exists();
}

export function createRoomData(code, data) {
  return set(roomRef(code), data);
}

export function watchRoom(code, cb) {
  return onValue(roomRef(code), (s) => cb(s.val()));
}

// 접속자 표시: 연결될 때마다 내 이름을 올리고, 연결이 끊기면 자동으로 지움
export function joinPresence(code, clientId, name) {
  const me = ref(db, `auction_presence/${code}/${clientId}`);
  return onValue(ref(db, '.info/connected'), (s) => {
    if (s.val() !== true) return;
    onDisconnect(me).remove().then(() => set(me, { name: typeof name === 'function' ? name() : name }));
  });
}

export function updatePresence(code, clientId, name) {
  return set(ref(db, `auction_presence/${code}/${clientId}`), { name });
}

export function watchPresence(code, cb) {
  return onValue(ref(db, `auction_presence/${code}`), (s) => cb(s.val() || {}));
}

/**
 * 방 전체에 대한 트랜잭션. mutator(room)는 room을 직접 수정하고,
 * 실패 시 문자열(에러 메시지)을 throw 하면 됩니다.
 */
export async function mutateRoom(code, mutator) {
  let error = null;
  const res = await runTransaction(roomRef(code), (room) => {
    if (!room) return room; // 아직 로컬 캐시가 없을 때: 서버 값으로 다시 시도됨
    error = null;
    try {
      mutator(room);
      room.updatedAt = now(); // 오래된 방을 정리할 때 쓰는 마지막 사용 시각
      return room;
    } catch (e) {
      error = e;
      return; // abort
    }
  }, { applyLocally: false });
  if (error) throw error;
  return res;
}

// 서버에 연결되어 정확한 서버 시간을 받은 뒤에만 true (내 컴퓨터 시계가 틀려도 멀쩡한 방을 지우지 않게)
const connected = () => new Promise((ok) => {
  const off = onValue(ref(db, '.info/connected'), (s) => {
    if (s.val() !== true) return;
    ok();
    setTimeout(() => off(), 0);
  });
});

/** 오래 쓰지 않은 방 지우기. 지운 방 코드 목록을 돌려줌 */
export async function cleanupRooms(exceptCode) {
  await connected();
  const val = async (path) => (await get(ref(db, path))).val();
  return sweepRooms({
    now,
    keepMs: ROOM_KEEP_DAYS * 86400000,
    exceptCode,
    // 방 내용은 받지 않고 코드 목록만 받음
    listCodes: async () => {
      const res = await fetch(`${firebaseConfig.databaseURL}/${ROOT}.json?shallow=true`);
      if (!res.ok) throw new Error(`방 목록 읽기 실패 (${res.status})`);
      return Object.keys((await res.json()) || {});
    },
    readUpdatedAt: (code) => val(`${ROOT}/${code}/updatedAt`),
    readRoom: (code) => val(`${ROOT}/${code}`),
    isOccupied: async (code) => !!(await val(`auction_presence/${code}`)),
    // 지우는 순간 다시 확인: 그 사이 누가 방을 썼으면 지우지 않음
    removeIf: async (code, isOld) => {
      const r = await runTransaction(roomRef(code), (room) => {
        if (!room) return room;
        return isOld(room) ? null : undefined;
      }, { applyLocally: false });
      return r.committed;
    },
  });
}
