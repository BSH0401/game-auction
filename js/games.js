// 게임별 기본 설정. 새 게임을 추가하려면 이 객체에 항목을 하나 더 넣으면 됩니다.
export const GAMES = {
  r6: {
    id: 'r6',
    name: '레인보우 식스 시즈',
    short: '레식',
    color: '#6ea8dc',
    teamSize: 5,
    positions: ['엔트리', '서포트', '플렉스', '앵커', '로머'],
    tiers: ['카퍼', '브론즈', '실버', '골드', '플래티넘', '에메랄드', '다이아', '챔피언'],
  },
  lol: {
    id: 'lol',
    name: '리그 오브 레전드',
    short: '롤',
    color: '#d3b673',
    teamSize: 5,
    positions: ['탑', '정글', '미드', '원딜', '서폿'],
    tiers: ['아이언', '브론즈', '실버', '골드', '플래티넘', '에메랄드', '다이아', '마스터', '그랜드마스터', '챌린저'],
  },
  val: {
    id: 'val',
    name: '발로란트',
    short: '발로',
    color: '#ff4655',
    teamSize: 5,
    positions: ['타격대', '척후대', '감시자', '전략가'],
    tiers: ['아이언', '브론즈', '실버', '골드', '플래티넘', '다이아', '초월자', '불멸', '레디언트'],
  },
  ow: {
    id: 'ow',
    name: '오버워치 2',
    short: '옵치',
    color: '#f99e1a',
    teamSize: 5,
    positions: ['탱커', '딜러', '힐러'],
    tiers: ['브론즈', '실버', '골드', '플래티넘', '다이아몬드', '마스터', '그랜드마스터', '챔피언', '상위 500위'],
  },
  dbd: {
    id: 'dbd',
    name: '데드 바이 데이라이트',
    short: '데바데',
    color: '#a9b0ab',
    teamSize: 4,
    positions: ['생존자', '살인마'],
    tiers: [], // 데바데는 티어 없음 (빈 배열이면 티어 선택칸이 숨겨짐)
  },
};

// 이 날짜만큼 아무도 쓰지 않은 방은 자동으로 삭제
export const ROOM_KEEP_DAYS = 7;

export const DEFAULT_SETTINGS = {
  mode: 'captain',   // 'captain' = 팀장 경매(팀장도 선수), 'director' = 감독 경매(감독은 안 뜀)
  startPoints: 1000, // 팀장/감독 시작 포인트
  bidTime: 15,       // 선수 1명당 기본 경매 시간(초)
  extendTime: 10,    // 입찰 시 남은 시간이 이보다 적으면 이 시간으로 연장(초)
  minIncrement: 10,  // 최소 입찰 단위
  uniqueGrade: true, // 한 팀이 같은 경매 티어(1~5) 선수를 두 번 뽑지 못하게
  reserveMin: true,  // 남은 빈자리마다 최소 입찰 단위만큼은 포인트를 남겨 두게
};
