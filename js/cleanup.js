// 오래된 방 정리 규칙. DB 접근은 firebase.js가 넘겨줍니다.

// 방을 마지막으로 쓴 시각: updatedAt → 마지막 기록 → 만든 시각. 알 수 없으면 0
export function lastUsed(room) {
  const logs = Object.values(room.logs || {});
  return Math.max(0, ...[room.updatedAt, room.createdAt, logs.at(-1)?.t].filter(Number.isFinite));
}

const MAX_PER_SWEEP = 40; // 한 번에 살펴볼 방 수 (방이 많으면 다음 접속 때 이어서)

export async function sweepRooms({ now, keepMs, exceptCode, listCodes, readUpdatedAt, readRoom, isOccupied, removeIf }) {
  const isOld = (room) => {
    const t = lastUsed(room);
    return t > 0 && now() - t > keepMs; // 시각을 알 수 없는 방은 건드리지 않음
  };
  const codes = (await listCodes()).filter((c) => c !== exceptCode)
    .sort(() => Math.random() - 0.5).slice(0, MAX_PER_SWEEP);
  const removed = await Promise.all(codes.map(async (code) => {
    const t = await readUpdatedAt(code);
    if (Number.isFinite(t) && now() - t <= keepMs) return null;
    const room = await readRoom(code);
    if (!room || !isOld(room) || await isOccupied(code)) return null;
    return (await removeIf(code, isOld)) ? code : null;
  }));
  return removed.filter(Boolean);
}
