import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js';
import {
  getDatabase, ref, onValue, runTransaction, get, set, onDisconnect,
} from 'https://www.gstatic.com/firebasejs/12.7.0/firebase-database.js';

import { firebaseConfig } from './config.js';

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
      return room;
    } catch (e) {
      error = e;
      return; // abort
    }
  }, { applyLocally: false });
  if (error) throw error;
  return res;
}
