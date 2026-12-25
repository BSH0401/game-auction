// 화면에서 쓰는 선 아이콘과 게임 카드 그림 (모두 직접 그린 SVG)
const PATHS = {
  gavel: 'M13 4l7 7-3 3-7-7zM11.5 9.5L4 17l3 3 7.5-7.5M13 21h8',
  crown: 'M4 19h16M4.5 15.5L3 6l5 4 4-6 4 6 5-4-1.5 9.5z',
  headset: 'M4 14v-2a8 8 0 0116 0v2M4 14h3v5H5a1 1 0 01-1-1zM20 14h-3v5h2a1 1 0 001-1z',
  play: 'M7 4l13 8-13 8z',
  pause: 'M8 5v14M16 5v14',
  skip: 'M5 5l10 7-10 7zM19 5v14',
  shuffle: 'M3 7h4l10 10h4M18 14l3 3-3 3M3 17h4l3-3M14 10l3-3h4M18 4l3 3-3 3',
  redo: 'M20 11a8 8 0 10-2 6M20 5v6h-6',
  assign: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21v-1a6 6 0 016-6h2a6 6 0 013 .8M18 14v7M14.5 17.5h7',
  flag: 'M5 21V4h13l-3 4.5 3 4.5H5',
  reset: 'M4 11a8 8 0 112 6M4 5v6h6',
  link: 'M10 14a4 4 0 006 .5l3-3a4 4 0 00-6-6l-1 1M14 10a4 4 0 00-6-.5l-3 3a4 4 0 006 6l1-1',
  image: 'M4 4h16v16H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  text: 'M5 6h14M5 12h14M5 18h9',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  x: 'M6 6l12 12M18 6L6 18',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',
  key: 'M8 19a4 4 0 100-8 4 4 0 000 8zM11 12l9-9M16 7l3 3',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9a2 2 0 100-4 2 2 0 000 4zM9 19a2 2 0 100-4 2 2 0 000 4z',
  ban: 'M12 21a9 9 0 100-18 9 9 0 000 18zM6 6l12 12',
  star: 'M12 3l2.7 5.8 6.3.8-4.6 4.3 1.2 6.2L12 17l-5.6 3.1 1.2-6.2L3 9.6l6.3-.8z',
  sound: 'M4 9h4l5-5v16l-5-5H4zM16.5 8.5a5 5 0 010 7M19 6a8.500 8.500 0 010 12',
  mute: 'M4 9h4l5-5v16l-5-5H4zM17 9.500l5 5M22 9.500l-5 5',
  chevron: 'M9 6l6 6-6 6',
};
export const icon = (name) => `<svg class="i" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[name] || ''}"/></svg>`;

// index.html 안의 <i data-i="이름"></i> 자리에 아이콘 넣기
export function hydrateIcons(root = document) {
  root.querySelectorAll('i[data-i]').forEach((el) => { el.outerHTML = icon(el.dataset.i); });
}

// 게임 카드 그림: a = 카드색보다 어두운 면, b = 밝은 면
const ART = {
  // 판자로 막은 창문과 뚫린 구멍
  r6: `<rect class="a" x="14" y="4" width="92" height="112" rx="4"/>
    <g class="b"><rect x="2" y="16" width="116" height="20" rx="2" transform="rotate(-5 60 26)"/>
    <rect x="2" y="50" width="116" height="20" rx="2" transform="rotate(4 60 60)"/>
    <rect x="2" y="84" width="116" height="20" rx="2" transform="rotate(-3 60 94)"/></g>
    <path class="a" d="M66 38l10 7 13-3 1 13 11 9-10 9 2 13-14-1-9 9-9-10-13 0 3-13-8-10 11-8 1-12z"/>`,
  // 세 갈래 길과 강, 양쪽 기지
  lol: `<rect class="a" x="4" y="4" width="112" height="112" rx="10"/>
    <path class="r" d="M12 26C42 38 74 78 104 98"/>
    <path class="l" d="M22 98V24H98M22 98L98 24M22 98H98V24"/>
    <circle class="b" cx="22" cy="98" r="13"/><circle class="b" cx="98" cy="24" r="13"/>`,
  // 부채처럼 펼친 칼날
  val: `<path class="a" d="M8 112L20 14l24 70z"/><path class="b" d="M44 84L20 14l40 52z"/>
    <path class="a" d="M36 112L68 6l14 78z"/><path class="b" d="M82 84L68 6l34 60z"/>
    <path class="a" d="M66 112l50-74-6 74z"/>`,
  // 방패 · 십자 · 탄환
  ow: `<path class="a" d="M60 4l48 16v36c0 30-20 50-48 60C32 106 12 86 12 56V20z"/>
    <path class="b" d="M60 4l48 16v36c0 30-20 50-48 60z" opacity=".35"/>
    <path class="b" d="M50 30h20v18h18v20H70v18H50V68H32V48h18z"/>`,
  // 쇠갈고리
  dbd: `<path class="h" d="M62 0v34c0 14 26 16 26 42a30 30 0 01-60 0"/>
    <path class="a" d="M14 84l14-34 16 30z"/><circle class="b" cx="62" cy="34" r="9"/>
    <path class="k" d="M100 6L88 32M112 14L98 44"/>`,
};
export const gameArt = (id) => `<svg class="gc-art" viewBox="0 0 120 120" aria-hidden="true">${ART[id] || ''}</svg>`;
