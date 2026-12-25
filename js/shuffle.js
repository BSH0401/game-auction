import { icon } from './icons.js';

// 경매 순서 추첨 애니메이션: 카드를 가운데에 모아 섞은 뒤, 순서대로 한 장씩 펼쳐 뒤집습니다.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rand = (a, b) => a + Math.random() * (b - a);

/**
 * @param {{name:string, nick?:string, tier?:string}[]} players 정해진 순서대로
 * @param {{onDeal?:(i:number)=>void, onDone?:()=>void}} opts
 */
export function playShuffle(players, { onDeal, onDone } = {}) {
  document.querySelector('.shuffle-overlay')?.remove();
  if (!players.length) { onDone?.(); return; }

  const ov = document.createElement('div');
  ov.className = 'shuffle-overlay';
  ov.innerHTML = `
    <div class="shuffle-box">
      <h2>경매 순서 추첨</h2>
      <div class="shuffle-grid"></div>
      <div class="shuffle-status">순서 확정! 곧 경매를 시작합니다</div>
      <div class="shuffle-hint">화면을 클릭하면 건너뜁니다</div>
    </div>`;
  document.body.appendChild(ov);

  const grid = ov.querySelector('.shuffle-grid');
  const cards = players.map((p, i) => {
    const el = document.createElement('div');
    el.className = 's-card';
    el.innerHTML = `
      <div class="s-inner">
        <div class="s-face s-back">${icon('gavel')}</div>
        <div class="s-face s-front">
          <div class="s-no">${i + 1}</div>
          <div class="s-name">${esc(p.name)}</div>
          ${p.grade ? `<div class="s-sub"><span class="tag grade g${p.grade}">${p.grade}티어</span></div>` : ''}
          ${p.nick ? `<div class="s-sub">${esc(p.nick)}</div>` : ''}
          ${p.tier ? `<div class="s-sub tier">${esc(p.tier)}</div>` : ''}
        </div>
      </div>`;
    grid.appendChild(el);
    return el;
  });

  // 각 카드가 화면 가운데로 모이려면 얼마나 움직여야 하는지 계산
  const box = ov.querySelector('.shuffle-box').getBoundingClientRect();
  const cx = box.left + box.width / 2;
  const cy = box.top + Math.min(box.height, window.innerHeight) / 2;
  const offs = cards.map((el) => {
    const r = el.getBoundingClientRect();
    return { x: cx - (r.left + r.width / 2), y: cy - (r.top + r.height / 2) };
  });
  const pile = (el, i, spread) => {
    el.style.transform = `translate(${offs[i].x + rand(-spread, spread)}px, ${offs[i].y + rand(-spread, spread)}px) rotate(${rand(-6 - spread / 4, 6 + spread / 4)}deg)`;
  };

  cards.forEach((el, i) => { el.style.transition = 'none'; pile(el, i, 2); });
  grid.getBoundingClientRect(); // 위치를 먼저 적용시키기

  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SHUFFLE_MS = reduce ? 0 : 1500;
  const STEP_MS = reduce ? 0 : Math.max(60, Math.min(180, 2600 / cards.length));
  const timers = [];
  const at = (ms, fn) => timers.push(setTimeout(fn, ms));

  // 1) 섞기: 카드 더미가 이리저리 흔들리며 겹치는 순서가 바뀜
  cards.forEach((el) => { el.style.transition = 'transform .17s ease'; });
  for (let t = 0; t < SHUFFLE_MS; t += 170) {
    at(t, () => cards.forEach((el, i) => { pile(el, i, 45); el.style.zIndex = Math.floor(rand(1, 100)); }));
  }
  at(SHUFFLE_MS, () => cards.forEach((el, i) => { pile(el, i, 2); el.style.zIndex = cards.length - i; }));

  // 2) 나눠주기: 1번부터 차례로 제자리로 날아가며 뒤집힘
  const dealStart = SHUFFLE_MS + 350;
  cards.forEach((el, i) => at(dealStart + i * STEP_MS, () => {
    el.style.transition = 'transform .55s cubic-bezier(.2,.8,.2,1)';
    el.style.transform = 'none';
    el.style.zIndex = 200 + i;
    el.classList.add('dealt');
    onDeal?.(i);
  }));

  const total = dealStart + cards.length * STEP_MS + 600;
  at(total, () => ov.classList.add('done'));
  at(total + 1800, close);

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    timers.forEach(clearTimeout);
    ov.classList.add('fade');
    setTimeout(() => ov.remove(), 300);
    onDone?.();
  }
  ov.addEventListener('click', close);
}
