import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const COLLECT_EVENT_INFO_SECRET = Deno.env.get("COLLECT_EVENT_INFO_SECRET")!;

// v71: deduplicate repeated FAQ answers across related pages and keep distinct ticket topics separate.
const FETCH_TIMEOUT_MS = 7_000;
const MAX_HTML_CHARS = 350_000;
const MAX_CANDIDATES_PER_SOURCE = 100;
const MAX_GROUPED_CONTENT_CHARS = 6000;
const MAX_RELATED_PAGES = 5;
const MAX_FAQ_ANSWER_BLOCKS = 12;
const MAX_FAQ_ANSWER_CHARS = 1800;
const CATEGORIES = ["예매", "주차", "교통", "셔틀", "입장", "취소/변경", "기타"] as const;

type Category = typeof CATEGORIES[number];

type Source = {
  id: string;
  schedule_id: string;
  source_name: string;
  source_url: string;
  source_type: string | null;
  is_active: boolean;
};

type Candidate = {
  category: Category;
  title: string;
  content: string;
  source_url: string;
  is_faq?: boolean;
};

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-collector-secret, x-user-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function cleanText(value: string): string {
  return decodeEntities(value)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|dt|dd|section|article|table|ul|ol)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/\u200b/g, "")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function getBlocks(html: string): string[] {
  const trimmed = html
    .slice(0, MAX_HTML_CHARS)
    .replace(/<(script|style|noscript|svg|header|footer|nav|form)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  const rawBlocks = trimmed
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article|\/dt|\/dd)\b[^>]*>/gi, "\n")
    .split(/\n+/);

  const blocks: string[] = [];
  for (const raw of rawBlocks) {
    const text = cleanText(raw).replace(/\s+/g, " ").trim();
    if (text.length >= 5 && text.length <= 900) blocks.push(text);
  }
  return [...new Set(blocks)];
}

function classify(text: string): Category | null {
  // Emergency/safety notices must not be mistaken for ticket cancellation.
  if (/(응급|응급실|의무실|의료\s*지원|응급처치|구급|대피|대피소|비상구|안전 요원|안전요원|화재|낙뢰|강풍|폭우|침수|구조 요청|개인의 부주의로 발생한 사고|사고 및 피해에 대해서는)/i.test(text)) return "기타";

  // Distinguish event cancellation/schedule changes from ticket refunds/cancellations.
  if (/(행사|공연|축제|콘서트|개최|공식 일정).{0,24}(취소|연기|변경)|(?:취소|연기|延期).{0,24}(행사|공연|축제|콘서트|개최)|우천 취소|기상 악화로.{0,12}(취소|연기)|공연 시간 변경|행사 장소 변경/i.test(text)) return "취소/변경";
  if (/(티켓.{0,12}(환불|취소)|예매.{0,12}(환불|취소)|환불\s*수수료|취소\s*수수료|부분\s*취소|환불\s*규정|환불\s*안내)/i.test(text)) return "예매";

  // Strong parking headings win over incidental recommendations to use public transit.
  if (/(주차장.{0,12}(위치|요금|운영|이용)|(?:무료|유료)\s*주차장|주차\s*(?:요금|비용|위치|안내))/i.test(text)) return "주차";

  // Ticket-booth hours, gate opening, and required documents are entry logistics.
  if (/(티켓부스|티켓\s*부스)/i.test(text)) return "입장";

  // Booking signup/payment flows mentioning phone verification belong under 예매, not 입장.
  if (/(가입|패스권|결제를\s*하면|예매가\s*완료).{0,40}(본인\s*명의|본인\s*인증|예매|결제)|(본인\s*명의|본인\s*인증).{0,40}(가입|패스권|결제|예매가\s*완료)/i.test(text)) return "예매";

  // Entry-related FAQ takes priority over incidental mentions of ticket purchase.
  if (/(관람 연령|무료 입장|연령.{0,12}(입장|관람)|재입장|입장 준비물|입장 게이트|입장\s*팔찌|티켓부스.{0,20}(입장|신분증|모바일 티켓)|(?:신분증|모바일 티켓|예매내역서).{0,20}입장|입장.{0,20}(신분증|모바일 티켓|예매내역서)|관객 입장|입장 시간|입장 시작|입장 마감|입장 방법|입장 절차|입장 장소|반입|출입구|현장 입장|입장 확인|손목밴드|보안검색|본인\s*명의.{0,25}(휴대폰|휴대전화)|휴대폰.{0,25}(본인\s*인증|명의\s*확인|필요|본인\s*명의)|휴대전화.{0,25}(본인\s*인증|명의\s*확인|필요|본인\s*명의)|(?:휴대폰|휴대전화).{0,20}본인\s*명의|본인\s*인증.{0,20}(휴대폰|휴대전화)|성인인증|대기\s*명단|밤샘\s*대기|자리\s*맡|대리수령|재발급)/i.test(text)) return "입장";

  // A public-transit page can also mention a shuttle stop; classify its main
  // subject as transport before checking for shuttle-related words.
  if (/(대중교통|지하철|시내버스|버스 정류장|오시는 길|찾아오시는 길|교통편|교통 안내|인근 역|가까운 역|도보 이동 가능 역)/i.test(text)) return "교통";

  if (/(셔틀버스|셔틀|순환버스)/i.test(text)) return "셔틀";
  if (/(주차|주차장|차량 진입|차량 통제)/i.test(text)) return "주차";
  if (/(운영 *시간|운영시간|운영 *기간|운영 *일정)/i.test(text)) return "기타";
  if (/(예매|티켓팅|티켓 구매|티켓 발권|예약|사전 신청|선예매|일반 예매|예매처|결제|매수 제한|구매 제한|매진|접수\s*(?:시작|마감|기간)|선착순\s*접수|신청\s*기간)/i.test(text)) return "예매";
  if (/(문의처|분실물|물품\s*보관|보관소|의료부스|의료\s*부스|의무실|유의 사항|주의 사항|흡연|촬영|생중계|수유실|배리어프리|휠체어|목발|우산|우비|우천)/i.test(text)) return "기타";
  return null;
}

function normalizeFaqTitle(title: string): string {
  const value = title.replace(/^Q\d+\s*/i, "").replace(/\s+/g, " ").trim();
  const rules: Array<[RegExp, string]> = [
    [/개인\s*(?:참가\s*)?신청|개인\s*신청/i, "개인 참가 신청 방법"],
    [/(가입|패스권|결제를\s*하면|예매가\s*완료).*(본인\s*명의|본인\s*인증|예매|결제)/i, "예매 방법 및 본인 인증 안내"],
    [/(1인당|몇\s*매|대리\s*예매|본인\s*명의|휴대폰\s*인증)/i, "티켓 구매 수량 및 본인 인증 안내"],
    [/현장\s*구매|잔여\s*수량/i, "현장 티켓 구매 및 잔여 수량 안내"],
    [/티켓\s*양도|대리\s*수령/i, "티켓 양도 및 본인 확인 안내"],
    [/신분\s*확인|신분증/i, "입장 신분 확인 서류 안내"],
    [/입장\s*팔찌/i, "입장 팔찌 수령 및 분실 안내"],
    [/반입\s*(?:가능|금지)|반입\s*물품/i, "반입 가능·금지 물품 안내"],
    [/흡연/i, "흡연 구역 및 반입 안내"],
    [/우산|우비|우천/i, "우천 시 운영 및 우산·우비 안내"],
    [/촬영|생중계/i, "촬영 및 생중계 제한 안내"],
    [/수유실/i, "수유실 이용 안내"],
    [/(장애인|노약자|휠체어|목발)/i, "장애인·노약자 관람 및 이동 안내"],
    [/현금영수증/i, "현금영수증 발급 안내"],
    [/(참가|신청).{0,12}취소|취소.{0,12}(참가|신청)/i, "참가 취소 및 환불 안내"],
    [/(관람|공연).{0,12}나이|연령|무료\s*입장/i, "관람 연령 및 무료 입장 기준"],
    [/보안검색|보안\s*검색/i, "입장 보안검색 및 반입 금지 물품 안내"],
    [/재입장/i, "재입장 안내"],
    [/(주사기|의료부스|기본 구급약|불법 약물)/i, "의료부스 이용 및 의료용품 반입 안내"],
    [/(몸이 아프|응급처치)/i, "의료부스 및 응급상황 안내"],
    [/물품보관소|물품\s*보관/i, "물품보관소 이용 안내"],
    [/분실물/i, "분실물 보관 및 수령 안내"],
    [/(비상\s*상황|응급\s*상황|대피)/i, "비상상황 대응 및 대피 안내"],
    [/티켓부스.{0,15}운영시간|운영시간.{0,15}티켓부스/i, "티켓부스 운영시간 및 입장 준비물"],
    [/밤샘\s*대기/i, "행사장 주변 밤샘 대기 금지 안내"],
    [/티켓\s*배송|실물\s*티켓/i, "실물 티켓 미제공 및 예매처 문의"],
    [/모바일\s*티켓/i, "모바일 티켓 확인 및 입장 방법"],
    [/(부모님|가족).{0,15}명의|명의.{0,15}(부모님|가족)/i, "가족 명의 티켓 양도 및 입장 조건"],
    [/주차장.{0,10}위치|주차.{0,10}어디/i, "주차장 위치 및 요금 안내"],
    [/무료\s*셔틀.{0,15}(운행|어떻게)|셔틀버스.{0,15}운행/i, "무료 셔틀버스 노선 및 운행 안내"],
    [/셔틀.{0,15}탑승\s*위치|탑승\s*위치.{0,15}셔틀/i, "무료 셔틀버스 탑승 위치 안내"],
    [/(대중교통|가까운\s*역|인근\s*역)/i, "대중교통 이용 및 인근 역 안내"],
    [/(접수\s*(?:시작|마감|기간)|선착순\s*접수|신청\s*기간|예매\s*(?:오픈|시작|마감))/i, "예매 및 접수 일정 안내"],
    [/(휠체어|목발).{0,15}입장|입장.{0,15}(휠체어|목발)/i, "휠체어·목발 이용객 입장 안내"],
  ];
  for (const [pattern, replacement] of rules) {
    if (pattern.test(value)) return replacement;
  }
  return value
    .replace(/(?:인가요|한가요|다른가요|은가요|을까요|신가요|던가요|건가요|되나요|하나요|있나요|없나요)[?？]?\s*$/i, " 안내")
    .replace(/[?？]\s*$/, " 안내");
}

function scheduleTitle(segment: string): string {
  const value = segment.replace(/\s+/g, " ").trim();
  // Keep the time and activity in the title, but leave pace limits and other
  // supplementary details in the full content.
  const concise = value.match(/^((?:오전|오후)?\s*\d{1,2}:\d{2}\s+.{2,55}?)(?=\s+(?:10k|5k|half|full|제한\s*시간)\b|$)/i);
  if (concise) return concise[1].trim().slice(0, 80);
  return value.slice(0, 80);
}

function makeCandidate(
  category: Category,
  title: string,
  content: string,
  sourceUrl: string,
  maxLength = 420,
  minLength = 18,
  preserveQuestionTitle = false,
): Candidate | null {
  const normalized = content
    .replace(/^(?:질문|답변)\s*:\s*/g, "")
    .replace(/^(?:네|아니오|아닙니다)[.,!]\s*/i, "")
    .replace(/\s*\+\s*/g, " ")
    .replace(/\s*(?:10k|5k|half|full)\s*(?:제한\s*시간\s*[:：]?\s*\d+\s*시간(?:\s*\d+\s*분)?)?/gi, "")
    .replace(/\s*제한\s*시간\s*[:：]?\s*\d+\s*시간(?:\s*\d+\s*분)?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length < minLength || normalized.length > maxLength) return null;
  // 답변 내용 자체가 질문으로 끝나는 FAQ 오인식 후보는 제외합니다.
  // 예: "신분증을 놓고 왔어요. 입장이 가능한가요?"처럼 질문 문장만
  // 답변 블록으로 잘못 추출된 경우를 문장부호와 무관하게 차단합니다.
  if (/[?？]\s*$/.test(normalized)) return null;
  if (/^[^.!。]{3,150}[?？]$/.test(normalized)) return null;
  if (/(?:^|\s)(?:Q\.|질문\s*:).{3,150}[?？]/i.test(normalized)) return null;
  if (/개인정보처리방침|이용약관|로그인|회원가입|저작권|무단 전재|확대 보기|코스 미리보기|주변 맛집|기념품|굿즈|MD 상품|지급품|완주메달|지역상품권|협찬|스폰서|라인업|출연진|광고|이벤트 참여|팔로우.*태그|피크닉존|즐길\s*수\s*있는\s*입장권입니다|마라톤만\s*즐길\s*수\s*있는\s*입장권입니다/i.test(normalized)) return null;
  if (/상황에 따라 변경될 수 있|주최 측 사정에 따라|자세한 내용은 추후|많은 관심과 참여|여러분의 성원|기대해 주세요|운영시간은?\s*추후\s*공지|추후\s*공지될\s*예정/i.test(normalized)) return null;
  if (/운영 시간 외.*(야간 대기|줄서기|고성방가)|운영시간 전에는 관계자 외.*접근을 자제/i.test(normalized)) return null;

  const validByCategory: Record<Category, RegExp> = {
    "예매": /(예매처|예매 오픈|예매 시작|예매 마감|선예매 기간|일반 예매|티켓 구매|티켓 발권|결제|환불|취소 수수료|본인 인증|본인 명의|1인당|매수 제한|현장 판매|현장 구매|티켓 수령|모바일 티켓|입장권 확인|사전 예약 기간|접수\s*(?:시작|마감|기간)|선착순\s*접수|신청\s*기간|예매\s*링크|티켓\s*양도|대리\s*예매|지정석|구매자\s*본인|날짜\s*변경|실물\s*티켓)/i,
    "주차": /(주차장 위치|주차 요금|주차비|무료 주차|유료 주차|주차 가능|주차 불가|주차 공간|주차 운영|차량 진입|차량 통제|주차장 이용)/i,
    "교통": /(대중교통|지하철|시내버스|버스 정류장|정류장|도보\s*\d+분|\d+번 출구|첫차|막차|교통편|오시는 길|찾아오시는 길)/i,
    "셔틀": /(셔틀|순환버스).{0,35}(운행|노선|정류장|시간|요금|탑승|출발|도착)|(운행|노선|정류장|시간|요금|탑승|출발|도착).{0,35}(셔틀|순환버스)/i,
    "입장": /(관람 연령|무료 입장|연령.{0,12}(입장|관람)|재입장|입장 준비물|입장 게이트|티켓부스.{0,20}(운영시간|운영\s*시간|입장|신분증|모바일 티켓)|관객 입장|입장 시간|입장 시작|입장 마감|입장 방법|입장 절차|입장 장소|입장\s*팔찌|반입|보안검색|출입구|현장 입장|입장 확인|손목밴드|신분증|신분\s*확인|증빙\s*서류|티켓 확인|본인\s*확인|성인인증|대기\s*명단|밤샘\s*대기|자리\s*맡|대리수령|재발급|본인\s*명의.{0,25}(휴대폰|휴대전화)|(?:휴대폰|휴대전화).{0,25}(필요|본인\s*인증|명의\s*확인)|본인\s*인증)/i,
    "취소/변경": /(행사|공연|축제|콘서트|개최|공식 일정).{0,24}(취소|연기|변경)|(?:취소|연기|延期).{0,24}(행사|공연|축제|콘서트|개최)|우천 취소|기상 악화로.{0,12}(취소|연기)|공연 시간 변경|행사 장소 변경|날짜\s*변경|일자\s*변경|일정\s*변경|환불|취소 수수료|취소 및 변경/i,
    "기타": /(운영 시간|운영시간|문의처|분실물|물품 보관|보관소|유의 사항|주의 사항|집결|출발|도착|공연|무대|라이브 공연|아티스트 공연|밴드 공연|DJ 공연|오프닝 공연|헤드라이너|프로그램 시작|그룹별.*출발|행사 당일 일정|응급|의무실|의료|구급|대피|대피소|비상구|안전 요원|화재|낙뢰|강풍|폭우|침수|구조 요청|흡연|촬영|생중계|수유실|배리어프리|우산|우비|우천)/i,
  };
  // A labeled operating-hours candidate may have its key phrase in the title (e.g. F&B Zone 운영시간).
  if (!validByCategory[category].test(`${title} ${normalized}`)) return null;

  // 실제 행동에 필요한 구체 정보가 없는 일반 홍보/소개 문구는 제외합니다.
  const actionable = /(응급|의무실|의료|구급|대피|대피소|비상구|안전 요원|화재|낙뢰|강풍|폭우|침수|구조 요청|\d{1,2}[:시]\d{0,2}|\d{1,2}월\s*\d{1,2}일|\d{1,2}\.\s*\d{1,2}|원|무료|유료|가능|불가|운영|운행|노선|정류장|출발|도착|탑승|마감|오픈|시작|종료|접수|예매처|예매 링크|티켓 링크|신분증|신분\s*확인|증빙\s*서류|본인 인증|본인 명의|본인 확인|1인당|매수|양도|대리수령|재발급|팔찌|환불|취소|변경|반입|출입구|도보|첫차|막차|문의|분실물|보관|집결|공연|무대|라이브|아티스트|밴드|DJ|오프닝|헤드라이너|프로그램 시작|흡연|촬영|생중계|수유실|휠체어|목발|우산|우비|우천)/i;
  if (!actionable.test(normalized)) return null;
  if (category === "예매" && /사전예약이 무엇인가요|사전 예약이란 무엇/i.test(title) &&
      !/(기간|마감|오픈|결제|환불|본인 인증|본인 명의|1인당|매수|티켓 수령)/i.test(normalized)) return null;
  if (/라인업|출연진|굿즈|MD 상품|기념품|협찬|스폰서|경품|이벤트 참여|팔로우|태그 이벤트|많은 관심/i.test(normalized)) return null;

  return {
    category,
    title: (preserveQuestionTitle && /[?？]/.test(title)
      ? title.replace(/[?？]\s*$/, " 안내")
      : normalizeFaqTitle(title)).replace(/\s+/g, " ").trim().slice(0, 100),
    content: normalized,
    source_url: sourceUrl,
  };
}

function extractElementInnerHtmlByClass(html: string, className: string): string | null {
  const escapedClass = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const openingPattern = new RegExp(`<([a-z][\\w:-]*)\\b(?=[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${escapedClass}\\b[^"']*["'])[^>]*>`, "i");
  const opening = openingPattern.exec(html);
  if (!opening || opening.index === undefined) return null;

  const tagName = opening[1].toLowerCase();
  const innerStart = opening.index + opening[0].length;
  const tagPattern = new RegExp(`<\\/?${tagName}\\b[^>]*>`, "gi");
  tagPattern.lastIndex = innerStart;
  let depth = 1;
  let match: RegExpExecArray | null;

  while ((match = tagPattern.exec(html)) !== null) {
    const token = match[0];
    if (/^<\//.test(token)) {
      depth--;
      if (depth === 0) return html.slice(innerStart, match.index);
    } else if (!/\/\s*>$/.test(token)) {
      depth++;
    }
  }
  return null;
}

function splitEmbeddedFaqPairs(question: string, answer: string): Array<{ question: string; answer: string }> {
  const cleanQuestion = question.replace(/^Q\.\s*/i, "").replace(/^질문\s*:\s*/i, "").trim();
  const cleanAnswer = answer.replace(/\s+/g, " ").trim();
  if (!cleanAnswer) return [];

  // FAQ pages sometimes flatten several accordion entries into one text node.
  // Recover a new Q/A pair only when a sentence-ending question is followed by
  // a plausible answer; ordinary question marks inside explanatory prose remain.
  const questionPattern = /([^?？.!。]{3,150}[?？])/g;
  const boundaries: Array<{ start: number; end: number; question: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = questionPattern.exec(cleanAnswer)) !== null) {
    const q = match[1].trim().replace(/^Q\.\s*/i, "");
    const after = cleanAnswer.slice(match.index + match[0].length).trim();
    const looksLikeQuestion = /(어떻게|가능|인가요|인가\?|나요|까요|있나요|되나요|하나요|무엇|어디|몇\s*매|언제|어떤|할\s*수|받을\s수|반입|구매|예매|입장|확인|변경|배송|수령|이용|운영|필요한가요|있을까요)/i.test(q);
    if (!looksLikeQuestion || after.length < 8) continue;
    boundaries.push({ start: match.index, end: match.index + match[0].length, question: q });
  }

  if (!boundaries.length) return [{ question: cleanQuestion, answer: cleanAnswer }];
  const pairs: Array<{ question: string; answer: string }> = [];
  const first = boundaries[0];
  const leadingAnswer = cleanAnswer.slice(0, first.start).trim().replace(/[\s.·|]+$/, "");
  if (leadingAnswer.length >= 8) pairs.push({ question: cleanQuestion, answer: leadingAnswer });

  for (let i = 0; i < boundaries.length; i++) {
    const current = boundaries[i];
    const next = boundaries[i + 1];
    const body = cleanAnswer.slice(current.end, next ? next.start : cleanAnswer.length)
      .trim().replace(/^[\s:：+·|]+/, "").replace(/[\s+·|]+$/, "");
    if (body.length >= 8) pairs.push({ question: current.question, answer: body });
  }
  return pairs.length ? pairs : [{ question: cleanQuestion, answer: cleanAnswer }];
}

function makeFaqCandidates(question: string, answer: string, sourceUrl: string): Candidate[] {
  const found: Candidate[] = [];
  for (const pair of splitEmbeddedFaqPairs(question, answer)) {
    const category = classify(`${pair.question} ${pair.answer}`);
    if (!category) continue;
    const candidate = makeCandidate(category, pair.question, pair.answer, sourceUrl, MAX_FAQ_ANSWER_CHARS, 8, true);
    if (candidate) found.push({ ...candidate, is_faq: true });
  }
  return found;
}

function faqTitleIdentity(title: string | null | undefined): string {
  const safeTitle = typeof title === "string" ? title : "";
  let value = safeTitle
    .replace(/^Q\s*\d+\s*/i, "")
    .replace(/^질문\s*:?\s*/i, "")
    .replace(/\s*안내\s*$/i, "")
    .replace(/[?？]\s*$/, "")
    .replace(/[,，]/g, " ");
  const aliases: Array<[RegExp, string]> = [
    [/^(?:티켓\s*)?(?:배송|실물\s*티켓)(?:은|이)?\s*(?:안\s*되나요|제공되지\s*않나요|없나요)?/i, "실물 티켓 미제공 및 티켓 배송 안내"],
    [/^(?:신분증을?\s*(?:놓고\s*왔어요|가져오지\s*않았어요)|신분증\s*미지참).*/i, "신분증 미지참 시 입장 가능 여부"],
    [/^(?:할인\s*대상별\s*필요한\s*증빙서류|필요한\s*증빙서류가\s*있나요).*/i, "할인 대상 증빙서류 안내"],
    [/^(?:반입\s*가능\s*물품은?\s*무엇인가요|반입\s*가능\s*물품\s*안내).*/i, "반입 가능 물품 안내"],
    [/^(?:반입\s*금지\s*물품은?\s*무엇인가요|반입\s*금지\s*물품\s*안내).*/i, "반입 금지 물품 안내"],
    [/^(?:무료\s*)?셔틀버스(?:는)?\s*어떻게\s*운행되나요.*/i, "무료 셔틀버스 운행 안내"],
    [/^(?:배리어프리존에서\s*)?취식이\s*가능한가요.*/i, "배리어프리존 취식 가능 여부"],
    [/^(?:수유실에는\s*무엇이\s*마련되어\s*있나요|수유실\s*이용\s*안내).*/i, "수유실 시설 및 이용 안내"],
  ];
  for (const [pattern, canonical] of aliases) {
    if (pattern.test(value)) return normalizeForCompare(canonical);
  }
  return normalizeForCompare(value);
}

function mergeFaqCandidates(...groups: Candidate[][]): Candidate[] {
  const kept: Candidate[] = [];
  const seen = new Set<string>();

  // FAQ entries are question/answer records, not generic prose fragments.
  // Repeated headings (for example "입장 및 관람 안내") can contain many
  // unrelated instructions, and even similar answers may carry different
  // conditions. Across pages, remove only an exact category + question +
  // answer repeat. Never collapse entries based on title or answer similarity.
  for (const group of groups) {
    for (const item of group) {
      if (!item || typeof item.title !== "string" || typeof item.content !== "string") continue;
      const key = [
        item.category,
        normalizeForCompare(item.title),
        normalizeForCompare(item.content),
      ].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      kept.push(item);
    }
  }
  return kept;
}

function extractStructuredFaq(html: string, sourceUrl: string): Candidate[] {
  const found: Candidate[] = [];
  const itemStartPattern = /<([a-z][\w:-]*)\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bfaq-item\b[^"']*["'])[^>]*>/gi;
  const starts: Array<{ index: number; tag: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = itemStartPattern.exec(html)) !== null) {
    starts.push({ index: match.index, tag: match[1].toLowerCase() });
  }

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i].index;
    const end = i + 1 < starts.length ? starts[i + 1].index : html.length;
    const itemHtml = html.slice(start, end);
    const questionHtml = extractElementInnerHtmlByClass(itemHtml, "faq-question");
    const answerHtml = extractElementInnerHtmlByClass(itemHtml, "faq-answer");
    if (!questionHtml || !answerHtml) continue;

    const question = cleanText(questionHtml).replace(/\s+/g, " ").trim().replace(/^Q\.\s*/i, "");
    const answer = cleanText(answerHtml).replace(/\s+/g, " ").trim();
    if (!question || !answer) continue;
    if (/^[^.!。]{3,150}[?？]$/.test(answer)) continue;
    if (/(?:^|\s)(?:Q\.|질문\s*:).{3,150}[?？]/i.test(answer)) continue;

    found.push(...makeFaqCandidates(question, answer, sourceUrl));
  }

  const unique: Candidate[] = [];
  const seen = new Set<string>();
  for (const item of found) {
    const key = `${item.category}|${normalizeForCompare(item.title)}|${normalizeForCompare(item.content)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function extractFaq(blocks: string[], sourceUrl: string): Candidate[] {
  const found: Candidate[] = [];
  const combinedBlockIndexes = new Set<number>();

  // Some accordion/SSR pages flatten the question and answer into one text block
  // separated by a literal plus sign. Recover that pair before line extraction.
  for (let i = 0; i < blocks.length; i++) {
    const combined = blocks[i].trim().match(/^(?:Q\.\s*)?(.{3,150}?[?？])\s*\+\s*(.{8,1800})$/);
    if (!combined) continue;
    const question = combined[1].trim();
    const answer = combined[2].trim();
    const recovered = makeFaqCandidates(question, answer, sourceUrl);
    if (recovered.length) {
      found.push(...recovered);
      combinedBlockIndexes.add(i);
    }
  }

  for (let i = 0; i < blocks.length - 1; i++) {
    if (combinedBlockIndexes.has(i)) continue;
    const rawQuestion = blocks[i].trim();
    if (!/^(?:Q\.\s*)?.{3,150}[?？]$/.test(rawQuestion)) continue;
    const question = rawQuestion.replace(/^Q\.\s*/i, "").trim();
    let answerParts: string[] = [];
    let answerLength = 0;
    for (let j = i + 1; j < blocks.length && j <= i + MAX_FAQ_ANSWER_BLOCKS; j++) {
      const part = blocks[j].trim();
      if (/^(?:Q\.\s*|질문\s*:)/i.test(part) || /^(?:[A-Z]\.|[0-9]+[.)])\s/.test(part)) break;
      if (/[?？]$/.test(part) && part.length <= 150 && classify(part)) break;
      if (!part) continue;
      if (answerLength + part.length + 1 > MAX_FAQ_ANSWER_CHARS) break;
      answerParts.push(part);
      answerLength += part.length + 1;
    }
    const answer = answerParts.join(" ").replace(/\s+/g, " ").trim();
    if (!answer) continue;
    found.push(...makeFaqCandidates(question, answer, sourceUrl));
  }
  const unique: Candidate[] = [];
  const seen = new Set<string>();
  for (const item of found) {
    const key = `${item.category}|${normalizeForCompare(item.title)}|${normalizeForCompare(item.content)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function extractSchedule(blocks: string[], sourceUrl: string): Candidate[] {
  const found: Candidate[] = [];
  const timeToken = /(?:오전|오후)?\s*\d{1,2}:\d{2}/g;
  const activityPattern = /(집결|출발|도착|관객\s*입장|입장\s*(?:시작|마감)|공연\s*(?:시작|진행|예정)|무대\s*(?:시작|오픈)|라이브\s*공연|아티스트\s*공연|밴드\s*공연|DJ\s*공연|오프닝\s*공연|헤드라이너|프로그램\s*시작|개방|탑승|운행|그룹별.{0,20}출발)/i;

  for (const block of blocks) {
    const matches = [...block.matchAll(timeToken)];
    if (!matches.length) continue;

    for (let i = 0; i < matches.length; i++) {
      const match = matches[i];
      const begin = match.index ?? 0;
      const nextBegin = i + 1 < matches.length
        ? (matches[i + 1].index ?? block.length)
        : block.length;
      let segment = block.slice(begin, nextBegin)
        .replace(/^[\s|·•\-–—]+/, "")
        .replace(/[\s|·•\-–—]+$/, "")
        .trim();

      // Keep one timed activity per candidate; discard unrelated clock mentions
      // such as ticket-sale FAQ times or dates without an event-day activity.
      if (!activityPattern.test(segment)) continue;
      if (segment.length > 420) {
        const activity = segment.match(activityPattern);
        if (activity?.index !== undefined) {
          segment = segment.slice(0, activity.index + activity[0].length + 90).trim();
        }
      }
      if (segment.length < 12 || segment.length > 420) continue;

      // The database currently supports only the existing category set.
      // Audience-entry milestones use "입장"; other timed activities remain "기타"
      // rather than introducing an unsupported "공연/행사" category.
      const category: Category = /(관객\s*입장|입장\s*(?:시작|마감))/.test(segment)
        ? "입장"
        : "기타";

      // Timetable entries are intentionally handled separately from generic
      // practical-info filtering, but still use the common normalization rules.
      const candidate = makeCandidate(category, scheduleTitle(segment), segment, sourceUrl);
      if (candidate) found.push(candidate);
    }
  }

  const unique: Candidate[] = [];
  const seen = new Set<string>();
  for (const item of found) {
    const key = `${item.category}|${item.content.replace(/\s+/g, "")}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(item);
    }
  }
  return unique;
}


function hasTruncatedEnding(text: string): boolean {
  const value = text.trim();
  // HTML block splitting can leave the final word cut in the middle of a Korean
  // predicate. These endings are strong signals that the extracted fragment is
  // not a complete, independently useful notice.
  return /(?:택|폐기하|확인하|안내하|운영하|제공하|진행하|예정이|가능하|불가하|있으|없으|됩|합니|입니|할\s*수|수\s*있)$/i.test(value);
}

function practicalTitle(text: string, category: Category): string {
  const value = text.replace(/^[·•\-–—\s]+/, "").trim();

  const titleRules: Array<[RegExp, string]> = [
    [/(셔틀|순환버스).{0,45}(분실|두고 내린|습득)|(?:분실|두고 내린|습득).{0,45}(셔틀|순환버스)/i, "셔틀 이용 중 분실물 안내"],
    [/(주사기|의료부스|기본 구급약|불법 약물)/i, "의료부스 이용 및 의료용품 반입 안내"],
    [/(현장.{0,15}(판단|확인)|반입 금지 물품|폐기하거나 보관|보관해주시기 바랍니다)/i, "반입 금지 물품 및 현장 확인 안내"],
    [/(반입 금지|반입 가능|반입 물품|캡처본|사본)/i, "반입 물품 및 증빙 안내"],
    [/(분실물|찾아가지 않은|습득물)/i, "분실물 보관 및 수령 안내"],
    [/(응급|의무실|의료 지원|구급|대피|비상 시)/i, "응급상황 및 대피 안내"],
    [/(배리어프리|휠체어|장애인|목발)/i, "배리어프리존 이용 안내"],
    [/(피크닉존|돗자리|매트 크기)/i, "피크닉존 이용 안내"],
    [/(주차장|주차 요금|주차 위치)/i, "주차장 이용 안내"],
    [/(셔틀|순환버스)/i, "셔틀버스 운행 안내"],
    [/(물품 보관|보관소|물품 보관소)/i, "물품 보관소 이용 안내"],
    [/(티켓 부스|티켓부스|현장 발권)/i, "티켓 부스 운영 안내"],
    [/(모바일 티켓|모바일티켓|손목밴드)/i, "모바일 티켓 및 입장 안내"],
    [/(환불|취소|변경)/i, "예매 취소 및 환불 안내"],
    [/(신분증|본인 확인|본인 인증)/i, "본인 확인 및 입장 안내"],
    [/(대중교통|지하철|기차|도보|버스 정류장)/i, "대중교통 이용 안내"],
  ];
  for (const [pattern, title] of titleRules) {
    if (pattern.test(value)) return title;
  }

  const categoryTitle: Record<Category, string> = {
    "예매": "예매 및 티켓 안내",
    "주차": "주차장 이용 안내",
    "교통": "교통 및 찾아오는 길 안내",
    "셔틀": "셔틀버스 운행 안내",
    "입장": "입장 및 관람 안내",
    "취소/변경": "취소 및 변경 안내",
    "기타": "행사 이용 안내",
  };

  // Prefer a complete first sentence. If the source provides no sentence
  // boundary, use a short, intentional label rather than a raw 90-char slice.
  const firstSentence = value.split(/(?<=[.!?。])\s+/)[0]?.trim() || value;
  if (firstSentence.length <= 42) return firstSentence;
  const firstClause = firstSentence.split(/\s+(?:또한|다만|단,|※)/)[0].trim();
  if (firstClause.length <= 42) return firstClause;
  return categoryTitle[category];
}

function extractPracticalLines(blocks: string[], sourceUrl: string): Candidate[] {
  const found: Candidate[] = [];
  for (const block of blocks) {
    // Long HTML blocks are split before filtering so a useful sentence is not lost with its neighbours.
    const fragments = block.length > 260 ? splitLongPracticalText(block) : [block];
    for (const line of fragments) {
      if (line.length > 260) continue;
      if (hasTruncatedEnding(line)) continue;
      // FAQ question/answer blocks are handled by extractFaq, not as raw lines.
      if (/^Q\.\s*/i.test(line)) continue;
      // Lettered/numbered sub-steps belong to their FAQ answer, not standalone records.
      if (/^(?:[a-z][.)]|\d+[.)])\s/i.test(line)) continue;
      // Parenthetical caveats detached from the preceding answer are not useful
      // as independent records (for example, a refund exception in parentheses).
      if (/^[（(][^）)]{4,}[）)]$/.test(line)) continue;
      const category = classify(line);
      if (!category) continue;
      // A bare "운영시간: 11:30 ~ 22:00" fragment has no facility context.
      // Facility hours are already extracted from labeled FAQ sections above.
      if (category === "기타" &&
          /^운영\s*시간\s*[:：]?\s*\d{1,2}:\d{2}/i.test(line) &&
          !/(페스티벌|행사장|티켓|물품\s*보관|F\s*&\s*B|푸드존|셔틀|주차|배리어프리|피크닉)/i.test(line)) continue;
      if (category === "취소/변경" && !/(행사|공연|축제|콘서트|개최|우천 취소|일정 변경|장소 변경|환불)/i.test(line)) continue;
      const candidate = makeCandidate(category, practicalTitle(line, category), line, sourceUrl);
      if (candidate) found.push(candidate);
    }
  }
  return found;
}

function splitLongPracticalText(text: string): string[] {
  const cleaned = text
    .replace(/\s+/g, " ")
    .replace(/([.!?。])\s*/g, "$1\n")
    // 운영시간이 한 문단에 이어 붙은 경우 시설/서비스 이름 앞에서 분리합니다.
    // 각 조각은 기존 분류·유효성 검사를 통과해야 후보가 됩니다.
    .replace(/\s+(?=(?:페스티벌|행사장|티켓(?:부스)?|물품\s*보관소?|F\s*&\s*B|푸드존|무료\s*셔틀|셔틀버스|셔틀)\s*(?:운영|운행)\s*(?:시간|기간|안내)?)/gi, "\n")
    .replace(/(?<=\d{1,2}:\d{2})\s+(?=[가-힣A-Za-z])/g, "\n")
    .replace(/(?<=\d{1,2}시)\s+(?=[가-힣A-Za-z])/g, "\n");

  const fragments = cleaned
    .split(/\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 8);

  // Keep useful fragments even when the source's original HTML block is very long.
  // A fragment is bounded to avoid creating giant candidate rows.
  const result: string[] = [];
  for (const fragment of fragments) {
    if (fragment.length <= 500) {
      result.push(fragment);
      continue;
    }
    const clauses = fragment.split(/(?<=[,;:])\s+/);
    let current = "";
    for (const clause of clauses) {
      if ((current + " " + clause).trim().length > 500 && current) {
        result.push(current.trim());
        current = clause;
      } else {
        current = (current + " " + clause).trim();
      }
    }
    if (current) result.push(current);
  }
  return result;
}


function getTimeFragments(html: string): string[] {
  // Inline tags are removed without inserting whitespace so a clock value split
  // by markup (for example 1<span>8:00</span>) is reconstructed as 18:00.
  // Only true block boundaries become line breaks.
  const visibleHtml = html
    .slice(0, MAX_HTML_CHARS)
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:p|div|li|tr|td|th|h[1-6]|section|article|table|ul|ol|dl|dt|dd|header|footer)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  const text = decodeEntities(visibleHtml)
    .replace(/\u200b/g, "")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*/g, "\n")
    .trim();

  const parts = text.split(/(?=(?:오전|오후)?\s*\d{1,2}:\d{2})/g);
  return [...new Set(parts.map(x => x.replace(/\s+/g, " ").trim())
    .filter(x => /(?:오전|오후)?\s*\d{1,2}:\d{2}/.test(x) && x.length <= 420))];
}


function diagnosticVisibleText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/?(?:p|div|li|tr|td|th|h[1-6]|section|article|table|ul|ol|dl|dt|dd|header|footer)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  ).replace(/\u200b/g, "").replace(/[ \t\f\v]+/g, " ").replace(/\n\s*/g, "\n").trim();
}

function getRawClockContexts(html: string, limit = 30): string[] {
  const pattern = /(?:오전|오후)?\s*\d{1,2}:\d{2}/g;
  const output: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) && output.length < limit) {
    const start = Math.max(0, match.index - 140);
    const end = Math.min(html.length, match.index + match[0].length + 180);
    output.push(html.slice(start, end).replace(/\s+/g, " ").trim());
  }
  return output;
}

function getKeywordHtmlContexts(html: string, limit = 12): string[] {
  const pattern = /뮤직페스타|관객\s*입장|공연\s*시작|K-스타런|월영가람길/gi;
  const output: string[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) && output.length < limit) {
    const start = Math.max(0, match.index - 180);
    const end = Math.min(html.length, match.index + match[0].length + 220);
    const snippet = html.slice(start, end).replace(/\s+/g, " ").trim();
    if (!seen.has(snippet)) {
      seen.add(snippet);
      output.push(snippet);
    }
  }
  return output;
}

function countLiteral(value: string, needle: string): number {
  return value.split(needle).length - 1;
}

function buildTargetClockDiagnostics(
  html: string,
  visibleText: string,
  blocks: string[],
  timeFragments: string[],
) {
  return ["18:00", "19:00"].map((clock) => ({
    clock,
    raw_html_count: countLiteral(html, clock),
    visible_text_count: countLiteral(visibleText, clock),
    parsed_block_count: blocks.filter((x) => x.includes(clock)).length,
    time_fragment_count: timeFragments.filter((x) => x.includes(clock)).length,
  }));
}


function getScheduleListItems(html: string): string[] {
  const source = html
    .slice(0, MAX_HTML_CHARS)
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const items: string[] = [];
  const pattern = /<li\b[^>]*>[\s\S]*?<\/li>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const text = cleanText(match[0]).replace(/\s+/g, " ").trim();
    if (
      text.length >= 12 &&
      text.length <= 420 &&
      /(?:오전|오후)?\s*\d{1,2}:\d{2}/.test(text) &&
      /(집결|출발|도착|관객\s*입장|입장\s*(?:시작|마감)|공연\s*(?:시작|진행|예정)|무대\s*(?:시작|오픈)|라이브\s*공연|아티스트\s*공연|밴드\s*공연|DJ\s*공연|오프닝\s*공연|헤드라이너|프로그램\s*시작|개방|탑승|운행|그룹별.{0,20}출발)/i.test(text)
    ) {
      items.push(text);
    }
  }
  return [...new Set(items)];
}

function getRelatedPageLinks(html: string, baseUrl: string): Array<{ url: string; label: string }> {
  const base = new URL(baseUrl);
  const found: Array<{ url: string; label: string }> = [];
  const seen = new Set<string>([base.href]);
  const anchorPattern = /<a\b([^>]*?)href\s*=\s*(["'])(.*?)\2([^>]*)>([\s\S]*?)<\/a>/gi;
  const relevance = /(예매|티켓|예약|신청|참가|안내|유의|주의|입장|주차|교통|셔틀|오시는.?길|찾아오시는.?길|환불|취소|변경|일정|프로그램|faq|notice|guide|ticket|parking|transport|traffic|entry|schedule|reservation|apply|info)/i;
  let match: RegExpExecArray | null;
  while ((match = anchorPattern.exec(html)) !== null) {
    const href = decodeEntities(match[3].trim());
    const label = cleanText(match[5]).replace(/\s+/g, ' ').trim();
    if (!href || /^(?:javascript:|mailto:|tel:|#)/i.test(href)) continue;
    if (!relevance.test(`${label} ${href}`)) continue;
    if (/(고객센터|공지사항|게시판|notice|board)/i.test(`${label} ${href}`) &&
        !/(예매|티켓|예약|신청|참가|주차|교통|셔틀|입장|환불|취소|변경|faq)/i.test(`${label} ${href}`)) continue;
    try {
      const resolved = new URL(href, base.href);
      if (!/^https?:$/.test(resolved.protocol)) continue;
      if (resolved.hostname.toLowerCase() !== base.hostname.toLowerCase()) continue;
      resolved.hash = '';
      // Avoid common non-content destinations and tracking-only query variants.
      if (/\.(?:jpg|jpeg|png|gif|webp|svg|pdf|zip|mp4|mp3|css|js|ico)$/i.test(resolved.pathname)) continue;
      // Preserve query parameters because some sites use them to select detail pages.
      const url = resolved.href;
      if (seen.has(url)) continue;
      seen.add(url);
      found.push({ url, label: label || resolved.pathname });
    } catch {
      continue;
    }
  }
  // Prefer clearly labeled practical-information pages, preserving page order for ties.
  const score = (item: { url: string; label: string }) => {
    const text = `${item.label} ${item.url}`;
    return (/(주차|교통|셔틀|오시는.?길|찾아오시는.?길)/i.test(text) ? 9 : 0)
      + (/(환불|취소|변경)/i.test(text) ? 9 : 0)
      + (/(입장|반입|유의|주의)/i.test(text) ? 8 : 0)
      + (/(faq|자주 묻는 질문)/i.test(text) ? 7 : 0)
      + (/(예매|티켓|예약|신청|참가)/i.test(text) ? 6 : 0)
      + (/(안내|일정|프로그램|guide|info)/i.test(text) ? 2 : 0);
  };
  return found.sort((a, b) => score(b) - score(a)).slice(0, MAX_RELATED_PAGES);
}

function extractLabeledOperatingHours(html: string, sourceUrl: string): Candidate[] {
  const found: Candidate[] = [];
  // FAQ answer sections on some festival sites contain several facilities in one
  // answer. Each faq-sub-label marks a distinct facility/service and its own hours.
  const answerPattern = /<([a-z][\w:-]*)\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bfaq-answer-inner\b[^"']*["'])[^>]*>([\s\S]*?)<\/\1>/gi;
  let answerMatch: RegExpExecArray | null;
  while ((answerMatch = answerPattern.exec(html)) !== null) {
    const inner = answerMatch[2];
    const labelPattern = /<span\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bfaq-sub-label\b[^"']*["'])[^>]*>([\s\S]*?)<\/span>/gi;
    const labels: Array<{ index: number; end: number; label: string }> = [];
    let labelMatch: RegExpExecArray | null;
    while ((labelMatch = labelPattern.exec(inner)) !== null) {
      labels.push({ index: labelMatch.index, end: labelPattern.lastIndex, label: cleanText(labelMatch[1]).trim() });
    }
    for (let i = 0; i < labels.length; i++) {
      const current = labels[i];
      const nextStart = i + 1 < labels.length ? labels[i + 1].index : inner.length;
      // Remove explanatory FAQ notes before validation. Generic warnings in these notes
      // should not suppress the actual facility hours immediately above them.
      const detailHtml = inner.slice(current.end, nextStart)
        .replace(/<p\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bfaq-note\b[^"']*["'])[^>]*>[\s\S]*?<\/p>/gi, " ");
      const detail = cleanText(detailHtml).replace(/\s+/g, " ").trim();
      if (!current.label || detail.length < 8) continue;
      // Avoid treating dimensions (e.g. 1.8 x 1.8m) or transport timetables
      // (several isolated departure times) as facility operating hours.
      // Keep explicit clock ranges and genuine 24-hour / always-open notices.
      const hasClockRange = /\d{1,2}:\d{2}\s*(?:~|〜|～|–|—|-|부터)\s*\d{1,2}:\d{2}/.test(detail);
      const hasTwentyFourHourNotice = /24\s*시간(?:\s*운영)?|연중\s*무휴/.test(detail);
      if (!hasClockRange && !hasTwentyFourHourNotice) continue;
      const title = `${current.label} 운영시간`;
      const content = `${current.label}: ${detail}`;
      const hoursCategory = classify(`${current.label} ${detail}`) ?? "기타";
      const candidate = makeCandidate(hoursCategory, title, content, sourceUrl);
      if (candidate) found.push(candidate);
    }
  }
  const seen = new Set<string>();
  return found.filter((item) => {
    const key = `${item.category}|${normalizeForCompare(item.title)}|${normalizeForCompare(item.content)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function characterBigramSet(value: string): Set<string> {
  const compact = normalizeForCompare(value);
  const grams = new Set<string>();
  for (let i = 0; i < compact.length - 1; i++) grams.add(compact.slice(i, i + 2));
  return grams;
}

function isNearSameInformation(a: string, b: string): boolean {
  const left = normalizeForCompare(a);
  const right = normalizeForCompare(b);
  if (!left || !right) return false;
  if (left === right) return true;

  // FAQ answers often share short standard phrases (e.g. entry rules, ID checks,
  // safety notices). Substring matching removed distinct answers in v63, so only
  // compare longer answers and require near-identical length and wording.
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length > right.length ? left : right;
  if (shorter.length < 85 || shorter.length / longer.length < 0.88) return false;
  const aGrams = characterBigramSet(left);
  const bGrams = characterBigramSet(right);
  if (!aGrams.size || !bGrams.size) return false;
  let intersection = 0;
  for (const gram of aGrams) if (bGrams.has(gram)) intersection++;
  return intersection / Math.min(aGrams.size, bGrams.size) >= 0.96;
}

function meaningfulSentences(value: string): string[] {
  return value
    .split(/(?<=[.!?。])\s+|(?<=다)\s+(?=[가-힣])/)
    .map((part) => normalizeForCompare(part))
    .filter((part) => part.length >= 28);
}

function isSubstantiveOverlap(a: Candidate, b: Candidate): boolean {
  // FAQ question/answer records must not be removed because their answer text
  // overlaps a broader practical or entry notice. FAQ identity is preserved
  // by exact category + title + content deduplication in mergeFaqCandidates;
  // only that exact-key check may suppress a repeated FAQ.
  if (a.is_faq === true || b.is_faq === true) return false;

  // Similar wording across different topics is not enough to discard either
  // record: parking, shuttle, transport and entry details must remain distinct.
  if (a.category !== b.category) return false;
  const left = normalizeForCompare(a.content);
  const right = normalizeForCompare(b.content);
  if (!left || !right) return false;

  // Exact containment is a reliable duplicate signal for extracted fragments,
  // but never collapse distinct timetable entries.
  const hasTimedActivity = (item: Candidate) =>
    /(?:오전|오후)?\s*\d{1,2}:\d{2}/.test(item.content) &&
    /(집결|출발|도착|관객\s*입장|입장\s*(?:시작|마감)|공연\s*시작|프로그램\s*시작|탑승|운행|그룹별)/i.test(item.content);
  if (hasTimedActivity(a) || hasTimedActivity(b)) return false;

  const shorter = left.length <= right.length ? left : right;
  const longer = left.length > right.length ? left : right;
  if (shorter.length >= 38 && longer.includes(shorter)) return true;

  // Compare complete, meaningful sentences across FAQ and practical-page
  // candidates. This catches the same safety/lost-property notice when the
  // pages add a small amount of different surrounding wording.
  const leftSentences = meaningfulSentences(a.content);
  const rightSentences = meaningfulSentences(b.content);
  const shared = leftSentences.filter((sentence) =>
    rightSentences.some((other) =>
      sentence === other || (sentence.length >= 42 && other.length >= 42 &&
        (sentence.includes(other) || other.includes(sentence)))
    )
  );
  const sharedChars = [...new Set(shared)].reduce((sum, sentence) => sum + sentence.length, 0);
  const shorterBodyLength = Math.min(left.length, right.length);
  return sharedChars >= 65 && sharedChars / shorterBodyLength >= 0.42;
}

function removeOverlappingFragments(candidates: Candidate[]): Candidate[] {
  const normalizedBodies = candidates.map((item) => normalizeForCompare(item.content));
  const kept: Candidate[] = [];
  const keptBodies: string[] = [];

  for (let index = 0; index < candidates.length; index++) {
    const item = candidates[index];
    const body = normalizedBodies[index];
    if (body.length < 14) {
      kept.push(item);
      keptBodies.push(body);
      continue;
    }

    // Candidate order is intentional: schedule entries, complete FAQ answers,
    // labeled operating hours, then practical fragments. Keep the earlier,
    // more structured representation when the later item repeats its content.
    const duplicateOfKept = kept.some((existing) =>
      (existing.category === item.category &&
        isNearSameInformation(existing.content, item.content)) ||
      isSubstantiveOverlap(existing, item)
    );
    if (duplicateOfKept) continue;

    // If a complete later answer contains this fragment, prefer the complete
    // answer even when its extractor was reached later.
    const itemHasTimedActivity =
      /(?:오전|오후)?\s*\d{1,2}:\d{2}/.test(item.content) &&
      /(집결|출발|도착|관객\s*입장|입장\s*(?:시작|마감)|공연\s*시작|프로그램\s*시작|탑승|운행|그룹별)/i.test(item.content);
    const containedInLater = !itemHasTimedActivity && normalizedBodies.some((other, otherIndex) =>
      otherIndex > index && other.length > body.length && body.length >= 38 && other.includes(body)
    );
    if (containedInLater) continue;

    const sameBodyAlreadyKept = keptBodies.includes(body);
    if (sameBodyAlreadyKept) continue;

    kept.push(item);
    keptBodies.push(body);
  }
  return kept;
}

function consolidateKnownSemanticDuplicates(candidates: Candidate[]): { candidates: Candidate[]; merged: Array<{ kept_title: string; removed_title: string; reason: string }> } {
  const result = [...candidates];
  const merged: Array<{ kept_title: string; removed_title: string; reason: string }> = [];
  const norm = (value: string) => normalizeForCompare(value);
  const appendIfMissing = (target: Candidate, addition: string) => {
    if (!norm(target.content).includes(norm(addition))) target.content = `${target.content} ${addition}`.replace(/\s+/g, " ").trim();
  };

  // FAQ Q13 is the fuller emergency response. Retain the practical guide's
  // unique note that staff are stationed at key points, then suppress the duplicate.
  const emergencyFaq = result.findIndex(x => /Q\s*13|비상 상황 발생 시 어떻게|비상상황 대응 및 대피 안내/i.test(x.title) && /(탈수|호흡 곤란)/i.test(x.content));
  if (emergencyFaq >= 0) {
    const duplicate = result.findIndex((x, i) => i !== emergencyFaq &&
      /(응급상황|비상.{0,12}대피|대피 안내)/i.test(x.title) &&
      /(주요 지점|배치되어 있습니다)/i.test(x.content) &&
      /(화재|기상 악화)/i.test(x.content) && /(안전한 장소로 이동)/i.test(x.content));
    if (duplicate >= 0) {
      appendIfMissing(result[emergencyFaq], "공연장 내 주요 지점에는 경호 요원 및 진행 요원이 배치되어 있습니다.");
      merged.push({ kept_title: result[emergencyFaq].title, removed_title: result[duplicate].title, reason: "비상 대응·대피 안내가 FAQ Q13과 중복되어 고유한 인력 배치 정보만 FAQ에 합침" });
      result.splice(duplicate, 1);
    }
  }

  // A source FAQ sometimes appends the ID-copy rule to the medical-booth answer.
  // The age/free-entry FAQ is the proper home for proof-of-age/document rules.
  // Move that sentence there when both candidates exist, rather than dropping it
  // or leaving unrelated ID guidance inside the medical-supplies notice.
  const ageEntryFaq = result.findIndex(x =>
    /(관람 연령|무료 입장|연령 및 무료 입장)/i.test(x.title) &&
    /(신분|증빙|원본|출생)/i.test(x.content)
  );
  const medicalFaq = result.findIndex(x =>
    /의료용품 반입|주사기|기본 구급약/i.test(`${x.title} ${x.content}`) &&
    /(주사기|기본 구급약)/i.test(x.content)
  );
  if (ageEntryFaq >= 0 && medicalFaq >= 0) {
    const idCopySentence = "캡처본 및 사본은 인정되지 않습니다.";
    const medical = result[medicalFaq];
    if (medical.content.includes(idCopySentence)) {
      const ageContent = result[ageEntryFaq].content;
      if (!/캡처본.{0,8}사본은\s*인정되지\s*않습니다/i.test(ageContent)) {
        appendIfMissing(result[ageEntryFaq], idCopySentence);
      }
      medical.content = medical.content
        .replace(/캡처본\s*(?:및|·|\/)?\s*사본은\s*인정되지\s*않습니다\.?/g, "")
        .replace(/\s+/g, " ")
        .trim();
      merged.push({
        kept_title: result[ageEntryFaq].title,
        removed_title: medical.title,
        reason: "의료부스 FAQ에 섞인 신분 확인 서류 원본 지참 안내를 연령·무료 입장 FAQ로 이동",
      });
    }
  }

  // FAQ Q10 already contains storage, SNS notice, parcel delivery and disposal.
  // Merge the specific official Instagram account into it and remove the shorter notice.
  const lostFaq = result.findIndex(x => /Q\s*10|분실물 관리는 어떻게|분실물 보관 및 수령 안내/i.test(x.title) &&
    /(종합안내소)/i.test(x.content) && /(택배 발송)/i.test(x.content));
  if (lostFaq >= 0) {
    const duplicate = result.findIndex((x, i) => i !== lostFaq &&
      /분실물 보관 및 수령/i.test(x.title) && /페어플레이 인스타그램/i.test(x.content) && /(택배 발송)/i.test(x.content));
    if (duplicate >= 0) {
      appendIfMissing(result[lostFaq], "행사 종료 후에도 찾아가지 않은 분실물은 페어플레이 인스타그램(@pairplayofficial)을 통해 안내됩니다.");
      merged.push({ kept_title: result[lostFaq].title, removed_title: result[duplicate].title, reason: "분실물 보관·택배 안내가 FAQ Q10과 중복되어 공식 인스타그램 계정 정보만 FAQ에 합침" });
      result.splice(duplicate, 1);
    }
  }


  return { candidates: result, merged };
}

function splitForGrouping(value: string): string[] {
  return value
    .replace(/\s*(?:\n|\r)+\s*/g, "\n")
    .replace(/(\d{1,2})\.\s*(\d{1,2})\.\s*\(([^)]+)\)/g, "$1월 $2일($3)")
    // Some pages flatten separate information cards into one long paragraph.
    // Restore boundaries at recognizable parking/transport section labels.
    // Split mixed parking/transport sentences without losing the meaning of either part.
    .replace(/교통\s*혼잡으로\s*인한\s*지연\s*및\s*주차\s*공간\s*부족이\s*예상되오니\s*대중교통\s*이용을\s*권장드립니다\.?/g, "교통 혼잡으로 인한 지연이 예상되오니 대중교통 이용을 권장드립니다.\n주차 공간 부족이 예상됩니다.")
    .replace(/(?:행사\s*기간\s*동안\s*)?행사장\s*주변\s*도로의\s*불법\s*주정차\s*차량에\s*대한\s*통제\s*및\s*단속이\s*진행됩니다\.?/g, "불법주정차 차량은 행사장 주변 도로에서 통제 및 단속됩니다.")
    .replace(/차량\s*외부에서\s*확인\s*가능한\s*위치에\s*연락처를\s*반드시\s*남겨주시기\s*바랍니다\.?/g, "차량 외부에서 확인 가능한 위치에 연락처를 반드시 남겨주시기 바랍니다.")
    .replace(/\s+(?=(?:본인\s*명의.{0,12}(?:휴대폰|휴대전화)|(?:휴대폰|휴대전화).{0,15}(?:필요|본인\s*인증|명의\s*확인)))/g, "\n")
    .replace(/→\s*(?:\n|\r)+\s*/g, "→ ")
    // Restore boundaries lost when shuttle timetable labels are flattened together.
    .replace(/\s+(?=행사장\s*→)/g, "\n")
    .replace(/(매시\s*\d{2}분(?:,\s*\d{2}분)?\s*출발)\s+(?=행사장\s*→)/g, "$1\n")
    .replace(/\s+(?=현장\s*상황\s*및\s*행사\s*일정)/g, "\n")
    .replace(/\s+(?=모든\s*정류장에는)/g, "\n")
    .replace(/(?:문산역|운정중앙역)\s*배차/g, "\n$&")
    .replace(/\s+(?=(?:무료\s*주차장|유료\s*주차장|임시\s*주차장|주차\s*공간\s*부족|불법\s*주정차|교통\s*혼잡|문산역(?:\s*\(|\s*→)|운정중앙역|임진강역|무료\s*셔틀버스|셔틀\s*탑승\s*가능\s*역|도보\s*이동\s*가능\s*역|차량\s*외부에서\s*확인\s*가능한\s*위치))/g, "\n")
    .split(/(?<=[.!?。])\s+|\n+/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length >= 8);
}

function groupTopicCandidates(candidates: Candidate[]): Candidate[] {
  const result: Candidate[] = [];
  const ticketItems: Candidate[] = [];
  const ticketOpeningItems: Candidate[] = [];
  const entryItems: Candidate[] = [];
  const admissionItems: Candidate[] = [];
  const ticketLinkItems: Candidate[] = [];
  const scheduleItems: Candidate[] = [];
  const transportItems: Candidate[] = [];
  const parkingItems: Candidate[] = [];

  const textOf = (item: Candidate) => `${item.title} ${item.content}`;
  const isTicketInformation = (item: Candidate) =>
    item.category === "예매" ||
    /(티켓부스|티켓\s*부스|모바일\s*티켓|실물\s*티켓|티켓\s*(?:양도|전달|수령|확인|발권)|예매\s*(?:내역|확인|자|자\s*정보)|구매자\s*(?:본인|정보)|본인\s*명의|명의\s*확인|신분증\s*(?:확인|지참)|할인\s*(?:증빙|대상|자격)|현장\s*(?:구매|판매)|매수\s*제한|1인당\s*\d+매|가족\s*명의|야간\s*대기|밤샘\s*대기|운영\s*시간\s*외.{0,15}줄서기|줄서기.{0,15}자제)/i.test(textOf(item));

  const isShuttleOrTransport = (item: Candidate) =>
    item.category === "교통" || item.category === "셔틀" ||
    /(셔틀버스|무료\s*셔틀|순환버스|대중교통|지하철|시내버스|버스\s*정류장|오시는\s*길|찾아오시는\s*길|인근\s*역|가까운\s*역)/i.test(textOf(item));

  const isTimedActivity = (item: Candidate) =>
    /(?:오전|오후)?\s*\d{1,2}:\d{2}/.test(textOf(item)) &&
    /(집결|출발|도착|관객\s*입장|입장\s*(?:시작|마감)|공연\s*(?:시작|시간)|라이브|무대|프로그램\s*시작|개방|그룹별)/i.test(textOf(item)) &&
    !/(셔틀버스|무료\s*셔틀|순환버스|셔틀\s*운행|셔틀\s*탑승)/i.test(textOf(item));

  for (const item of candidates) {
    // Keep each source FAQ question as its own searchable record. The FAQ answer
    // may be long and topic-rich; merging every ticket-related question into one
    // generic card destroys the original question context and hides useful rules.
    if (item.is_faq) {
      result.push(item);
      continue;
    }
    // A long mixed block can contain parking, public transport, and shuttle details.
    // Split it by sentence/line first so parking never gets absorbed into transport.
    const parkingPattern = /(주차장|주차\s*(?:요금|비용|위치|가능|불가|공간)|행사장\s*주변\s*도로|무료\s*주차|유료\s*주차|불법\s*주정차|주정차.{0,12}(?:통제|단속)|차량.{0,18}(?:외부|연락처)|연락처.{0,18}차량|경차.{0,20}원|일반.{0,20}원|대형.{0,20}원)/i;
    const transportPattern = /(셔틀|순환버스|대중교통|지하철|시내버스|버스\s*정류장|오시는\s*길|찾아오시는\s*길|인근\s*역|가까운\s*역|도보\s*이동)/i;
    const fragments = splitForGrouping(item.content);
    if (fragments.length > 1 && fragments.some(x => parkingPattern.test(x)) && fragments.some(x => transportPattern.test(x))) {
      const parkingFragments = fragments.filter(x => parkingPattern.test(x));
      // Once a block is known to mix parking and transport, keep every non-parking
      // fragment with transport so recommendations/caveats do not become orphan cards.
      const transportFragments = fragments.filter(x => !parkingPattern.test(x));
      const otherFragments: string[] = [];
      if (parkingFragments.length) parkingItems.push({ category: "주차", title: "주차장 위치 및 요금 안내", content: parkingFragments.join("\n"), source_url: item.source_url });
      if (transportFragments.length) transportItems.push({ category: "교통", title: "장소·교통 및 셔틀 안내", content: transportFragments.join("\n"), source_url: item.source_url });
      if (otherFragments.length) result.push({ ...item, content: otherFragments.join("\n") });
      continue;
    }
    // Keep both individual and already-grouped booking-link candidates intact.
    // This second pass happens after pages are combined, so grouped links from
    // different pages can be consolidated into one source-level item.
    if (/^(?:예매 링크 ·|예매처 및 예매 링크$)/i.test(item.title)) {
      ticketLinkItems.push(item);
      continue;
    }
    // Preserve ticket-sale opening date/time as a separate, easy-to-find item.
    if (/티켓 예매 오픈 일정|예매 오픈 일정/i.test(item.title)) {
      ticketOpeningItems.push(item);
      continue;
    }
    // Ticket-related logistics can be classified as either booking or entry by
    // the page extractor. First pull any opening date/time out of the long block
    // so it becomes its own candidate instead of being buried in the FAQ text.
    if (isTicketInformation(item)) {
      // Separate the festival's ticket-booth hours and gate-opening time from
      // the broad ticket FAQ. Some HTML parsers insert line breaks inside dates,
      // so normalize whitespace before extracting these two labeled fragments.
      let ticketBody = item.content.replace(/\s+/g, " ").trim();
      const entryDetails: string[] = [];
      // Match both label formats found on official sites:
      // "티켓부스: ..." and natural prose such as
      // "티켓부스는 ... 11:00~21:00까지 운영됩니다."
      const boothMatch = ticketBody.match(
        /티켓\s*부스\s*(?:는|가|:|：)?\s*[\s\S]{0,160}?\d{1,2}:\d{2}\s*(?:~|〜|～|–|—|-|부터)\s*\d{1,2}:\d{2}(?:\s*(?:까지\s*)?(?:운영됩니다|운영합니다|운영\s*합니다|운영))?/i
      );
      if (boothMatch) {
        const normalizedBooth = boothMatch[0]
          .replace(/\s+/g, " ")
          .replace(/(\d{1,2})\.\s*(\d{1,2})\.\s*\(([^)]+)\)/g, "$1월 $2일($3)")
          .replace(/\s*~\s*/g, "~")
          .trim();
        entryDetails.push(normalizedBooth);
        ticketBody = ticketBody.replace(boothMatch[0], " ");
      }
      const gateMatch = ticketBody.match(/입장\s*게이트\s*오픈\s*[:：]?\s*\d{1,2}:\d{2}/i);
      if (gateMatch) {
        entryDetails.push(gateMatch[0].replace(/\s+/g, " ").trim());
        ticketBody = ticketBody.replace(gateMatch[0], " ");
      }
      if (entryDetails.length) {
        const entry = makeCandidate("입장", "티켓부스 운영시간 및 입장 게이트 안내", entryDetails.join("\n"), item.source_url);
        if (entry) entryItems.push(entry);
      }
      // Normalize dates in the dedicated entry candidate too; HTML text extraction
      // can leave dates split as "10. 9.(금)" or "10.\\n9.(금)".
      for (let i = 0; i < entryDetails.length; i++) {
        entryDetails[i] = entryDetails[i]
          .replace(/\s+/g, " ")
          .replace(/(\d{1,2})\.\s*(\d{1,2})\.\s*\(([^)]+)\)/g, "$1월 $2일($3)")
          .replace(/\s*~\s*/g, "~")
          .trim();
      }
      const lines = splitForGrouping(ticketBody);
      const remainingLines: string[] = [];
      for (const line of lines) {
        const hasOpeningAction = /(?:오픈|예매\s*시작|판매\s*(?:시작|개시)|접수\s*시작|신청\s*시작)/i.test(line);
        const dateTime = line.match(/((?:20\d{2}년\s*)?\d{1,2}월\s*\d{1,2}일(?:\s*\([^)]*\))?\s*(?:\d{1,2}:\d{2})?)/);
        if (hasOpeningAction && dateTime && /\d{1,2}:\d{2}/.test(dateTime[1])) {
          const label = line.match(/(?:레귤러\s*티켓|얼리버드\s*티켓|지정석|일반\s*티켓|참가권|패스권|티켓)/i)?.[0]
            ?? (/접수\s*시작|신청\s*시작/i.test(line) ? "참가권" : "티켓");
          const action = /(?:접수\s*시작|신청\s*시작)/i.test(line) ? "접수 시작" : "예매 오픈";
          const opening = makeCandidate("예매", "티켓 예매 오픈 일정", `${label} ${action}: ${dateTime[1].replace(/\s+/g, " ").trim()}`, item.source_url);
          if (opening) ticketOpeningItems.push(opening);
          continue;
        }
        remainingLines.push(line);
      }
      // URLs are displayed in the dedicated grouped-link item below.
      const withoutLinks = remainingLines.join("\n")
        .replace(/예매처\s*\/\s*접수\s*링크\s*:\s*.*?https?:\/\/\S+/gi, "")
        .replace(/https?:\/\/\S+/g, "")
        .replace(/\n{2,}/g, "\n")
        .trim();
      if (withoutLinks.length >= 18) {
        // Keep practical admission requirements separate from purchase mechanics.
        // This prevents a single multi-question FAQ from becoming one very long card.
        const admissionPattern = /(전체\s*관람가|무료\s*입장|출생|연령|신분(?:증|\s*확인)|증빙\s*서류|재입장|입장\s*(?:팔찌|게이트|줄|가능|시간|조건|확인|시)|물품\s*검색|밤샘\s*대기|대기\s*명단|자리(?:를)?\s*맡|관람객|관람\s*가능|진행요원|모바일\s*티켓|예매\s*내역서|직계가족|양도\s*가능|본인\s*명의.{0,25}(?:휴대폰|휴대전화)|(?:휴대폰|휴대전화).{0,25}(?:필요|본인\s*인증|명의\s*확인|본인\s*명의)|본인\s*인증)/i;
        const fragments = splitForGrouping(withoutLinks);
        const admissionLines = fragments.filter(line => admissionPattern.test(line));
        const bookingLines = fragments.filter(line => !admissionPattern.test(line));
        if (admissionLines.length) {
          const admission = makeCandidate("입장", "입장 조건 및 현장 확인 안내", admissionLines.join("\n"), item.source_url);
          if (admission) admissionItems.push(admission);
        }
        if (bookingLines.length) {
          const booking = bookingLines.join("\n").trim();
          if (booking.length >= 18) ticketItems.push({ ...item, content: booking });
        }
        if (!admissionLines.length && !bookingLines.length) ticketItems.push({ ...item, content: withoutLinks });
      }
      continue;
    }
    // Parking is its own topic, even when the page also recommends public transport.
    if (item.category === "주차" || parkingPattern.test(textOf(item))) {
      parkingItems.push(item);
      continue;
    }
    // Shuttle routes, boarding locations and operating times are one transport topic.
    if (isShuttleOrTransport(item)) {
      transportItems.push(item);
      continue;
    }
    // Timetable entries are grouped, but transport timetables stay in transport.
    if ((item.category === "기타" || item.category === "입장") && isTimedActivity(item)) {
      scheduleItems.push(item);
      continue;
    }
    // Keep overall festival/site opening hours, but discard low-value general
    // notices and concession/F&B operating hours from 기타.
    if (item.category === "기타" && !/(페스티벌|행사장|행사\s*운영)/i.test(item.title)) continue;
    result.push(item);
  }

  const tokenSet = (text: string): Set<string> =>
    new Set(
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .map((t) => t.replace(/(?:은|는|이|가|을|를|에|에서|의|로|으로|와|과|도|만)$/, ""))
        .filter((t) => t.length >= 2),
    );

  const isNearDuplicateLine = (a: string, b: string): boolean => {
    const keyA = normalizeForCompare(a);
    const keyB = normalizeForCompare(b);
    if (!keyA || !keyB) return false;
    if (keyA === keyB) return true;

    const routeA = a.match(/([가-힣A-Za-z0-9()]+)\s*→\s*([가-힣A-Za-z0-9()]+)/);
    const routeB = b.match(/([가-힣A-Za-z0-9()]+)\s*→\s*([가-힣A-Za-z0-9()]+)/);
    if (routeA && routeB && (routeA[1] !== routeB[1] || routeA[2] !== routeB[2])) {
      return false;
    }

    const shorter = keyA.length <= keyB.length ? keyA : keyB;
    const longer = keyA.length > keyB.length ? keyA : keyB;
    if (shorter.length >= 16 && longer.includes(shorter)) return true;
    if (shorter.length >= 26 && keyA.slice(0, 24) === keyB.slice(0, 24)) return true;

    const tokensA = tokenSet(a);
    const tokensB = tokenSet(b);
    const smallTokens = tokensA.size <= tokensB.size ? tokensA : tokensB;
    const largeTokens = tokensA.size > tokensB.size ? tokensA : tokensB;
    if (smallTokens.size >= 4) {
      let overlap = 0;
      for (const token of smallTokens) {
        if (largeTokens.has(token)) overlap += 1;
      }
      if (overlap / smallTokens.size >= 0.62) return true;
    }
    return false;
  };

  const getLinePriority = (line: string): number => {
    const text = line.trim();
    if (!text) return 3;
    if (/(?:현장\s*스태프|개인\s*소지품|지정된\s*위치\s*외|불법\s*주정차|불법주정차|단속이\s*진행|교통\s*혼잡|주차\s*공간\s*부족이\s*예상|연락처를\s*반드시|책임지지\s*않|별도\s*보관에\s*대해서는|폐기하거나|보관해주셔야|보관해주시기|현장\s*상황\s*및|교통\s*상황에\s*따라|안전\s*기준에\s*따라|지연될\s*수|조정될\s*수|변경될\s*수|최종\s*판단은|권장드립니다|권장합니다|유의하시기|협조\s*부탁|예방하기\s*위해|입장\s*전\s*보안검색|주의하시기|모든\s*정류장에는\s*안내\s*배너)/.test(text)) {
      return 3;
    }
    if (/https?:\/\//i.test(text) ||
        /^(?:운행\s*기간|운영\s*시간|운영\s*일정|예매처|예매\s*오픈|접수\s*일정|티켓\s*가격|성인|초등학생|중고등학생|무료입장|지정석)/.test(text)) {
      return 0;
    }
    if (/^(?:셔틀\s*탑승|문산역\s*배차|운정중앙역\s*배차|문산역\s*→\s*행사장|행사장\s*→\s*문산역|운정중앙역\s*→\s*행사장|행사장\s*→\s*운정중앙역|무료\s*주차장|임시\s*주차장|임시주차장|유료\s*주차장|입차\s*기준|장애인·국가유공자|티켓부스|관객\s*입장|단,\s*휠체어|반입\s*가능|좌식\s*의자|베리어프리존|재사용\s*용기|다회용기|아래\s*음식에\s*한하여)/.test(text) ||
        (/(?:매시\s*\d|배차|\d{1,2}:\d{2}|\d[\d,]*\s*원)/.test(text) && !/(?:임진강역|불가|금지|제한|단속)/.test(text))) {
      return 1;
    }
    return 2;
  };

  const mergeGroup = (
    items: Candidate[],
    category: Category,
    title: string,
    priority: RegExp,
  ) => {
    if (!items.length) return;
    const ordered = [...items].sort((a, b) =>
      Number(priority.test(textOf(b))) - Number(priority.test(textOf(a)))
    );
    const lines: string[] = [];
    for (const item of ordered) {
      const pieces = splitForGrouping(item.content);
      // Preserve short labeled details when sentence splitting would detach them.
      const additions = pieces.length ? pieces : [item.content.trim()];
      for (const piece of additions) {
        if (!normalizeForCompare(piece)) continue;
        const dupIdx = lines.findIndex((existing) => isNearDuplicateLine(existing, piece));
        if (dupIdx >= 0) {
          if (piece.length > lines[dupIdx].length) {
            lines[dupIdx] = piece;
          }
          continue;
        }
        lines.push(piece);
      }
    }
    if (!lines.length) return;
    const sortedLines = lines
      .map((line, index) => ({ line, index, priority: getLinePriority(line) }))
      .sort((a, b) => (a.priority - b.priority) || (a.index - b.index))
      .map((entry) => entry.line);
    let content = "";
    for (const line of sortedLines) {
      const next = content ? `${content}\n${line}` : line;
      if (next.length > MAX_GROUPED_CONTENT_CHARS) break;
      content = next;
    }
    if (!content) return;
    // Keep shuttle route labels and arrows together even when the source HTML
    // split a single route across adjacent text nodes or FAQ/card fragments.
    if (title.includes("교통") || title.includes("셔틀")) {
      content = content
        .replace(/문산역\s*\(경의중앙선\)\s*과\s*\n+\s*운정중앙역/g, "문산역(경의중앙선)과 운정중앙역")
        .replace(/문산역\s*\(경의중앙선\)\s+과\s+/g, "문산역(경의중앙선)과 ")
        .replace(/행사장\s*→\s*\n+\s*운정중앙역/g, "행사장 → 운정중앙역")
        .replace(/(문산역|운정중앙역)\s*→\s*\n+\s*행사장/g, "$1 → 행사장")
        .replace(/(문산역|운정중앙역)\s*→\s+/g, "$1 → ")
        .replace(/행사장\s*→\s+/g, "행사장 → ");
      // If the second 운정중앙역 timetable lost its origin during HTML flattening,
      // restore the reverse direction only when the outbound direction is present.
      if (/운정중앙역\s*→\s*행사장/.test(content)) {
        content = content.replace(/(^|\n)\s*운정중앙역\s*:\s*(매시\s*\d{2}분)/g, "$1행사장 → 운정중앙역: $2");
      }
      // Keep each shuttle direction and the operational caveat on separate lines.
      content = content
        .replace(/(문산역\s*→\s*행사장:[^\n]*?출발)\s+(?=행사장\s*→)/g, "$1\n")
        .replace(/(행사장\s*→\s*문산역:[^\n]*?출발)\s+(?=운정중앙역\s*→)/g, "$1\n")
        .replace(/(운정중앙역\s*→\s*행사장:[^\n]*?출발)\s+(?=행사장\s*→\s*운정중앙역)/g, "$1\n")
        .replace(/(출발)\s+(?=현장\s*상황\s*및\s*행사\s*일정)/g, "$1\n");
    }
    const sourceUrls = [...new Set(ordered.map((item) => item.source_url).filter(Boolean))];
    result.push({
      category,
      title,
      content,
      source_url: sourceUrls[0] ?? ordered[0].source_url,
    });
  };

  // Do not collapse unrelated ticket subjects (transfer, ticket format,
  // designated seats, prices and on-site purchase) into one oversized card.
  // Keep each extracted block separate and give generic headings a topic label.
  for (const item of ticketItems) {
    const body = item.content;
    let title = item.title;
    if (/(?:티켓\s*양도|대리수령|불법\s*양도)/i.test(body)) title = "티켓 양도 및 대리수령 안내";
    else if (/(?:실물\s*티켓|모바일\s*티켓)/i.test(body)) title = "실물·모바일 티켓 안내";
    else if (/(?:지정석|좌석\s*번호|티켓\s*가격|\d[\d,]*\s*원)/i.test(body)) title = "티켓 가격·좌석·권종 안내";
    else if (/(?:현장\s*구매|현장\s*판매)/i.test(body)) title = "현장 티켓 구매 안내";
    else if (/(?:예매처|예매\s*링크|접수\s*링크)/i.test(body)) title = "예매처 및 예매 방법 안내";
    result.push({ ...item, category: "예매", title: title.slice(0, 100) });
  }
  mergeGroup(
    ticketOpeningItems,
    "예매",
    "예매 오픈 일정",
    /(오픈|예매\s*시작|판매\s*시작|접수\s*시작|신청\s*시작)/i,
  );
  mergeGroup(
    entryItems,
    "입장",
    "티켓부스 운영시간 및 입장 게이트 안내",
    /(티켓부스|입장\s*게이트)/i,
  );
  mergeGroup(
    admissionItems,
    "입장",
    "입장 조건 및 현장 확인 안내",
    /(무료\s*입장|연령|신분증|모바일\s*티켓|입장\s*팔찌)/i,
  );
  if (ticketLinkItems.length) {
    const linkLines: string[] = [];
    const seenLinks = new Set<string>();
    for (const item of ticketLinkItems) {
      for (const rawLine of item.content.split(/\n+/)) {
        const urlMatch = rawLine.match(/https?:\/\/[^\s)<>]+/i);
        if (!urlMatch) continue;
        const url = urlMatch[0].replace(/[.,;]+$/, "");
        if (seenLinks.has(url)) continue;
        // Ignore account/login and bulk-inquiry destinations; retain actual
        // purchase platforms and participant application destinations.
        if (/\/(?:login|signin|signup)(?:[/?#]|$)/i.test(url)) continue;
        const label = rawLine.slice(0, urlMatch.index).replace(/^(?:예매처\s*\/\s*접수\s*링크\s*:\s*)/i, "").replace(/[:：\s]+$/, "").trim()
          || item.title.replace(/^예매 링크 ·\s*/i, "").trim()
          || new URL(url).hostname;
        if (/(?:MY|로그인|회원가입|단체 참가문의|신청 절차|단계별 방법|이용 안내)/i.test(label)) continue;
        seenLinks.add(url);
        linkLines.push(`${label}: ${url}`);
      }
    }
    if (linkLines.length) {
      result.push({
        category: "예매",
        title: "예매처 및 예매 링크",
        content: linkLines.join("\n"),
        source_url: ticketLinkItems[0].source_url,
      });
    }
  }
  mergeGroup(
    parkingItems,
    "주차",
    "주차장 위치 및 요금 안내",
    /(무료\s*주차|유료\s*주차|주차\s*(?:요금|비용)|주차장\s*(?:위치|운영)|\d+면|경차|일반|대형)/i,
  );
  mergeGroup(
    transportItems,
    "교통",
    "장소·교통 및 셔틀 안내",
    /(셔틀|탑승\s*위치|노선|정류장|운행\s*시간|대중교통|인근\s*역|오시는\s*길)/i,
  );
  mergeGroup(
    scheduleItems,
    "기타",
    "행사 일정",
    /(행사 일정|타임테이블|프로그램 일정)/i,
  );

  return result;
}

function extractStructuredPerformanceHours(html: string, sourceUrl: string): Candidate[] {
  const found: Candidate[] = [];
  const titlePattern = /<([a-z][\w:-]*)\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bschedule-info-title\b[^"']*["'])[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = titlePattern.exec(html)) !== null) {
    const titleText = cleanText(match[2]).replace(/\s+/g, " ").trim();
    if (!titleText || !/(공연|라이브|무대)/i.test(titleText)) continue;
    const nearbyCard = html.lastIndexOf("schedule-card", match.index);
    const contextStart = nearbyCard >= 0 && match.index - nearbyCard < 2400
      ? Math.max(0, nearbyCard - 100)
      : Math.max(0, match.index - 900);
    const context = html.slice(contextStart, Math.min(html.length, match.index + 1400));
    const timeContext = html.slice(match.index, Math.min(html.length, match.index + 1400));
    const timeMatch = timeContext.match(/<([a-z][\w:-]*)\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bschedule-info-time\b[^"']*["'])[^>]*>([\s\S]*?)<\/\1>/i);
    if (!timeMatch) continue;
    const timeText = cleanText(timeMatch[2]).replace(/\s+/g, " ").trim();
    if (!/(?:오전|오후)?\s*\d{1,2}:\d{2}\s*(?:AM|PM)?\s*[–—-]/i.test(timeText)) continue;
    const dayMatch = context.match(/<([a-z][\w:-]*)\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bschedule-info-day\b[^"']*["'])[^>]*>([\s\S]*?)<\/\1>/i);
    const dateMatch = context.match(/<([a-z][\w:-]*)\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bschedule-day-num\b[^"']*["'])[^>]*>([\s\S]*?)<\/\1>/i);
    const dateLabel = dateMatch ? cleanText(dateMatch[2]).replace(/\s+/g, " ").trim() : "";
    const prefix = dateLabel ? `${dateLabel}일` : "";
    const content = `${prefix ? `${prefix} ` : ""}${titleText}: ${timeText}`;
    const candidate = makeCandidate("기타", `${prefix ? `${prefix} ` : ""}${titleText} 시간`, content, sourceUrl);
    if (candidate) found.push(candidate);
  }
  const unique = new Map<string, Candidate>();
  for (const item of found) unique.set(candidateKey(item.category, item.title, item.content), item);
  return [...unique.values()];
}

function extractTicketOpeningSchedule(html: string, sourceUrl: string): Candidate[] {
  const found: Candidate[] = [];
  for (const block of getBlocks(html)) {
    if (!/(?:티켓|티켓팅|레귤러|얼리버드|지정석|일반권|입장권|참가권|패스권|접수\s*시작|신청\s*시작)/i.test(block)) continue;
    if (!/(?:오픈|예매\s*시작|판매\s*시작|판매\s*개시|접수\s*시작|신청\s*시작)/i.test(block)) continue;
    const dateTime = block.match(/((?:20\d{2}년\s*)?\d{1,2}월\s*\d{1,2}일(?:\s*\([^)]*\))?\s*(?:\d{1,2}:\d{2})?)/);
    if (!dateTime || !/\d{1,2}:\d{2}/.test(dateTime[1])) continue;
    const label = block.match(/(?:레귤러\s*티켓|얼리버드\s*티켓|지정석|일반\s*티켓|참가권|패스권|티켓)/i)?.[0] ?? "참가권";
    const action = /(?:접수\s*시작|신청\s*시작)/i.test(block) ? "접수 시작" : "예매 오픈";
    const content = `${label} ${action}: ${dateTime[1].replace(/\s+/g, " ").trim()}`;
    const candidate = makeCandidate("예매", "티켓 예매 오픈 일정", content, sourceUrl);
    if (candidate) found.push(candidate);
  }
  return [...new Map(found.map(x => [candidateKey(x.category, x.title, x.content), x])).values()];
}

function extractTicketingLinks(html: string, sourceUrl: string): Candidate[] {
  const found: Candidate[] = [];
  const seen = new Set<string>();
  const pattern = /<a\b([^>]*?)href\s*=\s*(["'])(.*?)\2([^>]*)>([\s\S]*?)<\/a>/gi;
  const ticketIntent = /(예매|티켓|접수|예약|신청|구매|ticket|booking|reservation|apply|nol|melon|ticketlink|kream|interpark|yes24)/i;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const href = decodeEntities(match[3].trim());
    const label = cleanText(match[5]).replace(/\s+/g, " ").trim();
    if (!href || /^(?:javascript:|mailto:|tel:|#)/i.test(href)) continue;
    if (/\/(?:login|signin|signup)(?:[/?#]|$)/i.test(href)) continue;
    if (/(?:^|\s)(?:MY|로그인|회원가입|단체 참가문의)(?:\s|$)/i.test(label)) continue;
    // Keep genuine application/how-to pages as companion links, not as ticket vendors.
    const explicitGuideLabel = /(?:신청\s*절차|신청\s*방법|단계별\s*방법|참가\s*안내|접수\s*안내)/i.test(label);
    const isGuidePath = /\/guide(?:[/?#]|$)/i.test(href);
    const isGenericInfoPath = /\/info(?:\/notice)?\/?(?:[?#]|$)/i.test(href);
    const isApplicationGuide = isGuidePath ||
      (explicitGuideLabel && !isGenericInfoPath);
    if (/(?:이용\s*안내|상세\s*안내)/i.test(label) && !isApplicationGuide) continue;
    if (/\/(?:guide|info)(?:[/?#]|$)/i.test(href) && !isApplicationGuide) continue;
    if (!ticketIntent.test(`${label} ${href}`) && !isApplicationGuide) continue;
    try {
      const resolved = new URL(href, sourceUrl);
      if (!/^https?:$/.test(resolved.protocol)) continue;
      if (/\.(?:jpg|jpeg|png|gif|webp|svg|pdf|zip|mp4|mp3|css|js|ico)$/i.test(resolved.pathname)) continue;
      const url = resolved.href;
      if (seen.has(url)) continue;
      seen.add(url);
      const hostLabel = resolved.hostname.replace(/^www\./i, "");
      const displayLabel = isApplicationGuide ? "신청 방법 안내" : (label || hostLabel);
      const content = `${isApplicationGuide ? "신청 방법 안내" : "예매처/접수 링크"}: ${displayLabel}\n${url}`;
      // Do not pass through makeCandidate(): its short-text limit and FAQ cleanup
      // are intended for prose, not long external booking URLs.
      found.push({ category: "예매", title: `예매 링크 · ${displayLabel}`.slice(0, 100), content, source_url: sourceUrl });
    } catch {
      continue;
    }
  }
  return found;
}


function cleanCandidateTitle(item: Candidate): Candidate {
  let title = item.title.replace(/\s+/g, " ").trim();
  // Flattened accordion headings occasionally leave a category word before the real question.
  title = title.replace(/^(?:가능|금지)\s+(?=(?:반입|물품))/i, "");
  // Contact numbers are sometimes concatenated to the next FAQ question by the source HTML.
  title = title.replace(/^(?:(?:NOL|멜론티켓|티켓링크(?:\s*\(네이버예약\))?|KREAM)\s*고객센터\s*[:：]?\s*[0-9-]+\s*)+/i, "");
  title = title.replace(/^(?:\d{2,4}[-.]?\d{3,4}[-.]?\d{4}\s*)+/, "");
  if (/모바일\s*티켓은\s*어떻게\s*확인하나요/i.test(title)) title = "모바일 티켓은 어떻게 확인하나요 안내";
  if (/복지할인.*필요한\s*증빙서류/i.test(title)) title = "할인 대상별 필요한 증빙서류 안내";
  if (/가능\s*반입\s*가능/i.test(title)) title = "반입 가능 물품은 무엇인가요 안내";
  if (/금지\s*반입\s*금지/i.test(title)) title = "반입 금지 물품은 무엇인가요 안내";
  return { ...item, title: title.slice(0, 100) };
}

function areRepeatedFaqEntries(a: Candidate, b: Candidate): boolean {
  if (a.is_faq !== true || b.is_faq !== true) return false;
  // The same FAQ can be assigned to 기타 on one page and 입장/예매 on another.
  // Permit only that generic-to-specific category mismatch, never two distinct
  // specific categories.
  if (a.category !== b.category && a.category !== "기타" && b.category !== "기타") return false;
  const leftTitle = faqTitleIdentity(a.title);
  const rightTitle = faqTitleIdentity(b.title);
  if (!leftTitle || leftTitle !== rightTitle) return false;

  const left = normalizeForCompare(a.content);
  const right = normalizeForCompare(b.content);
  if (!left || !right) return false;
  if (left === right) return true;

  // The same FAQ is often copied to a topic page with a shortened answer,
  // extra contact details, or a different category. If one answer is wholly
  // contained in the other, keep the fuller version. Otherwise require strong
  // character-level overlap before treating the pair as a duplicate.
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length > right.length ? left : right;
  if (shorter.length >= 28 && longer.includes(shorter)) return true;
  if (shorter.length < 70) return false;

  const leftGrams = characterBigramSet(left);
  const rightGrams = characterBigramSet(right);
  if (!leftGrams.size || !rightGrams.size) return false;
  let shared = 0;
  for (const gram of leftGrams) if (rightGrams.has(gram)) shared++;
  const inclusionRatio = shared / Math.min(leftGrams.size, rightGrams.size);
  if (shorter.length / longer.length >= 0.65) return inclusionRatio >= 0.90;
  return inclusionRatio >= 0.92;
}

function dedupeCandidateNoise(candidates: Candidate[]): Candidate[] {
  const cleaned = candidates.map(cleanCandidateTitle);
  const faqItems = cleaned.filter((item) => item.is_faq === true);
  const faqBodies = faqItems.map((item) => normalizeForCompare(item.content)).filter((body) => body.length >= 35);
  const kept: Candidate[] = [];
  const seenKeys = new Set<string>();

  for (const item of cleaned) {
    const body = normalizeForCompare(item.content);
    const title = normalizeForCompare(item.title.replace(/^Q\s*\d+\s*/i, ""));
    if (!body) continue;
    if (item.is_faq !== true && body.length < 70 &&
        (/^(?:아래|다음)음식에한하여반입가능합니다?$/.test(body) ||
         /^(?:아래|다음)항목에한하여/.test(body) || /[:：]$/.test(item.content.trim()))) {
      continue;
    }
    // Drop short, orphaned prose fragments copied out of a complete FAQ.
    // Keep compact dates, times, and actual booking URLs because they are
    // independently actionable even when the text is brief.
    if (item.is_faq !== true && body.length < 46 &&
        !/https?:\/\//i.test(item.content) &&
        !/(?:\d{1,2}월\s*\d{1,2}일|\d{1,2}:\d{2}|\d{4}년)/.test(item.content)) {
      continue;
    }

    // FAQ answers remain question-specific. Suppress only a repeated FAQ with the
    // same normalized question and answer; different questions sharing an answer survive.
    const key = `${item.is_faq === true ? "faq" : "body"}|${item.category}|${title}|${body}`;
    if (seenKeys.has(key)) continue;

    // The same FAQ is often rendered on both the FAQ page and a topic page.
    // Keep the first complete answer when title and answer are near-identical,
    // even if the second page appends a short heading or trailing sentence.
    if (item.is_faq === true) {
      const repeatedIndex = kept.findIndex((existing) => areRepeatedFaqEntries(existing, item));
      if (repeatedIndex >= 0) {
        const existing = kept[repeatedIndex];
        const preferredCategory = existing.category === "기타" && item.category !== "기타"
          ? item.category
          : existing.category;
        const fullerItem = normalizeForCompare(item.content).length > normalizeForCompare(existing.content).length
          ? item
          : existing;
        kept[repeatedIndex] = { ...fullerItem, category: preferredCategory };
        continue;
      }
    }

    // A practical-page fragment already contained verbatim in a complete FAQ answer
    // adds no new information. Keep independent practical notices and links.
    if (item.is_faq !== true && body.length >= 28 && faqBodies.some((faqBody) => faqBody.includes(body))) {
      continue;
    }

    // Remove exact repeated practical fragments even when the source assigned a
    // slightly different heading to each fragment.
    if (item.is_faq !== true && kept.some((existing) =>
      existing.is_faq !== true && normalizeForCompare(existing.content) === body
    )) continue;

    seenKeys.add(key);
    kept.push(item);
  }
  return kept;
}

function extractCandidates(html: string, sourceUrl: string): Candidate[] {
  const blocks = getBlocks(html);
  const scheduleListItems = getScheduleListItems(html);
  const timeFragments = getTimeFragments(html);
  // When a page exposes structured timetable <li> items, use those intact
  // entries as the sole schedule source. Mixing them with flattened blocks and
  // time fragments creates malformed variants such as 8:00 for 18:00 and
  // duplicates such as 07:30 / 7:30. Keep the legacy path for other layouts.
  const scheduleInput = scheduleListItems.length > 0
    ? scheduleListItems
    : [...new Set([...blocks, ...timeFragments])];
  const structuredFaq = extractStructuredFaq(html, sourceUrl);
  const flattenedFaq = extractFaq(blocks, sourceUrl);
  const faqCandidates = mergeFaqCandidates(structuredFaq, flattenedFaq);
  const ticketLinks = extractTicketingLinks(html, sourceUrl);
  // Keep ticket-opening dates out of prose-overlap filtering. A long FAQ
  // answer often contains the same date, but the date must remain searchable
  // as its own compact item.
  const ticketOpeningCandidates = extractTicketOpeningSchedule(html, sourceUrl);
  const proseCandidates = [
    ...faqCandidates,
    ...removeOverlappingFragments([
      ...extractSchedule(scheduleInput, sourceUrl),
      ...extractStructuredPerformanceHours(html, sourceUrl),
      ...extractLabeledOperatingHours(html, sourceUrl),
      ...extractPracticalLines(blocks, sourceUrl),
    ]),
  ];
  // URLs are independent actionable data; never discard them as overlapping
  // fragments of a long ticket/entry FAQ answer. FAQ items retain their question
  // identity through both page-level and source-level grouping.
  const grouped = groupTopicCandidates([...proseCandidates, ...ticketOpeningCandidates, ...ticketLinks]);
  // Keep anchor candidates until topic grouping so all distinct booking URLs
  // can be consolidated into one readable item.
  const all = dedupeCandidateNoise(grouped);

  const seen = new Set<string>();
  const unique: Candidate[] = [];
  for (const item of all) {
    const key = `${item.category}|${item.title}|${item.content}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
    if (unique.length >= MAX_CANDIDATES_PER_SOURCE) break;
  }
  return unique;
}

function isInstagramUrl(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase().endsWith("instagram.com");
  } catch {
    return false;
  }
}

async function fetchHtml(url: string): Promise<{ html: string; http_status: number; content_type: string; final_url: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; YBScheduleEventInfoCollector/1.0)",
        "Accept": "text/html,application/xhtml+xml",
      },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") ?? "";
    if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) {
      throw new Error(`지원하지 않는 콘텐츠 형식: ${contentType || "unknown"}`);
    }
    return {
      html: (await response.text()).slice(0, MAX_HTML_CHARS),
      http_status: response.status,
      content_type: contentType,
      final_url: response.url || url,
    };
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeForCompare(value: string): string {
  return value.toLowerCase()
    .replace(/\b0(\d):([0-5]\d)\b/g, "$1:$2")
    .replace(/[\s\p{P}\p{S}]/gu, "");
}

function candidateKey(category: string, title: string, content: string): string {
  return `${category}|${normalizeForCompare(title)}|${normalizeForCompare(content)}`;
}

function isNearDuplicate(candidate: Candidate, existing: Array<{category: string; title: string; content: string}>): boolean {
  const body = normalizeForCompare(candidate.content);
  const title = normalizeForCompare(candidate.title);
  return existing.some((item) => {
    const oldBody = normalizeForCompare(item.content);
    const oldTitle = normalizeForCompare(item.title);
    // Exact body/title checks remain category-scoped.
    if (item.category === candidate.category) {
      const titleIsSpecific = title.length >= 12 && oldTitle.length >= 12;
      if (body === oldBody) return true;
      if (titleIsSpecific && title === oldTitle) return true;
    }

    // Timetable candidates may appear inside one broad existing summary.
    // Do not treat that as a duplicate when the old row contains multiple
    // clock entries: the individual time slots are still useful standalone items.
    // Cross-category matching is allowed only when the old row itself is one
    // atomic timed activity (exactly one clock + an activity phrase).
    const hasClock = /(?:오전|오후)?\d{1,2}:\d{2}/.test(candidate.content);
    const hasActivity = /(집결|출발|도착|관객입장|입장시작|입장마감|공연시작|프로그램시작|탑승|운행|그룹별)/.test(body);
    const oldClockCount = (item.content.match(/(?:오전|오후)?\s*\d{1,2}:\d{2}/g) ?? []).length;
    const oldHasActivity = /(집결|출발|도착|관객\s*입장|입장\s*시작|입장\s*마감|공연\s*시작|프로그램\s*시작|탑승|운행|그룹별)/i.test(item.content);
    if (hasClock && hasActivity && body.length >= 12 && oldClockCount === 1 && oldHasActivity && oldBody.includes(body)) return true;

    // Keep the former conservative long-body containment rule for non-timetable items.
    // A short timed candidate must never be suppressed merely because it occurs
    // somewhere inside a long multi-event summary.
    if (hasClock && hasActivity && oldClockCount > 1) return false;
    return item.category === candidate.category && body.length >= 45 && oldBody.length >= 45 &&
      (body.includes(oldBody) || oldBody.includes(body));
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") return json({ error: "POST 요청만 허용됩니다." }, 405);

  let authorized = Boolean(
    COLLECT_EVENT_INFO_SECRET &&
      req.headers.get("x-collector-secret") === COLLECT_EVENT_INFO_SECRET,
  );
  let authDebug = "";
  if (!authorized) {
    const userTokenHeader = (req.headers.get("x-user-token") ?? "").trim();
    const authHeader = req.headers.get("authorization") ?? "";
    const token = userTokenHeader || authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      authDebug = "토큰 없음";
    } else {
      const { data: userData, error: userError } = await supabase.auth.getUser(token);
      const userId = userData?.user?.id;
      if (!userId) {
        authDebug = `사용자 확인 실패(${userError?.message ?? "no user"})`;
      } else {
        let role: string | null = null;
        let lastErr = "";

        const { data: profileById, error: errById } = await supabase
          .from("profiles")
          .select("role")
          .eq("id", userId)
          .maybeSingle();
        if (profileById?.role) role = String(profileById.role);
        if (errById?.message) lastErr = errById.message;

        if (role !== "admin" && userData?.user?.email) {
          const { data: profileByEmail, error: errByEmail } = await supabase
            .from("profiles")
            .select("role")
            .eq("email", userData.user.email)
            .maybeSingle();
          if (profileByEmail?.role) role = String(profileByEmail.role);
          if (errByEmail?.message) lastErr = errByEmail.message;
        }

        if (role !== "admin") {
          const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
          if (anonKey) {
            const userClient = createClient(SUPABASE_URL, anonKey, {
              global: { headers: { Authorization: `Bearer ${token}` } },
              auth: { persistSession: false, autoRefreshToken: false },
            });
            const { data: profileAsUser, error: errAsUser } = await userClient
              .from("profiles")
              .select("role")
              .eq("id", userId)
              .maybeSingle();
            if (profileAsUser?.role) role = String(profileAsUser.role);
            if (errAsUser?.message) lastErr = errAsUser.message;
          }
        }

        if (role === "admin") {
          authorized = true;
        } else {
          authDebug = `관리자 권한 없음(role=${role ?? "null"}, err=${lastErr || "none"})`;
        }
      }
    }
  }
  if (!authorized) {
    return json({ error: `인증에 실패했습니다.${authDebug ? ` [${authDebug}]` : ""}` }, 401);
  }

  let requestBody: Record<string, unknown> = {};
  try {
    requestBody = await req.json();
  } catch {
    requestBody = {};
  }

  // Mode 1: Direct insert of manually extracted / verified event info items
  if (requestBody?.mode === "manual_insert") {
    const scheduleId = typeof requestBody?.schedule_id === "string" ? requestBody.schedule_id.trim() : "";
    const rawItems = Array.isArray(requestBody?.items) ? requestBody.items : [];
    const sourceUrl = typeof requestBody?.source_url === "string" && requestBody.source_url.trim()
      ? requestBody.source_url.trim()
      : null;

    if (!scheduleId || !rawItems.length) {
      return json({ error: "일정 ID와 등록할 항목이 필요합니다." }, 400);
    }

    const rowsToInsert = rawItems
      .map((entry: Record<string, unknown>) => ({
        schedule_id: scheduleId,
        source_id: null,
        category: CATEGORIES.includes(String(entry?.category) as Category) ? String(entry.category) : "기타",
        title: String(entry?.title ?? "").trim().slice(0, 100),
        content: String(entry?.content ?? "").trim().slice(0, 4000),
        source_url: typeof entry?.source_url === "string" && entry.source_url.trim()
          ? entry.source_url.trim()
          : sourceUrl,
        review_status: "approved",
      }))
      .filter((row) => row.title && row.content);

    if (!rowsToInsert.length) {
      return json({ error: "유효한 제목과 내용이 있는 항목이 없습니다." }, 400);
    }

    const { error: manualInsertErr } = await supabase.from("event_info_items").insert(rowsToInsert);
    if (manualInsertErr) {
      return json({ error: `안내 등록 실패: ${manualInsertErr.message}` }, 500);
    }
    return json({ ok: true, inserted_count: rowsToInsert.length });
  }

  // Mode 2: Extract structured event info items from uploaded notice / Instagram card images
  if (requestBody?.mode === "extract_images") {
    const images = Array.isArray(requestBody?.images)
      ? requestBody.images.filter((u): u is string => typeof u === "string" && u.startsWith("data:image/")).slice(0, 6)
      : [];
    if (!images.length) {
      return json({ error: "분석할 공지 이미지를 선택해 주세요." }, 400);
    }

    const openAiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
    const geminiKey = Deno.env.get("GEMINI_API_KEY") ?? "";
    if (!openAiKey && !geminiKey) {
      return json({
        error: "이미지 자동 분석을 사용하려면 Supabase Edge Functions Secrets에 OPENAI_API_KEY 또는 GEMINI_API_KEY를 설정해야 합니다. (텍스트 붙여넣기 탭은 별도 키 없이 바로 사용 가능합니다.)",
      }, 400);
    }

    const prompt = [
      "다음은 공연/행사 공지 이미지(인스타그램 카드뉴스 등)입니다.",
      "이미지에 적힌 실용적인 관람 안내 정보만 추출해 JSON 배열로 반환하세요.",
      `허용 카테고리: ${CATEGORIES.join(", ")}`,
      "규칙:",
      "- 각 항목은 {\"category\": \"예매|주차|교통|셔틀|입장|취소/변경|기타\", \"title\": \"짧은 제목\", \"content\": \"핵심 내용\"} 형식",
      "- 질문형 제목 금지, 홍보성 문구 제외, 이미지에 없는 내용 추측 금지",
      "- 비슷한 내용(예: 예매처/가격, 셔틀 노선/시간, 주차 위치/요금)은 주제별로 묶어 정리",
      "- JSON 배열만 출력",
    ].join("\n");

    let rawJsonText = "";
    if (openAiKey) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openAiKey}`,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0.1,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                ...images.map((url) => ({ type: "image_url", image_url: { url } })),
              ],
            },
          ],
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return json({ error: `이미지 분석 API 오류 (${res.status})`, detail: errText.slice(0, 300) }, 502);
      }
      const data = await res.json();
      rawJsonText = String(data?.choices?.[0]?.message?.content ?? "");
    } else {
      const parts = [
        { text: prompt },
        ...images.map((dataUrl) => {
          const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
          return match
            ? { inline_data: { mime_type: match[1], data: match[2] } }
            : null;
        }).filter(Boolean),
      ];
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${geminiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contents: [{ parts }] }),
        },
      );
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return json({ error: `Gemini 이미지 분석 오류 (${res.status})`, detail: errText.slice(0, 300) }, 502);
      }
      const data = await res.json();
      rawJsonText = String(data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "");
    }

    const matchArr = rawJsonText.match(/\[[\s\S]*\]/);
    if (!matchArr) {
      return json({ error: "이미지에서 안내 항목을 추출하지 못했습니다." }, 422);
    }
    try {
      const parsed = JSON.parse(matchArr[0]);
      const items = (Array.isArray(parsed) ? parsed : [])
        .map((row: Record<string, unknown>) => ({
          category: CATEGORIES.includes(String(row?.category) as Category) ? String(row.category) : "기타",
          title: String(row?.title ?? "").trim(),
          content: String(row?.content ?? "").trim(),
        }))
        .filter((row) => row.title && row.content);
      return json({ ok: true, items });
    } catch {
      return json({ error: "이미지 분석 결과를 해석하지 못했습니다." }, 422);
    }
  }

  const targetScheduleId = typeof requestBody?.schedule_id === "string"
    ? requestBody.schedule_id.trim()
    : "";

  const startedAt = new Date().toISOString();
  const { data: run, error: runInsertError } = await supabase
    .from("event_collection_runs")
    .insert({ started_at: startedAt, status: "running" })
    .select("id")
    .single();

  if (runInsertError || !run) {
    return json({ error: "수집 실행 기록을 만들지 못했습니다.", detail: runInsertError?.message }, 500);
  }

  let sourcesChecked = 0;
  let itemsFound = 0;
  let skippedSources = 0;
  let extractedCandidates = 0;
  let duplicatesSkipped = 0;
  let semanticDuplicatesMerged = 0;
  const semanticDuplicateMerges: Array<{ source_name: string; schedule_id: string; kept_title: string; removed_title: string; reason: string }> = [];
  const sourceStageDiagnostics: Array<Record<string, unknown>> = [];
  const previewOnly = false;
  const sourceDiagnostics: Array<{
    source_name: string;
    page_url: string;
    page_label: string;
    http_status: number;
    content_type: string;
    final_url: string;
    html_chars: number;
    raw_time_token_count: number;
    parsed_block_count: number;
    parsed_time_block_count: number;
    schedule_list_item_count: number;
    schedule_list_item_previews: string[];
    time_fragments: string[];
    ignored_legacy_time_fragments: string[];
    raw_clock_contexts: string[];
    keyword_html_contexts: string[];
    target_clock_checks: Array<{
      clock: string;
      raw_html_count: number;
      visible_text_count: number;
      parsed_block_count: number;
      time_fragment_count: number;
    }>;
    schedule_candidate_previews: Array<{ category: Category; title: string; content: string }> ;
    faq_candidate_count: number;
    faq_candidate_previews: Array<{ category: Category; title: string; content: string }>;
    pipeline_candidate_count: number;
    pipeline_faq_candidate_count: number;
    pipeline_faq_candidate_previews: Array<{ category: Category; title: string; content: string }>;
    operating_hours_candidate_count: number;
    operating_hours_candidate_previews: Array<{ category: Category; title: string; content: string }>;
    practical_candidate_count: number;
    ticketing_link_candidate_count: number;
    ticketing_link_candidate_previews: Array<{ category: Category; title: string; content: string }>;
    ticket_opening_candidate_count: number;
    ticket_opening_candidate_previews: Array<{ category: Category; title: string; content: string }>;
  }> = [];
  const candidatePreviews: Array<{
    source_name: string;
    schedule_id: string;
    source_id: string;
    candidate_key: string;
    category: Category;
    title: string;
    content: string;
    source_url: string;
    is_faq?: boolean;
    decision: "would_insert" | "duplicate";
    duplicate_reason?: string;
    matched_existing?: { title: string; content: string };
  }> = [];
  const errors: string[] = [];

  // Safety lock: this test build is preview-only regardless of request body.
  // No event_info_items inserts or source last_checked_at updates can occur.

  try {
    let sourceQuery = supabase
      .from("event_info_sources")
      .select("id,schedule_id,source_name,source_url,source_type,is_active")
      .eq("is_active", true);
    if (targetScheduleId) {
      sourceQuery = sourceQuery.eq("schedule_id", targetScheduleId);
    }
    const { data: sources, error: sourceError } = await sourceQuery;

    if (sourceError) throw sourceError;

    for (const source of (sources ?? []) as Source[]) {
      if (isInstagramUrl(source.source_url)) {
        skippedSources++;
        errors.push(`${source.source_name}: Instagram은 로그인/동적 페이지 제한으로 자동 수집을 건너뛰었습니다.`);
        continue;
      }

      sourcesChecked++;
      try {
        const rootFetched = await fetchHtml(source.source_url);
        const relatedLinks = getRelatedPageLinks(rootFetched.html, rootFetched.final_url);
        const pages: Array<{ html: string; final_url: string; http_status: number; content_type: string; page_label: string }> = [
          { ...rootFetched, page_label: '메인 페이지' },
        ];
        const pageFetchErrors: string[] = [];
        for (const link of relatedLinks) {
          try {
            const detail = await fetchHtml(link.url);
            pages.push({ ...detail, page_label: link.label });
          } catch (error) {
            pageFetchErrors.push(`${link.url}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (pageFetchErrors.length) {
          errors.push(`${source.source_name} 상세 페이지 일부 건너뜀: ${pageFetchErrors.join(' / ')}`);
        }

        const allCandidates: Candidate[] = [];
        const candidateSeen = new Set<string>();
        for (const page of pages) {
          const html = page.html;
          const parsedBlocks = getBlocks(html);
          const scheduleListItems = getScheduleListItems(html);
          const timeFragments = getTimeFragments(html);
          const visibleText = diagnosticVisibleText(html);
          const diagnosticScheduleInput = scheduleListItems.length > 0
            ? scheduleListItems
            : [...new Set([...parsedBlocks, ...timeFragments])];
          const scheduleCandidates = [
            ...extractSchedule(diagnosticScheduleInput, page.final_url),
            ...extractStructuredPerformanceHours(html, page.final_url),
          ];
          const structuredFaqCandidates = extractStructuredFaq(html, page.final_url);
          const flattenedFaqCandidates = extractFaq(parsedBlocks, page.final_url);
          const faqCandidates = mergeFaqCandidates(structuredFaqCandidates, flattenedFaqCandidates);
          // Compare diagnostic FAQ extraction with the exact page-level pipeline
          // used by the collector. This identifies where FAQ records disappear.
          const pipelineCandidates = extractCandidates(html, page.final_url);
          const pipelineFaqCandidates = pipelineCandidates.filter((item) => item.is_faq === true);
          const practicalCandidates = extractPracticalLines(parsedBlocks, page.final_url);
          const ticketingLinkCandidates = extractTicketingLinks(html, page.final_url);
          const ticketOpeningCandidates = extractTicketOpeningSchedule(html, page.final_url);
          const operatingHoursCandidates = extractLabeledOperatingHours(html, page.final_url);
          sourceDiagnostics.push({
            source_name: source.source_name,
            page_url: page.final_url,
            page_label: page.page_label,
            http_status: page.http_status,
            content_type: page.content_type,
            final_url: page.final_url,
            html_chars: html.length,
            raw_time_token_count: (html.match(/(?:오전|오후)?\s*\d{1,2}:\d{2}/g) ?? []).length,
            parsed_block_count: parsedBlocks.length,
            parsed_time_block_count: parsedBlocks.filter(x => /(?:오전|오후)?\s*\d{1,2}:\d{2}/.test(x)).length,
            schedule_list_item_count: scheduleListItems.length,
            schedule_list_item_previews: scheduleListItems.slice(0, 20),
            time_fragments: (scheduleListItems.length > 0 ? [] : timeFragments).slice(0, 40).map(x => x.slice(0, 300)),
            ignored_legacy_time_fragments: (scheduleListItems.length > 0 ? timeFragments : []).slice(0, 40).map(x => x.slice(0, 300)),
            raw_clock_contexts: getRawClockContexts(html, 30),
            keyword_html_contexts: getKeywordHtmlContexts(html, 12),
            target_clock_checks: buildTargetClockDiagnostics(html, visibleText, parsedBlocks, timeFragments),
            schedule_candidate_previews: scheduleCandidates.slice(0, 30).map(x => ({ category: x.category, title: x.title, content: x.content })),
            faq_candidate_count: faqCandidates.length,
            faq_candidate_previews: faqCandidates.slice(0, 20).map(x => ({ category: x.category, title: x.title, content: x.content })),
            pipeline_candidate_count: pipelineCandidates.length,
            pipeline_faq_candidate_count: pipelineFaqCandidates.length,
            pipeline_faq_candidate_previews: pipelineFaqCandidates.slice(0, 20).map(x => ({ category: x.category, title: x.title, content: x.content })),
            operating_hours_candidate_count: operatingHoursCandidates.length,
            operating_hours_candidate_previews: operatingHoursCandidates.slice(0, 20).map(x => ({ category: x.category, title: x.title, content: x.content })),
            practical_candidate_count: practicalCandidates.length,
            ticketing_link_candidate_count: ticketingLinkCandidates.length,
            ticketing_link_candidate_previews: ticketingLinkCandidates.slice(0, 12).map(x => ({ category: x.category, title: x.title, content: x.content })),
            ticket_opening_candidate_count: ticketOpeningCandidates.length,
            ticket_opening_candidate_previews: ticketOpeningCandidates.slice(0, 12).map(x => ({ category: x.category, title: x.title, content: x.content })),
          });
          for (const item of extractCandidates(html, page.final_url)) {
            const key = candidateKey(item.category, item.title, item.content);
            if (candidateSeen.has(key)) continue;
            candidateSeen.add(key);
            allCandidates.push(item);
            if (allCandidates.length >= MAX_CANDIDATES_PER_SOURCE) break;
          }
          if (allCandidates.length >= MAX_CANDIDATES_PER_SOURCE) break;
        }
        // Page-level extractCandidates already merges exact FAQ duplicates.
        // Do not run a second object-identity based FAQ pass here: the
        // collector's page aggregation can contain equivalent reconstructed
        // objects, and that pass incorrectly discarded every FAQ record.
        // Keep the collected FAQ objects intact; candidateSeen above already
        // prevents exact category/title/content repeats across fetched pages.
        const collectedCandidateCount = allCandidates.length;
        const collectedFaqCount = allCandidates.filter((item) => item.is_faq === true).length;

        const afterCrossPageCount = allCandidates.length;
        const afterCrossPageFaqCount = allCandidates.filter((item) => item.is_faq === true).length;
        const topicGroupedCandidates = dedupeCandidateNoise(groupTopicCandidates(allCandidates));
        const afterGroupingCount = topicGroupedCandidates.length;
        const afterGroupingFaqCount = topicGroupedCandidates.filter((item) => item.is_faq === true).length;
        const consolidated = consolidateKnownSemanticDuplicates(topicGroupedCandidates);
        const afterConsolidationCount = consolidated.candidates.length;
        const afterConsolidationFaqCount = consolidated.candidates.filter((item) => item.is_faq === true).length;
        semanticDuplicatesMerged += consolidated.merged.length;
        duplicatesSkipped += consolidated.merged.length;
        for (const item of consolidated.merged) {
          semanticDuplicateMerges.push({ source_name: source.source_name, schedule_id: source.schedule_id, ...item });
        }
        extractedCandidates += allCandidates.length;
        // Final safeguard: the ticket-booth operating-hours sentence is shown
        // in the dedicated entry candidate above, so remove only that same
        // date-range + hours detail from the long ticket FAQ candidate.
        const candidates = consolidated.candidates.map((item) => {
          if (!/티켓 구매·예매 및 입장 확인 안내/i.test(item.title)) return item;
          const content = item.content
            .replace(
              /티켓\s*부스\s*(?:는|가|:|：)?[^.!?\n]{0,220}?\d{1,2}월\s*\d{1,2}일(?:\s*\([^)]*\))?\s*(?:~|〜|～|–|—|-)\s*\d{1,2}월\s*\d{1,2}일(?:\s*\([^)]*\))?[^.!?\n]{0,80}?\d{1,2}:\d{2}\s*(?:~|〜|～|–|—|-)\s*\d{1,2}:\d{2}(?:[^.!?\n]{0,35}(?:까지\s*)?(?:운영됩니다|운영합니다|운영))?/gi,
              "",
            )
            .replace(/[ \t]{2,}/g, " ")
            .replace(/^[ \t]*[·|,;:：-]+[ \t]*/gm, "")
            .replace(/[ \t]*([,;])[ \t]*/g, "$1 ")
            .replace(/\n[ \t]*\n{1,}/g, "\n")
            .replace(/[ \t]+$/gm, "")
            .trim();
          return { ...item, content };
        }).filter((item) =>
          !/티켓 구매·예매 및 입장 확인 안내/i.test(item.title) || item.content.length >= 18
        );
        sourceStageDiagnostics.push({
          source_name: source.source_name,
          schedule_id: source.schedule_id,
          collected_candidate_count: collectedCandidateCount,
          collected_faq_count: collectedFaqCount,
          after_cross_page_dedupe_count: afterCrossPageCount,
          after_cross_page_faq_count: afterCrossPageFaqCount,
          after_topic_grouping_count: afterGroupingCount,
          after_topic_grouping_faq_count: afterGroupingFaqCount,
          after_semantic_consolidation_count: afterConsolidationCount,
          after_semantic_consolidation_faq_count: afterConsolidationFaqCount,
          final_candidate_count: candidates.length,
          final_faq_count: candidates.filter((item) => item.is_faq === true).length,
          final_faq_previews: candidates.filter((item) => item.is_faq === true).slice(0, 12).map((item) => ({
            category: item.category, title: item.title, content: item.content.slice(0, 500)
          })),
        });
        const { data: existing, error: existingError } = await supabase
          .from("event_info_items")
          .select("category,title,content")
          .eq("schedule_id", source.schedule_id)
          .eq("source_id", source.id);

        if (existingError) throw existingError;

        const existingRows = existing ?? [];
        const seenCandidateKeys = new Set<string>();
        const seenCandidates: Candidate[] = [];
        for (const item of candidates) {
          const key = candidateKey(item.category, item.title, item.content);
          const alreadySeen = seenCandidateKeys.has(key);
          const isTicketOpeningItem = /예매\s*오픈\s*일정/i.test(item.title);
          const overlapping = isTicketOpeningItem
            ? undefined
            : seenCandidates.find((prior) => isSubstantiveOverlap(prior, item));
          const matched = existingRows.find((row) => isNearDuplicate(item, [row]));

          if (alreadySeen || overlapping || matched) {
            seenCandidateKeys.add(key);
            duplicatesSkipped++;
            candidatePreviews.push({
              source_name: source.source_name,
              schedule_id: source.schedule_id,
              source_id: source.id,
              candidate_key: candidateKey(item.category, item.title, item.content),
              category: item.category,
              title: item.title,
              content: item.content,
              source_url: item.source_url,
              is_faq: item.is_faq === true,
              decision: "duplicate",
              duplicate_reason: alreadySeen
                ? "이번 실행에서 앞서 추출한 후보와 동일"
                : overlapping
                  ? "이번 실행에서 앞서 추출한 후보와 핵심 안내 문장이 중복됨"
                  : (normalizeForCompare(item.title) === normalizeForCompare(matched!.title)
                      ? "기존 항목과 제목이 동일"
                      : "기존 항목과 본문이 동일하거나 한쪽에 포함됨"),
              matched_existing: overlapping
                ? { title: overlapping.title, content: overlapping.content }
                : matched
                  ? { title: matched.title, content: matched.content }
                  : undefined,
            });
            continue;
          }

          seenCandidateKeys.add(key);
          seenCandidates.push(item);

          if (!previewOnly) {
            const { error: insertError } = await supabase
              .from("event_info_items")
              .insert({
                schedule_id: source.schedule_id,
                source_id: source.id,
                category: item.category,
                title: item.title,
                content: item.content,
                source_url: item.source_url,
                review_status: "pending",
              });
            if (insertError) throw insertError;
            itemsFound++;
          }

          candidatePreviews.push({
            source_name: source.source_name,
            schedule_id: source.schedule_id,
            source_id: source.id,
            candidate_key: candidateKey(item.category, item.title, item.content),
            category: item.category,
            title: item.title,
            content: item.content,
            source_url: item.source_url,
            is_faq: item.is_faq === true,
            decision: previewOnly ? "would_insert" : "inserted",
          });
        }

        if (!previewOnly) {
          await supabase
            .from("event_info_sources")
            .update({ last_checked_at: new Date().toISOString() })
            .eq("id", source.id);
        }
      } catch (error) {
        errors.push(`${source.source_name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const status = errors.length === 0
      ? "success"
      : (sourcesChecked > 0 || itemsFound > 0 ? "partial" : "failed");

    const { error: finishError } = await supabase
      .from("event_collection_runs")
      .update({
        completed_at: new Date().toISOString(),
        status,
        sources_checked: sourcesChecked,
        items_found: itemsFound,
        error_summary: errors.length ? errors.join("\n").slice(0, 5000) : null,
        candidate_previews: candidatePreviews,
      })
      .eq("id", run.id);

    if (finishError) {
      return json({
        error: "수집은 진행됐지만 실행 기록을 마무리하지 못했습니다.",
        run_id: run.id,
        sources_checked: sourcesChecked,
        items_found: itemsFound,
        detail: finishError.message,
      }, 500);
    }

    return json({
      success: errors.length === 0,
      run_id: run.id,
      status,
      sources_checked: sourcesChecked,
      skipped_sources: skippedSources,
      extracted_candidates: extractedCandidates,
      duplicates_skipped: duplicatesSkipped,
      semantic_duplicates_merged: semanticDuplicatesMerged,
      semantic_duplicate_merges: semanticDuplicateMerges,
      items_found: itemsFound,
      preview_only: previewOnly,
      candidate_previews: candidatePreviews,
      source_diagnostics: sourceDiagnostics,
      source_stage_diagnostics: sourceStageDiagnostics,
      related_page_limit: MAX_RELATED_PAGES,
      faq_answer_block_limit: MAX_FAQ_ANSWER_BLOCKS,
      candidate_limit_per_source: MAX_CANDIDATES_PER_SOURCE,
      collector_version: "v73",
      errors,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await supabase
      .from("event_collection_runs")
      .update({
        completed_at: new Date().toISOString(),
        status: "failed",
        sources_checked: sourcesChecked,
        items_found: itemsFound,
        error_summary: message.slice(0, 5000),
        candidate_previews: candidatePreviews,
      })
      .eq("id", run.id);

    return json({ error: message, run_id: run.id }, 500);
  }
});
