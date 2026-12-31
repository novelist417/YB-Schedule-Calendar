import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './lib/supabase'
import { Analytics } from '@vercel/analytics/react'
import { Lunar } from 'lunar-javascript'

const TYPE_COLORS = {
  '콘서트/팬미팅': '#E28C29',
  대학축제: '#229B2F',
  '축제/행사': '#7C5CFF',
  '방송/녹화': '#2673C8',
  방송: '#2673C8',
  음원발매: '#00B4D8',
  예매일정: '#E03E36',
  기타: '#8E95A5',
  기념일: '#E5C700',
  페스티벌: '#7C5CFF',
  '지역축제/행사': '#7C5CFF',
}

const TYPE_OPTIONS = [
  '콘서트/팬미팅',
  '대학축제',
  '축제/행사',
  '방송/녹화',
  '음원발매',
  '예매일정',
  '기타',
  '기념일',
]

const NON_PERFORMANCE_TYPES = ['기념일', '예매일정', '음원발매']

function isAttendanceEligibleSchedule(schedule) {
  if (!schedule) return false
  if (schedule.isRecurringVirtual || schedule.isRecurringInstance) return false
  if (schedule.recurrence_type === 'yearly') return false
  const type = normalizeScheduleType(schedule.schedule_type)
  if (NON_PERFORMANCE_TYPES.includes(type)) return false
  if (type === '방송/녹화') {
    const text = [schedule.title, schedule.calendar_title, schedule.place, schedule.details]
      .filter(Boolean)
      .join(' ')
    return /(?:녹화|방청|공개\s*방송|사전\s*녹화|사녹|오프라인)/i.test(text)
  }
  return true
}

function normalizeScheduleType(type) {
  const value = String(type || '').trim()
  if (value === '지역축제/행사' || value === '페스티벌') return '축제/행사'
  if (value === '방송') return '방송/녹화'
  return value || '축제/행사'
}

function isBroadcastChannelSchedule(schedule) {
  if (!schedule) return false
  if (normalizeScheduleType(schedule.schedule_type) !== '방송/녹화') return false
  const text = [schedule.title, schedule.calendar_title, schedule.place, schedule.details]
    .filter(Boolean)
    .join(' ')
  return !/(?:녹화|방청|공개\s*방송|사전\s*녹화|사녹|오프라인)/i.test(text)
}

const AUTO_RELEASE_UPDATES = [
  {
    datePrefix: '2026.12.31',
    title: '🏆 2026 YB 어워즈 투표 안내 (12.31 ~ 01.04)',
    content: [
      '올 한 해를 마무리하며 YBEEZ가 직접 뽑는 [2026 YB 어워즈]를 진행합니다!',
      '',
      '• 투표 기간: 2026.12.31(목) ~ 2027.01.04(일)',
      '• 결과 발표: 2027.01.05(월)',
      '• 참여 방법: 상단 [아카이브 → YBEEZ 설문 · 어워즈]에서 부문별 1인 1표 참여',
      '',
      '1. 🏆 2026 최고의 YB 라이브 곡',
      '2. 🎸 2026 가장 기억에 남았던 공연·무대',
      '3. ✨ 2027년 꼭 듣고 싶은 YB 라이브 곡',
    ].join('\n'),
    is_important: true,
    created_at: '2026-12-31T01:57:00.000Z',
  },
  {
    datePrefix: '2026.12.30',
    title: '2026.12.30 업데이트',
    content: [
      '• 일정 상세 안내 UI 개선',
      '• 달력 내 참석 여부 표시 UI 개선',
      '• 방송 일정 내 채널/방송사 표기 개선',
    ].join('\n'),
    is_important: false,
    created_at: '2026-12-30T14:10:00.000Z',
  },
]

const YB_MEMBERS = ['윤도현', '박태희', '김진원', '허준']

const EMPTY_FORM = {
  title: '',
  calendar_title: '',
  schedule_type: '방송/녹화',
  event_date: '',
  event_time: '',
  end_date: '',
  end_time: '',
  stage_time: '',
  rehearsal_time: '',
  members: [],
  setlist: '',
  place: '',
  address: '',
  details: '',
  related_link: '',
  related_link_text: '',
  recurrence_type: 'none',
  recurrence_calendar: 'solar',
  recurrence_month: '',
  recurrence_day: '',
}

function getLocalTodayIso() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function extractSetlistFromPostText(rawText) {
  const rawLines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

  if (!rawLines.length) return []

  const hasPostNoise =
    rawLines.some((l) => /^#/.test(l) || /setlist|셋리스트/i.test(l)) ||
    rawLines.some((l) => /(?:반가웠습니다|고마웠고|함께해주|또 만나요)/.test(l))

  const headerIdx = rawLines.findIndex((l) => /(?:set\s*list|셋리스트)/i.test(l))
  const startIdx = headerIdx >= 0 ? headerIdx + 1 : 0
  const songs = []

  for (let i = startIdx; i < rawLines.length; i += 1) {
    const line = rawLines[i]
    if (/^#/.test(line) || /간단히\s*보기$/.test(line)) break
    if (/^\d{1,2}월\s*\d{1,2}일$/.test(line)) break
    if (/^(?:퇴장\s*떼창\s*송|퇴장곡|엔딩\s*곡|BGM)\s*[:：]/i.test(line)) continue

    const encoreMatch = line.match(/^(?:앵콜|앙코르|encore)\s*[:：]\s*(.+)$/i)
    if (encoreMatch) {
      const parts = encoreMatch[1]
        .split(/[,/]/)
        .map((s) => s.replace(/^\d{1,2}\s*[.)\-:]\s*/, '').trim())
        .filter(Boolean)
      songs.push(...parts)
      continue
    }

    const numberedMatch = line.match(/^\d{1,2}\s*[.)\-:]\s*(.+)$/)
    if (numberedMatch) {
      const song = numberedMatch[1].trim()
      if (song) songs.push(song)
      continue
    }

    if (!hasPostNoise) {
      songs.push(line)
    } else if (headerIdx >= 0 && line.length <= 45 && !/[!?.~]$/.test(line) && !/(?:고마웠|반가웠|감사|함께|페스티벌|콘서트|공연)/.test(line)) {
      songs.push(line)
    }
  }

  return songs
}

function parseSetlistLines(setlistText) {
  const raw = String(setlistText || '')
  if (/(?:set\s*list|셋리스트|^#)/im.test(raw)) {
    const extracted = extractSetlistFromPostText(raw)
    if (extracted.length) return extracted
  }
  return raw
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      if (/^(?:퇴장\s*떼창\s*송|퇴장곡|엔딩\s*곡|BGM)\s*[:：]/i.test(line)) return []
      const encoreMatch = line.match(/^(?:앵콜|앙코르|encore)\s*[:：]\s*(.+)$/i)
      if (encoreMatch) {
        return encoreMatch[1]
          .split(/[,/]/)
          .map((s) => s.replace(/^\d{1,2}\s*[.)\-:]\s*/, '').trim())
          .filter(Boolean)
      }
      const cleaned = line.replace(/^\d{1,2}\s*[.)\-:]\s*/, '').trim()
      return cleaned ? [cleaned] : []
    })
}

const DETAIL_TAB_CONFIG = [
  { key: 'basic', label: '기본 정보', categories: [], hint: '' },
  { key: 'schedule', label: '행사 일정', categories: ['기타'], hint: '행사 전체 일정·운영시간 안내' },
  { key: 'booking', label: '예매 정보', categories: ['예매'], hint: '예매처·예매 오픈·가격·확인 안내' },
  { key: 'transport', label: '교통·주차', categories: ['주차', '교통', '셔틀'], hint: '주차장, 대중교통, 셔틀버스 안내' },
  { key: 'entry', label: '입장·유의사항', categories: ['입장', '취소/변경'], hint: '티켓부스·입장 기준, 반입물품, 취소·환불 안내' },
  { key: 'etc', label: 'FAQ·기타', categories: ['기타'], hint: '물품보관·현장 시설 및 기타 안내' },
]

function normalizeInfoCompare(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim()
}

function joinBrokenInfoLines(text) {
  const rawLines = String(text || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (rawLines.length <= 1) return rawLines.join('\n')

  const merged = []
  const endsWithSentenceStop = /[.!?。:…\]]$/
  const endsWithSentenceVerb = /(?:입니다|됩니다|습니다|합니다|바랍니다|주세요|세요|시오|가요|나요|까요|어요|아요|해요|예요|에요|네요|군요|지요|죠|됨|함|음|임)$/
  const endsWithModifierOrParticle = /(?:하는|되는|있는|없는|같은|위한|통한|따른|및|또는|은|는|이|가|을|를|의|에|에서|로|으로|와|과|까지|부터)$/
  const startsWithNewBlock = /^(?:[▶※\-*#]|\d{1,2}[.)]|https?:\/\/|[가-힣A-Za-z0-9()]+역\s*→|(?:성인|초등학생|중고등학생|청소년|어린이|일반|VIP|R석|S석|A석|지정석|스탠딩|무료입장|주차\s*요금|운영\s*시간|탑승\s*위치|배차\s*간격|소요\s*시간|운행\s*노선|운행\s*시간|유의\s*사항|이용\s*안내|위험물|이동·투척\s*물품|공연\s*방해\s*물품|음식물·음료|기타\s*금지\s*물품|무료\s*주차장|임시\s*주차장|유료\s*주차장|셔틀\s*탑승|도보\s*이동)\s*[:(]?|(?:반입\s*금지\s*물품|안전한\s*관람을\s*위해|현장\s*스태프|지정된\s*위치|하차\s*시|별도\s*보관에|개인이\s*반입한))/

  for (const line of rawLines) {
    if (merged.length > 0) {
      const prev = merged[merged.length - 1]
      const cleanNext = line.replace(/^[•●]\s*/, '')
      const prevIsMidSentence =
        !endsWithSentenceStop.test(prev) &&
        !endsWithSentenceVerb.test(prev) &&
        !/https?:\/\/\S+$/.test(prev) &&
        prev.length >= 12
      const nextIsBulletOnlyIfNotModifier = /^[•●]\s*/.test(line) && !endsWithModifierOrParticle.test(prev)

      if (prevIsMidSentence && !nextIsBulletOnlyIfNotModifier && !startsWithNewBlock.test(cleanNext)) {
        merged[merged.length - 1] = `${prev} ${cleanNext}`
        continue
      }
    }
    merged.push(line)
  }
  return merged.join('\n')
}

function cleanEventInfoContent(rawContent) {
  const joined = joinBrokenInfoLines(rawContent)
  return joined
    .replace(/\s*\+\s*/g, ' ')
    .replace(/^(?:[^?!.\n]{3,90}[?？]\s*(?:\([^)]{1,30}\)\s*)?)+/g, '')
    .replace(/^(?:답변|질문|A|Q)\s*[:.]?\s*/gi, '')
    .replace(/^(?:네|아니오|아닙니다)[.,!]\s*/i, '')
    .replace(/\s*(?:대회요강|상세\s*일정|공지사항|자주\s*묻는\s*질문)\s*(?:전체|상세)?\s*보기\s*→\s*(?:Q\.?)?/gi, ' ')
    .replace(/\s*참가\s*기념품(?:\s*확대\s*보기)+/gi, ' ')
    .replace(/\s*행사\s*안내의\s*최신\s*여부는\s*승인\s*전에\s*재확인\s*필요\.?/gi, ' ')
    .replace(/^공식\s*홈페이지\s*안내\s+/i, '')
    .replace(/::+/g, ':')
    .replace(/([가-힣a-zA-Z0-9)])\.([가-힣])/g, '$1. $2')
    .replace(/(성인\s*\([^)]+\))(\d)/g, '$1: $2')
    .replace(/(?<=[원\d).!?])\s+(?=(?:성인|초등학생|중고등학생|청소년|어린이|일반|VIP|R석|S석|A석|지정석|스탠딩)(?:\s*\([^)]+\))?\s*(?:[:：]|\d[\d,]*\s*원)|무료입장\s*대상자)/g, '\n')
    .replace(/\s+(?=(?:무료\s*주차장|임시\s*주차장|임시주차장|유료\s*주차장|문산역\s*배차|운정중앙역\s*배차|도보\s*이동\s*가능\s*역|셔틀\s*탑승\s*가능\s*역)(?:\s|[:：(]|$))/g, '\n')
    .replace(/(^|\n|\s)(무료\s*주차장|임시\s*주차장|임시주차장|유료\s*주차장|도보\s*이동\s*가능\s*역|셔틀\s*탑승\s*가능\s*역)(?!\s*[:：])\s+/g, '$1$2: ')
    .replace(/(^|\n)(유료\s*주차장\s*[:：]\s*[^\n]*?\))\s+(?=입차\s*기준)/g, '$1$2\n')
    .replace(/\s+(?=장애인·국가유공자\s*100%\s*감면)/g, '\n')
    .replace(/\s+(?=(?:교통\s*혼잡으로\s*인한|주차\s*공간\s*부족이\s*예상됩니다|현장\s*상황\s*및\s*행사\s*일정에\s*따라|행사\s*기간\s*동안\s*행사장\s*주변\s*도로의\s*불법주정차|모든\s*정류장에는\s*안내\s*배너가|반입\s*가능\s*여부는\s*현장\s*상황|장시간\s*야외\s*환경에서\s*발생할\s*수\s*있는))/g, '\n')
    .replace(/\s+(?=(?:문산역\s*→\s*임진강역|임진강역\s*→\s*문산역|운정중앙역\s*\(GTX-A\)\s*—?\s*\d+번\s*출구))/g, '\n')
    .replace(/(^|\s)(?<!등\s)(위험물|이동·투척\s*물품|공연\s*방해\s*물품|음식물·음료)(?!\s*[:：])\s+/g, '\n$2: ')
    .replace(/(^|\s)기타\s+(각종\s*조리)/g, '\n기타 금지 물품: $1$2')
    .replace(/\s+(?=(?:휴대폰을\s*제외한\s*모든\s*촬영\s*장비|주류\s*및\s*유색\s*음료를\s*포함한|배달·포장\s*음식\s*등|처방\s*여부를\s*확인할\s*수\s*없는|공\s*종류\s*\(|드론\s*및\s*원격|대형\s*현수막|확성기,\s*휴대용|시가,\s*파이프담배|아이스박스))/g, '\n')
    .replace(/\s*(?:10k|5k|half|full)\s*(?:제한\s*시간\s*[:：]?\s*\d+\s*시간(?:\s*\d+\s*분)?)?/gi, '')
    .replace(/\s*제한\s*시간\s*[:：]?\s*\d+\s*시간(?:\s*\d+\s*분)?/gi, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/ {2,}/g, ' ')
    .trim()
}

function isGenericInfoTitle(title) {
  const normalized = String(title || '').replace(/\s+/g, ' ').trim()
  return /^(?:예매\s*확인|예매\s*안내|예매\s*및\s*티켓\s*안내|티켓\s*안내|입장\s*안내|입장\s*및\s*관람\s*안내|행사\s*이용\s*안내|기타\s*안내|이용\s*안내|유의\s*사항|주의\s*사항|공지\s*사항|취소\/변경\s*관련\s*공식\s*안내|입장\s*관련\s*공식\s*안내|안내)$/i.test(normalized)
}

function isNoiseEventInfoItem(rawTitle, content) {
  const t = String(rawTitle || '').trim()
  const c = String(content || '').trim()
  if (!c) return true
  if (normalizeInfoCompare(t) === normalizeInfoCompare(c) && c.length < 40) return true
  if (/자동\s*수집\s*후보\s*[—-]\s*내용\s*확인\s*필요/i.test(c)) return true
  if (/^전체\s*보기\s*→\s*Q$/i.test(c) || /^전체\s*보기\s*→\s*Q$/i.test(t)) return true
  if (/주변\s*맛집·할인\s*안내.*코스\s*미리보기/i.test(t) || /주변\s*맛집·할인\s*안내.*코스\s*미리보기/i.test(c)) return true
  if (/즐길\s*수\s*있는\s*입장권입니다|마라톤만\s*즐길\s*수\s*있는\s*입장권입니다/i.test(t) || /즐길\s*수\s*있는\s*입장권입니다|마라톤만\s*즐길\s*수\s*있는\s*입장권입니다/i.test(c)) return true
  if (/^지급품\s+/i.test(t) || /^지급품\s*[:：]/i.test(c)) return true
  return false
}

function deriveSpecificTopicFromText(text, category) {
  const value = String(text || '')
  const cat = String(category || '').trim()
  const rules = [
    [/(탈수\s*증세|호흡\s*곤란|비상\s*상황|응급\s*상황|의료\s*부스|의무실|구급|대피)/i, '의료부스·응급 대응 안내', null],
    [/(주차장.*위치|주차.*위치|주차\s*가능|주차\s*공간)/i, '주차장 위치·이용 안내', ['주차', '교통', '기타']],
    [/(주차\s*요금|주차비|무료\s*주차|유료\s*주차)/i, '주차 요금 안내', ['주차', '교통', '기타']],
    [/(셔틀|순환버스).*(탑승|정류장|위치)/i, '셔틀버스 탑승 위치 안내', ['셔틀', '교통', '기타']],
    [/(셔틀|순환버스)/i, '셔틀버스 운행 안내', ['셔틀', '교통', '기타']],
    [/(대중교통|지하철|시내버스|버스|오시는\s*길)/i, '대중교통·오시는 길 안내', ['교통', '주차', '셔틀', '기타']],
    [/(티켓부스|티켓\s*부스)/i, '티켓부스 운영·수령 안내', null],
    [/(티켓\s*양도|대리\s*수령|대리수령|직계가족.*양도)/i, '티켓 양도·대리 수령 제한', null],
    [/(예매처|예매\s*링크|티켓\s*링크|https?:\/\/)/i, '예매처 및 예매 링크', ['예매']],
    [/(예매\s*오픈|예매\s*시작|판매\s*시작|접수\s*시작|사전\s*예약\s*기간)/i, '예매 오픈·접수 일정', ['예매']],
    [/(실물\s*티켓|티켓\s*배송|우편\s*배송)/i, '실물 티켓·배송 안내', ['예매', '입장', '기타']],
    [/(모바일\s*티켓|모바일티켓|QR\s*코드|바코드)/i, '모바일 티켓 확인 방법', null],
    [/(예매\s*내역|예매\s*번호|예매\s*확인|마이페이지|입금\s*확인)/i, '예매 내역·확인 방법', ['예매']],
    [/(1인당|매수\s*제한|몇\s*매|구매\s*제한)/i, '1인당 예매 매수 제한', ['예매', '기타']],
    [/(현장\s*구매|현장\s*판매|잔여\s*수량|잔여\s*티켓)/i, '현장 티켓 구매 안내', null],
    [/(티켓\s*가격|얼리버드|권종|\d[\d,]*\s*원)/i, '티켓 가격·권종 안내', ['예매']],
    [/(지정석|좌석\s*번호|스탠딩)/i, '좌석·구역 안내', ['예매', '입장', '기타']],
    [/(취소\s*수수료|환불|예매\s*취소|참가\s*취소|취소\s*및\s*변경)/i, '예매 취소·환불 기준', ['예매', '취소/변경', '기타']],
    [/(재입장)/i, '재입장 가능 여부', null],
    [/(가입|패스권|결제를\s*하면|결제\s*진행|예매가\s*완료)[\s\S]*(본인\s*명의|본인\s*인증|예매|결제)|(본인\s*명의|본인\s*인증)[\s\S]*(가입|패스권|결제|예매가\s*완료)/i, '예매 방법·본인 인증 안내', ['예매', '입장', '기타']],
    [/(신분증|신분\s*확인|본인\s*확인|본인\s*인증|본인\s*명의)/i, '신분증·본인 확인 기준', null],
    [/(할인\s*대상|증빙\s*서류|증빙서류)/i, '할인 대상 증빙서류 안내', null],
    [/(관람\s*연령|무료\s*입장|미취학|어린이|보호자)/i, '관람 연령·무료 입장 기준', null],
    [/(입장\s*팔찌|손목\s*밴드|손목밴드)/i, '입장 팔찌 수령·착용 안내', null],
    [/(반입\s*금지|금지\s*물품|보안\s*검색|보안검색)/i, '반입 금지 물품·보안검색', null],
    [/(반입\s*가능)/i, '반입 가능 물품 안내', null],
    [/(취식|음식물|음료|주류)/i, '음식물 반입·취식 기준', null],
    [/(반려\s*동물|애완\s*동물|반려견)/i, '반려동물 동반 여부', null],
    [/(우천|우산|우비|기상\s*악화)/i, '우천 시 운영·우산 안내', null],
    [/(촬영|사진|영상|생중계|삼각대)/i, '사진·영상 촬영 기준', null],
    [/(물품\s*보관|보관소|캐비닛|짐\s*보관)/i, '물품보관소 이용 안내', null],
    [/(분실물|습득물)/i, '분실물 보관·문의 안내', null],
    [/(수유실)/i, '수유실 이용 안내', null],
    [/(장애인|노약자|휠체어|목발|배리어프리)/i, '배리어프리·휠체어 안내', null],
  ]
  for (const [pattern, label, allowedCategories] of rules) {
    if (allowedCategories && !allowedCategories.includes(cat)) continue
    if (pattern.test(value)) return label
  }
  if (cat === '예매') return '예매·티켓 이용 안내'
  if (cat === '취소/변경') return '취소 및 변경 안내'
  return ''
}

function cleanEventInfoTitle(rawTitle, content, category) {
  let title = String(rawTitle || '')
    .replace(/^Q\s*\d*\s*[.:)]?\s*/i, '')
    .replace(/^질문\s*[:.]\s*/i, '')
    .replace(/^안내\s+(?=.+안내\s*$)/i, '')
    .replace(/\s+/g, ' ')
    .trim()

  if (title.includes(' + ')) {
    const [left] = title.split(/\s*\+\s*/)
    if (left && (/[?？]/.test(left) || left.length <= 65)) {
      title = left.trim()
    }
  }

  const hadQuestionForm =
    /[?？]/.test(title) ||
    /(?:인가요|한가요|다른가요|은가요|을까요|신가요|던가요|건가요|인가|한가|나요|까요|습니까|ㅂ니까|되나요|있나요|없나요|할까요|될까요|하나요|무엇인가요|어디인가요|언제인가요|얼마인가요)\s*(?:안내)?\s*[?？]?\s*$/i.test(title)

  if (
    title === '신분증·본인 확인 기준' &&
    /(가입|패스권|결제를\s*하면|결제\s*진행|예매가\s*완료)/.test(content)
  ) {
    return '예매 방법·본인 인증 안내'
  }

  if (isGenericInfoTitle(title)) {
    const contentTopic = deriveSpecificTopicFromText(content, category)
    if (contentTopic) return contentTopic
  }

  if (hadQuestionForm) {
    const matchedTopic = deriveSpecificTopicFromText(`${title} ${content}`, category)
    if (matchedTopic) return matchedTopic
  }

  if (hadQuestionForm) {
    title = title
      .replace(/\s*안내\s*[?？]?\s*$/i, '')
      .replace(/[?？]\s*$/g, '')
      .trim()

    if (/(?:가능한가요|가능할까요|가능합니까|가능하나요|되나요|될까요)\s*$/i.test(title)) {
      title = title
        .replace(/\s*(?:이|가)?\s*(?:가능한가요|가능할까요|가능합니까|가능하나요|되나요|될까요)\s*$/i, '')
        .trim()
      return title ? `${title} 가능 여부` : '이용 가능 여부'
    }
    if (/(?:필요한가요|필요하나요|있어야\s*하나요)\s*$/i.test(title)) {
      title = title.replace(/\s*(?:이|가)?\s*(?:필요한가요|필요하나요|있어야\s*하나요)\s*$/i, '').trim()
      return title ? `${title} 필요 여부` : '준비물 안내'
    }
    if (/(?:있나요|있을까요|있습니까|없나요)\s*$/i.test(title)) {
      title = title.replace(/\s*(?:이|가)?\s*(?:있나요|있을까요|있습니까|없나요)\s*$/i, '').trim()
      return title ? `${title} 유무·안내` : '시설·이용 안내'
    }
    if (/(?:무엇인가요|뭐가\s*있나요|어떤\s*것이\s*있나요)\s*$/i.test(title)) {
      title = title.replace(/\s*(?:은|는|이|가)?\s*(?:무엇인가요|뭐가\s*있나요|어떤\s*것이\s*있나요)\s*$/i, '').trim()
      return title ? `${title} 안내` : '상세 안내'
    }
    if (/(?:어디인가요|어디에\s*있나요|어디서\s*하나요|어디에\s*위치하나요)\s*$/i.test(title)) {
      title = title.replace(/\s*(?:은|는|이|가)?\s*(?:어디인가요|어디에\s*있나요|어디서\s*하나요|어디에\s*위치하나요)\s*$/i, '').trim()
      return title ? `${title} 위치 안내` : '위치 안내'
    }
    if (/(?:언제인가요|언제까지인가요|언제부터인가요)\s*$/i.test(title)) {
      title = title.replace(/\s*(?:은|는|이|가)?\s*(?:언제인가요|언제까지인가요|언제부터인가요)\s*$/i, '').trim()
      return title ? `${title} 일정·시간` : '일정·시간 안내'
    }
    if (/(?:얼마인가요|얼마나\s*하나요)\s*$/i.test(title)) {
      title = title.replace(/\s*(?:은|는|이|가)?\s*(?:얼마인가요|얼마나\s*하나요)\s*$/i, '').trim()
      return title ? `${title} 요금 안내` : '요금 안내'
    }
    if (/어떻게\s*(?:되나요|하나요|이용하나요|확인하나요|찾아가나요|가나요|받나요|수령하나요|신청하나요|구매하나요)\s*$/i.test(title)) {
      const actionNoun = /확인/.test(title)
        ? '확인 방법'
        : /수령|받나요/.test(title)
          ? '수령 방법'
          : /신청/.test(title)
            ? '신청 방법'
            : /구매/.test(title)
              ? '구매 방법'
              : /찾아가|가나요/.test(title)
                ? '찾아가는 방법'
                : '이용 방법'
      title = title
        .replace(/\s*(?:은|는|을|를)?\s*어떻게\s*(?:되나요|하나요|이용하나요|확인하나요|찾아가나요|가나요|받나요|수령하나요|신청하나요|구매하나요)\s*$/i, '')
        .trim()
      return title ? `${title} ${actionNoun}` : actionNoun
    }
    if (/(?:언제|몇\s*시).{0,10}(?:시작|오픈|마감|종료|끝나)/i.test(title)) {
      const cleaned = title
        .replace(/\s*(?:은|는|이|가)?\s*(?:언제|몇\s*시(?:에|부터|까지)?)\s*/gi, ' ')
        .replace(/\s*(?:시작하나요|시작되나요|오픈하나요|마감하나요|종료되나요|끝나나요)\s*$/i, '')
        .replace(/\s+/g, ' ')
        .trim()
      if (/마감|종료|끝나/.test(title)) return cleaned ? `${cleaned} 종료·마감 시간` : '종료·마감 시간'
      return cleaned ? `${cleaned} 시작 시간` : '시작 시간 안내'
    }
    title = title
      .replace(/(?:인가요|한가요|다른가요|은가요|을까요|신가요|던가요|건가요|되나요|하나요|있나요|없나요|주나요|받나요|보나요|할까요|될까요|인가|한가|나요|까요|습니까|ㅂ니까)\s*$/i, '')
      .trim()
    return title ? `${title} 안내` : '상세 안내'
  }

  return title.replace(/[:：]+$/, '').trim() || '안내'
}

function buildShortSnippet(content, excludeTitle) {
  const firstLine = String(content || '')
    .split(/\n+/)
    .map((line) => line.trim())
    .find(Boolean) || ''
  let snippet = firstLine
    .replace(/^[-·•*※]\s*/, '')
    .replace(/^(?:예매\s*확인|안내)\s*[:：-]?\s*/i, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/[:：]+$/, '')
    .trim()
  if (!snippet) return ''
  if (excludeTitle && snippet.startsWith(excludeTitle)) {
    snippet = snippet.slice(excludeTitle.length).replace(/^[\s:：·-]+/, '').trim()
  }
  snippet = snippet.replace(/[:：]+$/, '').trim()
  if (!snippet) return ''
  const firstClause = snippet.split(/[.!?。]\s+/)[0].trim().replace(/[:：]+$/, '').trim()
  const base = firstClause.length >= 4 ? firstClause : snippet
  if (base.length <= 24) return base
  const sliced = base.slice(0, 24)
  const lastSpace = sliced.lastIndexOf(' ')
  return `${(lastSpace >= 10 ? sliced.slice(0, lastSpace) : sliced).trim()}…`
}

function isCoreScheduleInfoItem(item) {
  const category = String(item?.category || '').trim()
  if (category !== '기타') return false
  const title = String(item?.title || '')
  if (/(물품\s*보관|보관소|수유실|의무실|의료|F\s*&\s*B|푸드|셔틀|주차)/i.test(title)) {
    return false
  }
  return /(행사\s*일정|공연\s*시간|공연시간|라이브\s*공연|타임\s*테이블|타임테이블|프로그램\s*일정|페스티벌\s*운영\s*시간|페스티벌\s*운영시간|행사장\s*운영\s*시간|행사장\s*운영시간|운영\s*일정|개장\s*시간)/i.test(title)
}

function getEventInfoTabGroup(item) {
  const cat = String(item?.category || '').trim()
  const title = String(item?.displayTitle || item?.title || '').trim()
  const content = String(item?.displayContent || item?.content || '').trim()
  const combined = `${title} ${content}`

  if (cat === '예매') return 'booking'
  if (/(예매\s*방법|가입[\s\S]*패스권|패스권[\s\S]*결제|결제를\s*하면[\s\S]*예매가\s*완료|지정석\s*예매)/.test(combined)) {
    return 'booking'
  }
  if (
    cat === '취소/변경' &&
    /(예매\s*취소|예매\s*완료|기존\s*티켓\s*취소|티켓\s*취소|날짜\s*변경|티켓.*환불|환불\s*수수료|취소\s*수수료|부분\s*취소|취소.*환불|환불\s*규정|환불\s*안내)/.test(combined) &&
    !/(우천|기상\s*악화|행사\s*취소|공연\s*취소|일정\s*변경)/.test(title)
  ) {
    return 'booking'
  }
  if (cat === '주차' || cat === '교통' || cat === '셔틀') return 'transport'
  if (cat === '입장' || cat === '취소/변경') return 'entry'
  if (isCoreScheduleInfoItem(item)) return 'schedule'
  return 'etc'
}

function getTopicMergeSpec(item) {
  const tabGroup = getEventInfoTabGroup(item)
  const title = String(item?.displayTitle || item?.title || '').trim()
  const cat = String(item?.category || '').trim()

  if (tabGroup === 'booking') {
    if (/(예매\s*오픈|접수\s*일정|사전\s*예약)/.test(title)) {
      return { key: 'booking:예매오픈', category: '예매', title: '예매 오픈·접수 일정' }
    }
    if (/(예매처|예매\s*링크)/.test(title)) {
      return { key: 'booking:예매처', category: '예매', title: '예매처 및 예매 링크' }
    }
    if (/(티켓\s*가격|권종|지정석|좌석·구역)/.test(title)) {
      return { key: 'booking:가격', category: '예매', title: '티켓 가격·좌석·권종 안내' }
    }
    if (/(티켓\s*양도|대리\s*수령)/.test(title)) {
      return { key: 'booking:양도', category: '예매', title: '티켓 양도·대리 수령 제한' }
    }
    if (/(예매\s*취소|환불|날짜\s*변경|기존\s*티켓\s*취소)/.test(title) || /(예매\s*취소|날짜\s*변경|기존\s*티켓\s*취소)/.test(String(item?.content || ''))) {
      return { key: 'booking:환불', category: '예매', title: '예매 취소·환불 기준' }
    }
    if (/(예매\s*방법|본인\s*인증)/.test(title)) {
      return { key: 'booking:예매방법', category: '예매', title: '예매 방법·본인 인증 안내' }
    }
  }

  if (tabGroup === 'entry') {
    if (/(반입|보안검색|음식물|취식|캠핑\s*의자)/.test(title)) {
      return { key: 'entry:반입물품', category: '입장', title: '반입 가능·금지 물품 안내' }
    }
    if (/(관객\s*입장|입장\s*시간|티켓부스)/.test(title)) {
      return { key: 'entry:입장시간', category: '입장', title: '티켓부스·관객 입장 시간' }
    }
  }

  if (tabGroup === 'transport') {
    if (/(셔틀|순환버스)/.test(title) && !/장소·교통/.test(title)) {
      return { key: 'transport:셔틀', category: '셔틀', title: '셔틀버스 운행·탑승 안내' }
    }
    if (cat === '주차' && /(주차|요금|위치)/.test(title)) {
      return { key: 'transport:주차', category: '주차', title: '주차장 위치·요금 안내' }
    }
    if (cat === '교통' && /(대중교통|지하철|버스|오시는\s*길|교통)/.test(title)) {
      return { key: 'transport:교통', category: '교통', title: '대중교통·오시는 길 안내' }
    }
  }

  return {
    key: `${tabGroup}:${title}`,
    category: cat || '기타',
    title,
  }
}

function getInfoTokenSet(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .map((t) => t.replace(/(?:은|는|이|가|을|를|에|에서|의|로|으로|와|과|도|만)$/, ''))
      .filter((t) => t.length >= 2)
  )
}

function isNearDuplicateInfoLine(a, b) {
  const rawA = String(a || '').trim()
  const rawB = String(b || '').trim()
  const keyA = normalizeInfoCompare(rawA)
  const keyB = normalizeInfoCompare(rawB)
  if (!keyA || !keyB) return false
  if (keyA === keyB) return true

  // Do not merge lines with different route directions (e.g. 문산역 -> 행사장 vs 행사장 -> 문산역)
  const routeA = rawA.match(/([가-힣A-Za-z0-9()]+)\s*→\s*([가-힣A-Za-z0-9()]+)/)
  const routeB = rawB.match(/([가-힣A-Za-z0-9()]+)\s*→\s*([가-힣A-Za-z0-9()]+)/)
  if (routeA && routeB && (routeA[1] !== routeB[1] || routeA[2] !== routeB[2])) {
    return false
  }

  const shorter = keyA.length <= keyB.length ? keyA : keyB
  const longer = keyA.length > keyB.length ? keyA : keyB
  if (shorter.length >= 16 && longer.includes(shorter)) return true
  if (shorter.length >= 26 && keyA.slice(0, 24) === keyB.slice(0, 24)) return true

  const tokensA = getInfoTokenSet(rawA)
  const tokensB = getInfoTokenSet(rawB)
  const smallTokens = tokensA.size <= tokensB.size ? tokensA : tokensB
  const largeTokens = tokensA.size > tokensB.size ? tokensA : tokensB
  if (smallTokens.size >= 4) {
    let overlap = 0
    for (const token of smallTokens) {
      if (largeTokens.has(token)) overlap += 1
    }
    if (overlap / smallTokens.size >= 0.62) return true
  }
  return false
}

function getInfoLinePriority(line) {
  const text = String(line || '').trim()
  if (!text) return 3
  const isSecondary =
    /(?:현장\s*스태프|개인\s*소지품|지정된\s*위치\s*외|불법\s*주정차|불법주정차|단속이\s*진행|교통\s*혼잡|주차\s*공간\s*부족이\s*예상|연락처를\s*반드시|책임지지\s*않|별도\s*보관에\s*대해서는|폐기하거나|보관해주셔야|보관해주시기|현장\s*상황\s*및|교통\s*상황에\s*따라|안전\s*기준에\s*따라|지연될\s*수|조정될\s*수|변경될\s*수|최종\s*판단은|권장드립니다|권장합니다|유의하시기|협조\s*부탁|예방하기\s*위해|입장\s*전\s*보안검색|주의하시기|모든\s*정류장에는\s*안내\s*배너|대리\s*예매.*불가|타인\s*명의.*불가)/.test(text)
  if (isSecondary) return 3

  const isTopCore =
    /https?:\/\//i.test(text) ||
    /^(?:운행\s*기간|운영\s*시간|운영\s*일정|예매처|예매\s*오픈|접수\s*일정|티켓\s*가격|성인|초등학생|중고등학생|무료입장|지정석)/.test(text)
  if (isTopCore) return 0

  const isCoreDetail =
    /^(?:셔틀\s*탑승|문산역\s*배차|운정중앙역\s*배차|문산역\s*→\s*행사장|행사장\s*→\s*문산역|운정중앙역\s*→\s*행사장|행사장\s*→\s*운정중앙역|무료\s*주차장|임시\s*주차장|임시주차장|유료\s*주차장|입차\s*기준|장애인·국가유공자|티켓부스|관객\s*입장|단,\s*휠체어|반입\s*가능|좌식\s*의자|베리어프리존|재사용\s*용기|다회용기|아래\s*음식에\s*한하여)/.test(text) ||
    (/(?:매시\s*\d|배차|\d{1,2}:\d{2}|\d[\d,]*\s*원)/.test(text) && !/(?:임진강역|불가|금지|제한|단속)/.test(text))
  if (isCoreDetail) return 1

  return 2
}

function isInfoSectionHeader(line) {
  const text = String(line || '').trim()
  return (
    /^(?:위험물|이동·투척\s*물품|공연\s*방해\s*물품|음식물·음료|기타\s*금지\s*물품|무료\s*주차장|임시\s*주차장|임시주차장|유료\s*주차장|셔틀\s*탑승\s*가능\s*역|도보\s*이동\s*가능\s*역|아래\s*음식에\s*한하여\s*반입\s*가능합니다)\s*(?:[:：]|$)/.test(text) ||
    /^(?:문산역|운정중앙역)\s*배차/.test(text)
  )
}

function isAttachedToPreviousSection(prevLine, currLine) {
  const prev = String(prevLine || '').trim()
  const curr = String(currLine || '').trim()
  if (!prev || !curr) return false
  if (getInfoLinePriority(curr) === 3 || isInfoSectionHeader(curr)) return false

  if (/^(?:위험물|이동·투척\s*물품|공연\s*방해\s*물품|음식물·음료|기타\s*금지\s*물품)\s*[:：]/.test(prev)) {
    return !/^(?:관람\s*시|캠핑\s*의자|행사장\s*입장|주류를|베리어프리존|재사용\s*용기|단,\s*휠체어|카트,)/.test(curr)
  }
  if (/^유료\s*주차장\s*[:：]/.test(prev)) {
    return /^(?:입차\s*기준|장애인·국가유공자)/.test(curr)
  }
  if (/^(?:문산역|운정중앙역)\s*배차/.test(prev)) {
    return /→/.test(curr) && !/임진강역/.test(curr)
  }
  if (/^도보\s*이동\s*가능\s*역\s*[:：]/.test(prev)) {
    return /임진강역/.test(curr)
  }
  if (/^셔틀\s*탑승\s*가능\s*역\s*[:：]/.test(prev)) {
    return /^(?:문산역|운정중앙역)\s*\(/.test(curr)
  }
  if (/아래\s*음식에\s*한하여\s*반입\s*가능합니다/.test(prev)) {
    return /^(?:다회용기|재사용\s*용기|견과류|이유식|미개봉)/.test(curr)
  }
  return false
}

function mergeEventInfoContents(contents) {
  const lines = []
  for (const raw of contents) {
    const splitLines = String(raw || '')
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean)
    for (const line of splitLines) {
      if (!normalizeInfoCompare(line)) continue
      const dupIdx = lines.findIndex((existing) => isNearDuplicateInfoLine(existing, line))
      if (dupIdx >= 0) {
        if (line.length > lines[dupIdx].length) {
          lines[dupIdx] = line
        }
        continue
      }
      lines.push(line)
    }
  }

  // Remove redundant generic shuttle intro when concrete shuttle schedule/stops already exist
  const hasConcreteShuttle = lines.some((l) => /(?:운행\s*기간|배차|셔틀\s*탑승\s*가능\s*역)/.test(l))
  const filtered = hasConcreteShuttle && lines.length >= 3
    ? lines.filter((l) => !/을\s*순환하는\s*무료\s*셔틀버스가\s*운행됩니다\.?$/.test(l))
    : lines

  // Ensure stray shuttle stop line (e.g. 운정중앙역(GTX-A) — 1번 출구에서 약 80m) stays right after 셔틀 탑승 가능 역
  const shuttleStopIdx = filtered.findIndex((l) => /^셔틀\s*탑승\s*가능\s*역\s*[:：]/.test(l))
  if (shuttleStopIdx >= 0) {
    const unjeongStopIdx = filtered.findIndex((l, idx) => idx !== shuttleStopIdx && /^운정중앙역\s*\(GTX-A\)\s*—/.test(l))
    if (unjeongStopIdx >= 0 && unjeongStopIdx !== shuttleStopIdx + 1) {
      const [stopLine] = filtered.splice(unjeongStopIdx, 1)
      const targetIdx = filtered.findIndex((l) => /^셔틀\s*탑승\s*가능\s*역\s*[:：]/.test(l)) + 1
      filtered.splice(targetIdx, 0, stopLine)
    }
  }

  // Group lines into logical sections so sub-items stay attached to their section header
  const sections = []
  for (const line of filtered) {
    const currentSection = sections[sections.length - 1]
    if (currentSection && isAttachedToPreviousSection(currentSection.lines[0], line)) {
      currentSection.lines.push(line)
    } else if (currentSection && isAttachedToPreviousSection(currentSection.lines[currentSection.lines.length - 1], line)) {
      currentSection.lines.push(line)
    } else {
      sections.push({
        priority: getInfoLinePriority(line),
        index: sections.length,
        lines: [line],
      })
    }
  }

  return sections
    .sort((a, b) => (a.priority - b.priority) || (a.index - b.index))
    .flatMap((section) => section.lines)
    .join('\n')
}

function prepareEventInfoItems(rawItems) {
  if (!Array.isArray(rawItems) || !rawItems.length) return []
  const cleaned = rawItems
    .map((item) => {
      const content = cleanEventInfoContent(item.content)
      if (isNoiseEventInfoItem(item.title, content)) return null
      const displayTitle = cleanEventInfoTitle(item.title, content, item.category)
      return {
        ...item,
        content,
        displayTitle,
        _contentKey: normalizeInfoCompare(content),
      }
    })
    .filter(Boolean)

  // 1) 동일/포함 중복 내용 제거
  const deduped = []
  for (const item of cleaned) {
    const existingIdx = deduped.findIndex((kept) => {
      if (getEventInfoTabGroup(kept) !== getEventInfoTabGroup(item)) return false
      if (!kept._contentKey || !item._contentKey) return false
      if (kept._contentKey === item._contentKey) return true
      const shorter = kept._contentKey.length <= item._contentKey.length ? kept._contentKey : item._contentKey
      const longer = kept._contentKey.length > item._contentKey.length ? kept._contentKey : item._contentKey
      if (shorter.length >= 20 && longer.includes(shorter)) {
        return true
      }
      return false
    })
    if (existingIdx >= 0) {
      if (item.content.length > deduped[existingIdx].content.length) {
        deduped[existingIdx] = item
      }
      continue
    }
    deduped.push(item)
  }

  // 2) 같은 주제(셔틀 탑승+운행, 주차 위치+요금, 동일 제목 등) 항목을 하나로 통합
  const mergedMap = new Map()
  for (const item of deduped) {
    const spec = getTopicMergeSpec(item)
    const existing = mergedMap.get(spec.key)
    if (!existing) {
      mergedMap.set(spec.key, {
        ...item,
        category: spec.category,
        displayTitle: spec.title,
        mergedIds: [item.id],
        _contents: [item.content],
      })
    } else {
      existing._contents.push(item.content)
      existing.mergedIds.push(item.id)
      if (!existing.source_url && item.source_url) {
        existing.source_url = item.source_url
      }
    }
  }

  const cardPriority = (entry) => {
    const title = String(entry?.displayTitle || entry?.title || '')
    if (/예매처|예매\s*링크/.test(title)) return 0
    if (/예매\s*오픈|접수\s*일정/.test(title)) return 1
    if (/티켓\s*가격|권종|좌석/.test(title)) return 2
    if (/예매\s*방법|본인\s*인증/.test(title)) return 3
    if (/1인당|매수\s*제한/.test(title)) return 4
    if (/양도|대리\s*수령/.test(title)) return 6
    if (/취소|환불/.test(title)) return 7
    if (/셔틀|주차/.test(title)) return 1
    if (/대중교통|오시는\s*길/.test(title)) return 2
    if (/티켓부스|입장\s*시간/.test(title)) return 1
    if (/반입/.test(title)) return 5
    return 4
  }

  return [...mergedMap.values()]
    .map((entry) => ({
      ...entry,
      content: mergeEventInfoContents(entry._contents),
    }))
    .sort((a, b) => cardPriority(a) - cardPriority(b))
}

function splitReadableInfoBlocks(text) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim()
  if (!normalized) return []
  const rawLines = normalized
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)

  const blocks = []
  for (const line of rawLines) {
    const preSplit = line
      .replace(/\s+(?=[※▶•●])/g, '\n')
      .replace(/(?<=[.!?。)\d])\s+(?=\d{1,2}\.\s)/g, '\n')
      .replace(/(?<=[.!?。)]|출발|도착)\s+(?=(?:[가-힣A-Za-z0-9()]+역|행사장)\s*→\s*(?:[가-힣A-Za-z0-9()]+역|행사장)(?:\s*[:：]|\s+매시|\s+\())/g, '\n')
      .replace(/(?<=[.!?。)])\s+(?=(?:주차\s*요금|운영\s*시간|탑승\s*위치|배차\s*간격|소요\s*시간|운행\s*노선|운행\s*시간|유의\s*사항|이용\s*안내|준비물|문의)\s*[:：])/g, '\n')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)

    for (const chunk of preSplit) {
      if (chunk.length > 75) {
        const sentences = chunk
          .replace(/(?<=[^0-9][.!?。])\s+(?=단,\s)/g, '\n')
          .split(/(?<=[^0-9][.!?。])\s+|\n/)
          .map((s) => s.trim())
          .filter(Boolean)
        if (sentences.length >= 2) {
          blocks.push(...sentences.filter((s) => !/[?？]\s*$/.test(s)))
          continue
        }
      }
      if (!/[?？]\s*$/.test(chunk)) {
        blocks.push(chunk)
      }
    }
  }
  return blocks
}

function buildStructuredInfoBlocks(text) {
  const blocks = splitReadableInfoBlocks(text)
  const structured = []
  let activeHeader = ''
  for (const block of blocks) {
    if (isInfoSectionHeader(block)) {
      activeHeader = block
      structured.push({ text: block, isSubItem: false })
      continue
    }
    if (activeHeader && isAttachedToPreviousSection(activeHeader, block)) {
      structured.push({ text: block, isSubItem: true })
      continue
    }
    activeHeader = ''
    structured.push({ text: block, isSubItem: false })
  }
  return structured
}

function classifyManualInfoCategory(text) {
  const value = String(text || '')
  if (/(티켓.{0,12}(환불|취소)|예매.{0,12}(환불|취소)|환불\s*수수료|취소\s*수수료|부분\s*취소|환불\s*규정|환불\s*안내)/i.test(value)) {
    return '예매'
  }
  if (/(우천\s*취소|기상\s*악화.*(취소|연기)|공연\s*취소|행사\s*취소|일정\s*변경)/i.test(value)) {
    return '취소/변경'
  }
  if (/(셔틀|순환버스)/i.test(value)) return '셔틀'
  if (/(주차장|주차\s*요금|주차비|무료\s*주차|유료\s*주차|주차\s*안내)/i.test(value)) return '주차'
  if (/(대중교통|지하철|시내버스|버스\s*정류장|오시는\s*길|교통편|도보\s*\d+분)/i.test(value)) return '교통'
  if (/(예매처|예매\s*링크|티켓\s*링크|예매\s*오픈|티켓\s*가격|권종|얼리버드|지정석|스탠딩|1인당|매수\s*제한|티켓\s*양도|대리\s*수령|\d[\d,]*\s*원)/i.test(value)) {
    return '예매'
  }
  if (/(입장|티켓부스|손목밴드|팔찌|반입|보안검색|신분증|본인\s*확인|재입장|관람\s*연령|촬영|물품\s*보관)/i.test(value)) {
    return '입장'
  }
  return '기타'
}

function extractManualEventInfoFromText(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').trim()
  if (!text) return []

  // Split by blank lines or clear section markers (e.g. [예매 안내], ■ 주차 안내, 1. 입장 안내)
  const rawChunks = text
    .split(/\n{2,}|(?=\n\s*(?:\[[^\]]{2,30}\]|[■◆●▶📌📍🚌🅿️🎟️🎫⚠️❗]))/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length >= 10)

  const buckets = new Map()
  const chunks = rawChunks.length ? rawChunks : [text]

  for (const chunk of chunks) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean)
    if (!lines.length) continue
    let heading = ''
    let body = chunk
    const first = lines[0].replace(/^[\[【(]+|[\]】)]+$/g, '').replace(/^[■◆●▶📌📍🚌🅿️🎟️🎫⚠️❗\-\s]+/, '').trim()
    if (lines.length >= 2 && first.length <= 36 && !/[.!?。다요]$/.test(first)) {
      heading = first
      body = lines.slice(1).join('\n').trim()
    }
    const cleanedBody = cleanEventInfoContent(body || chunk)
    if (!cleanedBody || cleanedBody.length < 6) continue
    const category = classifyManualInfoCategory(`${heading} ${cleanedBody}`)
    const derivedTitle = cleanEventInfoTitle(heading || cleanedBody.split('\n')[0], cleanedBody, category)
    const spec = getTopicMergeSpec({ category, displayTitle: derivedTitle, title: derivedTitle, content: cleanedBody })
    const existing = buckets.get(spec.key)
    if (existing) {
      existing.content = mergeEventInfoContents([existing.content, cleanedBody])
    } else {
      buckets.set(spec.key, {
        id: `manual-${buckets.size + 1}`,
        checked: true,
        category: spec.category,
        title: spec.title || derivedTitle || `${category} 안내`,
        content: cleanedBody,
      })
    }
  }

  return [...buckets.values()]
}

function renderTextWithTimeAndLinks(text) {
  const str = String(text || '')
  const parts = str.split(/(https?:\/\/[^\s)<>]+|\b\d{1,2}:\d{2}(?:\s*[~–—-]\s*\d{1,2}:\d{2})?)/gi)
  return parts.map((part, idx) => {
    if (!part) return null
    if (/^https?:\/\//i.test(part)) {
      const cleanUrl = part.replace(/[.,;]+$/, '')
      const trailing = part.slice(cleanUrl.length)
      return (
        <span key={idx}>
          <a
            href={cleanUrl}
            target="_blank"
            rel="noreferrer"
            className="reference-link inline-external-link"
          >
            {cleanUrl} ↗
          </a>
          {trailing}
        </span>
      )
    }
    if (/^\d{1,2}:\d{2}(?:\s*[~–—-]\s*\d{1,2}:\d{2})?$/.test(part)) {
      return (
        <strong key={idx} className="event-info-time-strong">
          {part}
        </strong>
      )
    }
    return part
  })
}

function renderFormattedInfoLine(line) {
  const cleanLine = String(line || '').replace(/^[-·•●]\s*/, '').trim()
  const labelMatch = cleanLine.match(/^([^:：\n]{2,22})\s*[:：]\s*(.+)$/)
  if (
    labelMatch &&
    !/^https?$/i.test(labelMatch[1]) &&
    !/(?:^|\s)\d{1,2}$/.test(labelMatch[1].trim())
  ) {
    return (
      <>
        <strong className="event-info-line-label">{labelMatch[1]}</strong>
        <span>{renderTextWithTimeAndLinks(labelMatch[2])}</span>
      </>
    )
  }
  return renderTextWithTimeAndLinks(cleanLine)
}

function renderContentWithLinks(text) {
  const str = String(text || '')
  const parts = str.split(/(https?:\/\/[^\s)<>]+)/gi)
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      const cleanUrl = part.replace(/[.,;]+$/, '')
      const trailing = part.slice(cleanUrl.length)
      return (
        <span key={idx}>
          <a
            href={cleanUrl}
            target="_blank"
            rel="noreferrer"
            className="reference-link inline-external-link"
          >
            {cleanUrl} ↗
          </a>
          {trailing}
        </span>
      )
    }
    return part
  })
}

const EMPTY_REQUEST_FORM = {
  title: '',
  request_type: '일정 추가',
  details: '',
}

function getAddressHref(address) {
  const value = String(address || '').trim()

  if (!value) return ''

  if (/^https?:\/\//i.test(value)) {
    return value
  }

  return `https://map.naver.com/p/search/${encodeURIComponent(value)}`
}

const YB_OFFICIAL_LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAXEAAAFjCAYAAADLmTs0AAAyd0lEQVR4nO2debhdRZW33/sZwDBqogYNCgEJBjABoSEgYCJGkBkSW1CmRD8QUMAGcQYBlUEUZFLwA1QQaBMgUUAmgWaMSpAxIihBDC1TaAgQENDbf9Q93z25OefsqarWqr3X+zx5kty7d9Xv7OF31l67alVff38/hmEYRpr8H2kBhmEYRnnMxA3DMBLGTNwwDCNhzMQNwzASxkzcMAwjYczEDcMwEsZM3DAMI2HMxA3DMBLGTNwwDCNhhkkLMGrJ8sA4YHVgNLAGMBJYBCwE/gg8AjwrJdAw6oKZuFGV44Gve2pre+BaT20ZRiPos9opRglmAtMi9DMH2Ad4MUJfhpEkZuJGEV4AVhXs/2hc5G8YxgBm4kYexgHzpUUM4VZgX+AxYR2GIYqNTjGymII+AwfYGlgA9APfEdZiGGJYJG70YnNgrrSIgswBdpMWYRixMBM3epH6xfEV4ERpEYYREkunGN24S1qAB07AfRGdIy3EiMr7gG8B9+POf9E/M+NLLo9F4kY36nhh3A3MAO6VFmJ440PAYcAOwAqe234SeKfnNr1jkbjRie9KCwjEB4B7cF9Qr8lKMUpyGEtHzTcDu+PfwMHNOO4HtgrQtjfMxOtFn6d2jvTUjmaWY9AIjhDWYnRnK+BRBs/VaQIabgUOEOg3F5ZOSYN3AZOBn5H/i3cd3MVflFWAxSX2qwN7AZdKizAAmA3sKi1iCL6CJK9YJK6TLYEbGIw+ngAuotj5KmPgADuW3K8OXIK9CJXkywxe89oMHJS+JzIT18PBDF7AtwPbVmhrvwr77lJh37pwAO48WJXF8Exi8Lo/QVZKLg6UFjAUS6fIciZwiOc2P4mLKMtiF0RnpgGXSYuoESGu/VioSquYicdnHG4M9ooB2t4Plzevgl0Qvbkb2ERaRKJMAm6SFuEBM/EGE/Jgvwys7KEduyDyo+pmVsz2wK+lRXhkQ+BBaREtLCceh1bOLyQ+DNwoRuu8DpcWopS9ccenTgYOygqumYmH5RbiRLYWEcqyBHeeR0gLUUJrQs6F0kICsb60gHYsnRKGYcDrkfrybeB2QVRnDM2scz4VmCUtIhJqAieLxP3zN9I1cMMPrTrndS1fMJRdcJ+3KQauCovE/TEdOD9if6EM3C4I/ywGVpMWEYC9qW/KJAs1AZRF4n7oJ66Bx1ik2DczcBd+H66w0D7AVaKK4rEqgy9BPy6sxQfjqHfOOyksEq/GDsQ3ovnABgHbfxC/L24m4yrN5WEX3JT31T32r5WjSDPd8igu599k3sAVUFOBmXh5YqdPWoR+jJuNv7oVVbVeSf1rubwTV7daOxvjJjoZ8EcUjVCxdEo5YqdPWsTIw13nqZ2PemhjJwZTMDt5aE8jf8ddT7OFdXRjNE6fGfgg50oLaMdMvBjTkXvxF+tL4zZP7VzvqZ0WV+HMfDlgnue2NbAr+sy8H1goLUIhqkoHmInn53Bkou8Wn47Uz30e2ghZje4NYFOcoadQ9a4oLTOXXOdxJjZKqReqlveznHg+FiE7Gy/2cKaqF8WmxI2WR+Mi9QkR+4zFkcD3IvU1BX/ptDqjZnghWCSeB+np1OrqF+cgdrrjCWAj3M21V+S+Q3MK7hr8RuB+/oQZeJJYJN4bDQdH4lv/Wqq9mNQQqawLPCwtIgDr4fdz7QLM8dhe3bkIN8dBDWbinXk38Li0CNx46acE+p1EtZc3Gky8nToOVdyI6rlZu/mL8x5caQ01mIl3RstBkTTDKsdAm4m3qFvO92bcZKqiNHm6fFXUXduWE1+aVglNDRwjLaCGXM/guPM6MAl3vd5YYJ8Up8v/CdgcVx20r8ufd0TQ8ecIfRTGTHyQI4DTpEW04XucdVHqPrmjDzeKpg5Mxpnz+B7bTEVPgJKHixk06PcBvwP+2WP7Zwa2nR9Qk8qaRZZOcVyMvlEN0tHibsAVJfeV1l6U4bghimVSExpZHzc1vEUqN/kVuNFYz1RsJ9TnVXldWyQO56HPwDVEwbMr7DvKl4hIvAJ8GDcbdK6wFh/MxxUSk5xhXIRdcAa5B9UNHGQn5UWn6ZG4xggcYEvgTmkRlDeAHYGrfQoR4DB0pdfqhq+FvTsxAjdBzydjgUc8t+mFJkfip6LTwEGHgQOcXXK/Pb2qkOEHuOiwbkMTNfBewi7sHeJJUKWBQ3Mj8VNxtVC0oin3VvYC0fQZfCBRO75ufAD4Q4R+tgJu9djercA2HtvzShMj8b3RbeCx6mQYxbia+hbdCs3RuGMXw8DBmbhP1Bo4NC8STyHPqS2C3Rq4pcR+2j6Hb8ajrJqdQmYAFwj069vUVF/LTTPxFD6sxgumzHE7HJdXrjvaU3MSLAFWEuzf530+AT/lmYPRlHTKaqRh4N+SFtCFX5fY5zTfIpTyBdwX7ynSQpQwGVkDX9dze6oNHJoTiafyITVG4S3KHEPNnycUM1E6sy8wc4EtpEUAzwIjPbX1FeBET20FowkmntIH1Gx6ZY7jGOAxzzpSIaXrriqarlufx13T5+pK3dMpTbqRQrNRiX3O8S0iIfpwZUvrzOHoMjqfo1J8DlEMSp0j8ceANaVFFOBo4HhpERlYSqUcp+AKrNUJjee1cVE41DcS/wFpGTjoN3CABSX2Ge1dRTbb4l7G9hf88znCVDY8koRMIYPjqM9n6cbr0gKKUMdI/GcoWz4pJ6ncGNqi8dG4tE2I6fFvAV4I0G6qN937gQekRXShkVE41C8SH06aBm4UYwSuvkw/sJBw9U1CGDgkZhJt3A88JC2iA2t5bOt0j21FoW4mvkRaQElmSQsoQJn0iK988A44414ETPTUZjdCG+25gdsPxXq4c7COtJA2yqT5unGYx7aiUCcT1xgh5OVwaQEF+G9cGdEiVJ0IMwpnHLEKUMWIlFOruT6UPwPfkBaB3xEpb/fYVjTqYuKX4yKEVHlCWkBBypQRXavEPi3zfrLEvmXZMFI/q0bqJyTH4c7PCEENPocCPuuxrWjUwcSPAnaXFtFAihbFerDg9ncS17zBXUtFdZYl5FqQsVmEWyErNj6fBFJ9T5H86JQVgFelRVTkYdJ9iih68eS5USTrdse8ke8kfF4/NlcBO0Xsz5d5SRfsqkTqkXjqBg7pvuAqwyYZv38UOQP3vZxXFnUzcHCjhPqJk+/3Gfkna+CQdiT+Eokf/AGSfYwbwEc0Pg759EKs8zAFuC5SX5IsxlUPDcEk4CZPbU0GbvbUlgipRuJbUg8DrwO/L7j9AUP+vwPyBh6LI2iGgYN7cRsqQvRl4EtI3MAhXRO/XVqA8f/ZrOD27UWxvoOOdStDTLUfyp40s+Z4P26FH1/M9thWLQLBFE082fxPB06TFuCJkwtuPxVn4F8JoKUM8wK3fw5wSeA+NHMebmZtVYYBu3poB+BAT+2Ik1pO/CfAftIiPDIWeERahCeSupDaCD2iItXjEoqPAteX3NfXsZwPbOCpLXFSM/GkxOYg9Zea7bwJeENaRAlWBV4M1HbdrldflFkF6Lu4apA+qNN9l5SJJyO0ALW6mEjzHIU6Bykei9jkPfZT8VdfaFfgl57aUkEqOfEmvhBKkdS+lB4O1K4ZeD7yHidfBn4vNTNwSMPEx1O/VVEAfiwtIBCHSAsowNDhjj4wAy9GP3Bsxu99sZHHttSQQjpFvcCSfJL6jlhI5Zz5fHIYTrqlkLUw9Hycg78v2tSeEnOjPRIvWmQpJepq4FDjG6YLW5GOgf8LuFJaRBf6Wbq0rC8Dn+CpHZVoN/GtpQUYRgZTSGhldGAOsDOu1IFGbsXNIfD1NDcHuM9TWyrRbOKpPJIbyzJeWkAOfuqhjYNJbxr9ugN/P4R7YtL41ORrEtgiYDdPbalFq4nfIy0gMJdLCwjMvdICcnB8xf2nAmf5EBKZTotRaDXzqrxNWkAMNJr45tQ8h0W9y8+m8gT1lwr77k1a66K281yP3/VRvISCVlaUFhALjSY+12NbT6Izykgph1qER6UFRGBP4EJpERVYnPH7L+HulysiaAnFDOAVaRGx0Gbisz22tQbwzrb/T/PYdlVSGclQhKOAMdIiAjOT9EcV5V0Pcw/0BT95OBq4QFpETLSZuK8KZX0su/jwcp7aNpblQ8BJ0iIK8KcS+3wNXYFALPqAQ6VF5OQqqr/rSA5NJu6rml+36GGBp/ar0isnmSo3SwsoSNFFBQ4CvhVCSCKcAbxZWkQOYq7vqQYtJr4F8F4P7fR6/NOSI6vbo95D0gJKcFuBbXcHzg4lJCH+gbu/tD6NpJj68YIWE7+j4v4zyD6J62b8PhZ1Kua1H7CetIgS5F0EYnfqPxy0KJfh7jVNL+cba+Cgw8Qfq7j/NPJFtzFW4M7Dk9ICPPITaQElyfP08DXMwHuxDW51ew2kMqw1CMOE+/8wsGaF/SeQf0qtFhOvC3W+cT5Fs3PgebkaFwVruBb6aWhELh2J/6bCvntRrCbC+hX6Mpam6KosKbExcJG0iMToQ0f5gX7SKPngFUkT/3yFfdcDLi24z0YV+vPFX6UFeKLqOwytjADulhYRmH8Ganc73PqZ0tyLW5i5MUia+Okl9zuRciuydKoZERufs1Gl0PDoXIVuE62G4womGeW5Hh0pjRnAjdIiYiGVE/9Jyf22pfzJeUfJ/XwyR1pARaZKC/BAtzHidZxFK4WGPPlkXCG9jWRlhEcqEt+vxD7fJv1v1+ulBVQk1aJP7QydVDYCecOpI33IBy0TaMC5lTDxMnnh84Cv+xYiwLPSAiowW1qAJ9onfY0ifgrlLHSkHGKwm7SAAWpt5BLplPcU3P5PwGdCCDFyMwx/dW2kaaVThhF/zP403GSZptBrAeTY1HYIYuxI/H9K7PM+7yqMorweoY9ZxEnXtFJaMT5TO/swaOB5KwmmzLq4ioKa6Ad2kRbhm9iR+FsKbl/Lb87EmBSpn48D10bqK/bj9dDruI5F0IZSZgRZDObgFozQUkupMjEj8fkFt0+haloTKFrxrwwtk4sxzjimgS9EXyDyRuD2R6E/B70EuFJahC9imfi7Kba69rG4qml1Im/RJU28HKEPbSbni/m4675ppFIbaEdqspZvLBN/vMC29wDf9Nz/6p7bK4P0cKsyhF6ncHLg9qW4CdhAWoQA2iPwoUwAXpAWUZUYJl40Gtk4gAYNdVNipCV8EvqGfJj0FpPIw2m4wm5NI7Xru8WqpD30N8qLzSJReKhHaw21xH2tXBSDf4/QR4p1yLNYFXhRWoQAC4HR0iIqMJKEhyBKVzFs5xMB29ZQ2ewpaQEF+M/A7Xda73R44D5DM4ZmGvhtVDdwLe+LUksHAeFNvEjBp18EU+FyX0Y+yhYmy8sJdB4hMSVwvyHpo/riJilyPfDBim2cC2yKnig4OSPv6+8Pqjlv46FP4FPIF8DScpFmEfoi7nYcZqJ3/cZelD2vUmYxD2eaVdmC6iWJ57PsC2AtJprK/Ro0Et8853YxSsRKG3gqXBy4/V43RpMMXBIf78H2prqB/4vOI3i0HFMtXyaZhDTxPKmUBTQzj6iVvaQFJEQVs5FeFrEK3wQu9NDOm3r8bn8P7fsgCSMPZeJ5X3SsHah/bSyQFpCDowK3ryXC8kHVz5LqS9y1gGM8tJN1/H4KnOyhHx+oN/JQJr4wxzYalnKKhfbhhSsDJwVs38eNr4E78PNlFHoSVSh8BCN5j9+XiDNjOA+qjTyEia+VY5t5pL9AQhHyfKlJEjqldVzG70cF7t8Ht1J9JEaL1CLx8fgxsqJfgCt76NMXao08hIlfkmMbH2/H86Kh7Odj0gJ6EPpGyXPjahjH34uFwDYe2+s0Tl4z93poo+wTjKY0nEojD2HiEzN+/5UAffZCw5R7zZF4yCj8xJzbrRFQQ1WW4L+QVUovNiUi8KG834MGX6hbItK3iW+SY5u8N7Yv1orcXye0ztZcIXD7eb+wNadTVpIWIIgGAwd4APi/HtrxwWTcEEs1+DbxuzJ+L/FotKdAn0PRGom/GrDtIk9A04OpKM8swl2vMeZGdCPvYghVDXwJfo/f/0NPmVsfQyy9EbN2yuKIfbWjIZ0SezHePISOwv9YYNuxwVSUYzFupaE6ksfEqxr4QsI8wbwzQJtlUZMf92niB2b8fjWPfRVhjFC/7WhMp4SMwjW9jCrKIsJfq5KjU7IWZ6lqTs8TdjEMDfdzCxVG7tPEf9Tjd9d57CdFQi+JpYk8o5O08iTwtgj9SI4T79V3VVM6A3hrxTayeAw33FML50kL8FkAq1dDkpGZhm9LbZFpyGNS5rNqOEcQ7zxNxeXcJehWAKvqObgQ2LdiG0XQcs2AWzlM7GnbVyR+Qo/fNWlmZgpsGbDt1MY/txPzi1YynbJKh59VNcRTiGvgoCswEn3h6svEv9zjd02amZkCtwdsO9W0UWxDkPyyGzoypqqBbwp8sWIbZdGUps1btdU7oScdbB24faMYmwVsW1NkVAQJ3ZImfl/bv6sauPQ53w49aZVZhH2h2xUfkfivevzuNg/tG/74baB2e73UzqLT433dkVyPsrUUWuoG3kLDEGIQnHXsw8R36vLzL3louyqpFRoKyX4B2z6owr7ST2tJr3RegiOpj4FDsfkItSTkZB8N9YA1T+eOzU8CtVu1sp903ZSRxB8mJjnEsEoq57foMnBNiC32XNXEv9Xl5+JjJwdYS1qAErYP2HbVZbo0MIO41S5TKoDV4jiyi9s1mSOlOq56MX2ty88/U7FdX2ia3SXJrwO16yMqi/m01L4w79CUwiLiRZmpLQph0Xc2N0t1HCKd8vUAbZZF+lFdA6G+UB/11E7WghE+aV+Yd2SH378WSUdK72q0G/gUaQHSVDHxbosJfLtCm76xnDj8OFC763hoQ7I283Msa+TLAXdG6DuFdMq96Ddw0DFWXHSB8Som3imCOqNCeyGQLPmpgSqjRnpxsYc2xuNqM0vyHLDrkJ9NJPzEDe0zW08ANpIWkRCXSnZepXZKpx21fXP/HVfXQJpNkXl7HWoiRNXz/GV6l2oIRTfdH2LZnOZHgN8E0jETmBao7apou4d7oWGiz47A1ZICYtYTl0BLxLOWQJ//EajdT1Tc/zBkDLwX/wW8d8jPbgjYn5brcigpGbiWdVlFDRzKm3in6dtZdYol0HKzSFxw3wvQ5h3ALyrsPwo4zY8U7/wF2GXIz0JFetpy4jeTloGDn8Wbq6KiuF9ZEz+4w88eqiKk5sSeGvyHQO1WndijZXmtbvyKZWca9yorURZNQwzXQf7dRFGulBYwgIrifmVNfOgU7k6mrgEtEU9ME1+HMC+lzq2w75vQkb/Mw8nAoW3/3wn4vuc+tAwx7MPfUNFYTMXloaVR8+RS9sXm0J3UfKAhvICeESqxjpHGl5laDLzIZ/gUcFHb/98M/MOTjruATTy1VYb/RMcC4mXQcC3NQtEarGUi8fcM+f/jPoQYXtg2ULtZ66f2QsNNV4afA7e0/d/nmqSSkfirmIFXRY2BQzkTH5rMX9uHEMMLoUZUlE2laLnpyvIh4Ni2/6f+eUDH5JgyVAkkfKJhyPJSlDHxodO4/+lDSCAWSQuIyMaB2i2bRqmD4QF8E9ij7f8+InLJSFyylnlZLqBazXpfvBPBtTS7UcbE22ezHeNLSCAWSwtoY1Lg9u8O0GbZVcVTe1mWxRUM1gRageqjf7QMfU2BC4D9pUUMoHJ0VdXJPjGLF5VhobSANkIeq98FanebEvvcQz2rR36bwRz5RlQbsaJl1JR2vooeA9c6eKP2MzYfkxbQRqgVbHYG/i1Au4eU2OdiYIJvIYr4EIP1gb6Ai8rLoGmcuFYmoKeY3u7SAnpR1MTbv40u6rqVHh6RFhCBXwZq9+yC22+FcDW3SBwKnDrw77L5cYvEe7Mp7olOA58GZkuL6EVRE9+n7d+f8ykkENpMfKzn9v7Hc3stij46Hkz5/HmK/AeDlRz7WXbYbRYWiXdnR+D30iIGuAE4X1pEFkVN/Kdt/37Bp5BALJAWMASfRrc78BaP7bWYU3D7KcBZAXRo51MMzuz8q6SQGrEbeqbUQyILThSdsdna+CKWjsq1Mgp9b5R9vSDRMjMzpaGEIV5OHQWcVLB9yWM2D5eu0MYGwAPSItpQ+yJzKGVfbO7rVUU41I3pBM700EYoEyi6EG5KBh6Kk4F/H/i37xorIdCYj78FM/DSlDVxu3nLU2bURzshq0X+tsC2dg0MMhOX3hqBK/Zl5Odawo3cKkPR9xviFPlWXn7g7/tDCGkY91Cu0uDlwHpelQxSZDqxGfiyzMZNuNI8g1kbWlbeapFUBN6iSCTeWnRYRSH0xJkATC+4z3TCjlfNm3oyA++OFYPLTz9m4F4oEon/DTdmUtuLwiyeRNfF0uJ83BDI23Js+xphp2rnvYAfDKjBaAaj0TWTGhI2cCieE1c/ZrIDp0gL6MGt9J7UMBUXsYQ08Bk5t5tK/BWKjHrxHczAvVNltftUGA4skRaRgwXA8Ti9E4kzhHMh8O4c200nzS/woWi4YaVvuHsJs/JTFqcDnxfotxcarofKNMHEQf7G0UqeiziVL8E8SN+0Gq5DCRPX8LmHIn0teENrAazlszcxKpLnBfUw6mPgknwfnUYWmi+j83PXxsBB58B/gANw07//5qm9F4FVPLVVB14n30rdr4cW0gCeBt4uLUIAjeZ9DfAxaRG+0RqJHwwc5rG9FIp1xSTPk47Gm7AqsYOWfppn4Aeg89q5ihoaOOg18XEUH0fdi595bCt18kyt13gT+iDWsmg70/kYHki9Kxj2A+dIi+jAIcBO0iJCoTWdAm4Ks+GXiWRPra+rgYMz0BcD99Hp+P2Lek/HPxY4WlpEF1YEXpEWERKtkfgbAdr8XoA2U2Ie2QauMYrySchI/D10NvCPUF8DH4X7zFoNvI+aGzjoNfGrB/7ezmObR3psK0Wyyo+Ox+Uz60yoSVP3s2xN8f1xJvKbQH1KcwC6Z2/XagRKL7SaeGvkxA6iKupDngv63uAq5AmRPuwHNmz7/5dwx/unnTdPnvHozX2Dy383xsBBr4lfN/D3oT23Kk4To/GsC3oV6p0Hb2ekx7b+i6WP2z24Y32yxz5CUPYYbI77vJq/7PsovjZs8mg18YcDtdu0vPiBObZZHFxFd64j3LnuhI9IfEucmW3T9rNVgI09tB2Doue7Zd5zA2jxSaOi73a0mnhItBXgCcX5wLkZ20hH4NsB90Xsr2pO/Gng9rb/748zj5cqthuTvC93R5OGeZ9Mgw0c0jDxvTy3l6fgU+osxpUN7oX0S8zJA39Pi9hnWRNvTWBpTdy5hnTz3lmjNSbhPmsKwc443DuIRpOCiZ8QoE2fq85r40JgtYxtdkH2xdR1wM0C/ZYZYvgsg8fqDJx5pzzzr9viH606JzdF1FKWP+POQ8ilCpNBs4mfPvD3mgHa3iZ7kyQ5l+xFrMfj6tJI4nPoaBGKmPi+OFMbiTO2Pvy/aJdgUdu/j8B9xn7CBEsh6APWlRahCc2laN8GPDPw7xA5r62oX0Se5zhJn/ChGmPqOZDs9wSrAafhnlZuxC2a4XuWp/Q5SJVG5767oTkSf7bt32sHaD/PsmgpkYKBjxXuP2t0yvK4Er3zcAtSf5zw0/SNbPbCDLwrmmuntDMHeH+AdvuQN7aq3A1skmM76c/5DG5NUUmyUnOvATNjCDFycR7wGWkR2tEcibezYfYmpflRwLZD82vyGfg3A+vIwzukBRhJ8UHMwHORiomH5CDg99IiSnAG+coS7A4cE1hLFh8R7r+FLXKhnytwT8h3SAtJBe0m3m6uuwfsZzPc2N9U2Jz8IyUuDykkB9egpwhUqAJYhh/6gD2kRaSGdhM/q+3foc0olbG/fcDvcm4rnQcHXcc11qIQRjFWx15clka7iV8Uub8+lh5Hq40iF7oGA9d2Y/osgGVU5wTcNdJtApKRA+0m/k+BPt+GvvHjrYs9L5eGElKAC6UFdGBVaQEG4Coh9gFflRZSBzRP9mnRLnBN4PFI/f4M2CdSX91YhPtSKcIW6HgplPdLJ+YF+BvkX7IOo7kvWBcBY7Cx915JzcQh/iO6xAFaAqxUcl8NJ1Rr2ucO3NA1aTSco5gsJruej1ES7ekUgAeE++8DrorY3zTSNvCsae2SaFhpXrp6ZGz6MAMPSgomPjS3ur2Ahp0I/wQwcaCPy0ru/12PWqqQZyEKKaRGp2yOS89pXtbMJ6/jSixoe7FdS1Iw8QuG/P84ERWOPmBHj+09PNBmH9kr0ffiCHQsPaf9po35YnMKgxUC5yL/fiUmxyNfYqExpJATB/m8eCdWAF4tuM8TuBKnN3rUMQkdNaD3odyQ0JgX4MvAygHbHwE8iBv3bAwyF/gBOkZN1Y5UTTzmKJU8/AJX8a7FM7hlx+bjIuxZwD8C9a3hBM4DNi25b2z9IQKAHYj73iR1zgcOx0apeCEVE/8LS5ejvQZdMwGl0HLyqhhjqiY+HWdGRjUWArvhAgGjBCnkxGHZl0ESLze1sZW0gAGaVI9kc1yd+37MwH2xBnAX7pj+Abu3C5NKJP5ulk2faMiLSzEKeFJaBK46YtUXzdoj8XVxL6CN+EzApSWNHqRi4rDszf4jXBnZJqLlpPn4ItVo4qNxL+PWCKzFyM+mWMqlI6mkUzrxWWkBQjwoLWCAbaUFBGA27ktlIWbg2milXJoauHUlJRM/W1qAAqYA60uLAJ7G7zBJSTZncDz3rsJajGzOxp0r6Tr5akjdxL8WXYUs10kLGGCUtICSzB/4u92458rJMSqwO4PncLqwFlFSyolD5/xpU15wajlRvo+3ls9lpM/5wKelRcQmpUi8ydwjLWCAT0oLMIwezMAFBedJC4lJHSJxDTWiQzKOwTSANCGeepK6AI2kmMGytZdqR2omvi1wQ4ef1zmlouUEhTrGWj6fUV8eBtaTFhGK1NIp3VZN3zmqinjcIy1ggLOyNzEMtYzFBQtHSAsJQWqROHSP3OoWja+CWxFFAyGPbXIXoJE8tUqzmInrRcuJCXlcm7zepCHPaOC/pUVUJbV0CsAuXX7+i6gqwqJlVuaMwO2PDNy+YfTiCVyw9B5pIVVIMRKHekfjWwG3SosYIPTxTK241CXAU7hVa+4DFgz8/42c+2+Fe/rYER0rMRmDPI5bpyA5zMT1oeWExDiW44F7I/STxWLcRJFLcQb9XIQ+tZxnY2n2AK6QFlGEFNMp0H0wv+aV1vMwW1rAAIdE6kdi4eL5uFXv+9r+rAZ8AbcKUwwDl6Svw58xuHN+LnqeAqW4HPiVtIgipBqJQ/2i8eHAEmkRwGk4Q4vB0cCxkfpqoeX6kLrxqnz+7wOHkW7wV5RpwGXSIrKoo4mnOnxIy4mIZXKXAp+I1Fc7ZuL+OIhmVBfVcs10JOVv1G4LJae4bFa3ETexGROhj8twBiZh4IZffsjSaZkfycoJhuqJQilH4lsCt3f53URcfjMVtJyEkBHHDHQUJtISVdUhEu/FUcBJkfqKxbnAgdIihpKyiUPvG0HLzZqFlhMQ4nitglsLdMUAbZdFy3VRdxNvZ0vgG9RnEWQt1xCQdjolixHSAnIQ+6VeN0KkUa7EDd3TZOCGDHcAH8OZXx3Gx/cDp0qLaJF6JH4jMLnH71V9Y3ZAw8H3XeHtT7iCQ1rRck00KRLvRGoTvTqxAFhbWkTqkfjR0gIqcKa0gAF8GfgPccaU18DV5RaNqDzC4AvRVBmDgkAs9Ugceh/Ea3CPcRrRcOB93EBZT0PtfBS4vu3/fwdW96ChCFpMo+mReCd+B/ybtIiSbArMk+g49Ugceh84rS9SXpYWQPWJRQfjjCjLwH8PvBdnHtcP+V1sAzd0sxnuOnlGWkgJ7sKNyIlOHUx8x4zf/zCKivwMR8fLvpVK7jcJZ969Fop4mcEXWZsBfynZl9FM3kGaSy6ehMBghTqkUyD70VTTI6SGA152VfAs7XsDP/fYXgi0XAuWTsnHD4HPSosoyDxceiUKdYjEIfslmZZofHNpAQMUNfB+upvOPAZfUBUxcAlSfExvOgfhrq3nhXUUYRMifknXJRKHNKJxDQd7OfLXv74Ld0F2wke0Eft43ANsHLnPblgkXpwryU6faiP48a5LJA7ZJTQ/H0VFdz4l3D+4NEoeAx+GM5lOBr4f7sKM9rjokUXSAoxK7ER6Jh78y7pOkTjojsY1HOg8n/9iYK8OP18dt4qNT2IfkyuBnSP32Q2LxKuh4X4qQrDjXqdIPA9SlchmC/XbTtbb/g1xN0a7gR/MYL7bt4FLYJF4fegj//wEDQT70qmbiWfN4Dwliopl2VWo33Z+0+Xn78JdYPe3/exY3E2i5YWwL16RFmB45WbSSusFMfK6mfjxObaZGVyFbH+deGuXn/8ct+J3i5k48/5maEFCLJYWYHhnHmlNGnvBd4PDfDeYANMi9jUscn/deL7Dz15icMLPy7gb4aVYgoSwdEo9eQoXfKSQJ18VuBPYwleDdYvEAbbOsc1rwVU4/hapn16sOeT/E3AX+0q4hTP6gJWpv4FD/RdBbjqpvLSdCJzjq7E6mvhtObZZjjj1xjU85g1dxm5rXC5xPdzF1CQsEq8/qRj5Ab4aqqOJg1uxPYvQN/T0wO3nYVyHn52Je6svXctZIpVnkXgzSMXIvaR/6jZOvJ08HyzE2Oci/YdG88U8Crd0W0w+iFtlRgM2Tjw8Gu7BPFQ6J3WNxAH2z7FNKBPRGoVrYgeBPh8R6LMbVUsBG9mk8oV1Y5Wd62ziP8253V0B+j4/QJtFeUhaQAbrCvRp48Sbh9TckCJMxi0qXoo6mzi4BQmy6FbgqSzjPbdXBq2rGbXj+7jnoQkjcIyl+SLy73/yUHoOQ51z4i3yfkBfj14aDmgKj5FNXpoN3Nh8icVBNB2DmGi4L7N4O/Bs0Z3qHokDfCnndrM99KUhD72HtICcaBh+aTSHFL68StW7b0IkDvGi8ddwY9AlSeFihWav6gMWiUuwFrBAWkQGn6XgRKAmROKQv3phVWORNvCvC/dvGJp5TFpADn5UdIemROKQ36A/TbnRJWsjvyBwSlGWReIWiUuh3fS2pcCwwyaZOOQ/eWMpPqZYw4FM5QYdjsw4aU3H5wVcMaTYaDoGUnwOOENaRAa5z1NT0ilFKTokyYYVFiNG3RrD6MaZ0gJ80jQTL1Kvo8hQHw2Te66RFlCAMdICjMazobSADHLP+m6aif+zwLYjyV9pTGLiSjt/F+6/KBqeXIxm86C0gAy+nHfDppk4FMsJngPsnbHNlApafJFaZDtBWoBh4Moxa2Vs3g2baOIAJxfY9kLci7huaEil/ENaQEEkJkXNE+jT0E0K0/EzaaqJ553F2aLXSIo1qgjxQEq58BYSx+xWgT4NIzhNNXEoPtSq0xBCiXKqQ0lpVEqLkQJ93ifQp6GbWqT1mmziUDyKHbo251W+hDQMifHRcwX67IUtFSfPPdICepB7HkXTTbxoFLsc8GgIISUpkttvOqVLfRqGAH/Mu2HTTRzg4ILbjyF/LZbQFM3tN5knpAUYqlheWkAGF+bdsGnT7ruR6kFIdQp10+umgHuikxgaqu04SPEI8F5pET2wafcFSfHCPk1aQElGSQswDHQbeCHMxAf5gLSAgnxBWkBJNCycYTSb+dICMlhYZGMz8UH+IC2gIUiUKHhSoE9DL9oDiYlFNjYTX5oU0yqpkXs6sUdsjLjR4gRpATko9BLeTHxZVpAWkIP9pQVUIG9RMZ+cK9CnoZPchaWEuKLoDmbiy/IacLa0iAwukxaQGFY3xYA0RqGdVXQHG2LYHc0HJuW0jw0vdNgQw7isBjwvLSIHhc+PReLd0XqxPy4twDAS5HlpATn4YJmdzMR7I1GoKYsvSgswjMTQ/FTdzh1ldjIT781zwHHSIoaQcj58kkCfVmiq2ZwiLSAnR5bd0Uw8m2OA16VFtFFkiTltfFSgz9w1KIzasTV66hxl8b2yO5qJ50N7sZxUWF+gz5sE+jR0cIu0gJwcUmVnG51SDOmDdShwhrCGKkgcv+WANwT6zeJBZL7UtL6w9430vVqESufEIvG0uFpaQIJoNHAjLDdKCyhA5S9VM/G0+Iu0AMMbmt6z1ImLgcnSInJymo9GzMSNOjNHWoARlVOBvaRFFMBLJVIz8fxMkRZgFCaV4WVGdaYCh0uLKMAavhoyE8/PPsL9pz7K4sMCfd4m0KcRn8OAWdIiCnAhHpcLNBPPj7SJp3SRdkLbpClp7IWrHw4jvVWu9vXZmA0xzI/0gUp9aJgVvlqau5BZIEPzMSlKigbu/fgP892gYSjhRGkBRlBew80BSIkgX6CWTkkH6SeBKkjMeL1UoE8jPMNx90JqBn50qIbNxPOhZWRKP/AZaRElmCrQ570CfRrhWSItoCTHh2rYTDwfEoWbuvFj0pv0E3tJtqcj92fEIdWn0aDvIczE86ElEm+xNu6CvlxaSE4mRe5vt8j9GWG5FjPw7h3Y6JRcaD9IzwNvlRbRg9jHL4URGDY6JZvRwEJpERWIcqwtEq8Hb8EZ5enAyrJSlmFC5P7uj9yfEYY9SdvAV4zVkZl4vfg88CLwE2Ed7Wwdub8Zkfsz/PMacIm0iAqsDrwSqzMz8XqyHy4yf1BaCPHrn98Vub+ypDrKIiTHkubwwXaGAU/F7tCoL+vjboolwErCWmJQeokrQ5QVcNdo6kHlKggsn5j6QTPysSLOzPuBnYW1hKT0YrOGGN8HXiV9L+oDXpLoOPUDZxTnlzgz/1WEvtaK0IeRJlvirkMvNbWFER3xYybeXHZiMDrfM1AfMSs/TovYl1Ge1vua26WFeEJ8yKaNE89HUw7SacDZwCOe2ot53MRvpoLcQvyROyB3nFbGjZyqEyquOYvEjXYOBx7Gme+pslIKkfqCGXWnHzPwYJiJG904HHfzvSasIw8SqwYZ2bxE/Z5iH0CRgYOZuJHNcgzmzvvJX5HwzGCK6kFdV/YZzeC1UrdhrX3A+6VFDMVM3CjKLAZv0pnAiC7bHRJJz6RI/Ri9mYK7JlKeKt+LkdICumEvNvNhBykfY4DHcJPIXo/Up6pH2wLcCEwW6Nfn8RqFe0E71mObGlF9jVkkbvhkAe4LL5aB7xGpH2NppuLO85PU28DnotzAwUw8BdYgvcVgY3GFtIAGMZ7BNNosYS0x2AvYQlpEHszE9fMEblbbRGkhyviYtIAGMA6XLumnWcvd9ZHQGq1m4vm4SrDvIwb+/i3u4rLqd45rpAXUkOHAdOBvOOOej8yEJCm+QgLpk6FYFcN8zAN2FOr7+iH/XwkXIc0X0KKFN0sLqBG7AHOkRShgVRKdkGSReD6CrVSdg+EdfvZHXMTwZGQtWngVFyneAJwEbCwrpxRSX8L9Q/403cD/iruXkjRwsCGGRZA6UJOBm3v8fjpwfhwpyfEozqRm4dJR0Ws998BuPHm2xy3CnDRm4vmROlC74srHZnEOcEBgLXVkMS4qXgTcN/D/53BPOc8N/P913AzL1r9h2WGU7avRDMct0TUOt8boeNwoo/WDfAKjDMnlvrthJp4fqQN1CK6yYF7shBpGd/YDfiYtwieWE8/PWUL9jim4fR81ijIMwxNX4e6LWhk4mIkX4VyhftcquV8fcKBHHYaRKiNxi6DUEjPx/Nwn1O8aFfY9F2fmTR6OaDSXfXDX/3PSQkJi48T1s6qHNjYY+Nvy5UYTmAdsKi0iFhaJ68fniIZWvnyxxzYNQwsn467vxhg42OiUovwc+KRAvyFeVI6iuZOFjPrR2Jf5FokX4wRpAR55Cnfhqy12bxg5GEeDDRzMxIvygFC/owO2/Rw2LNFIj71x1+xD0kKkMRNPgwmR+mmZ+XWR+jOMorQi759LC9GCmXhxzhPoc6vI/W2Hu1HmRe7XMLoxBou8O2IvNouzMvErns1FdpWR8TRrUQBDB68D78a9vzG6YJF4cV4S6HO8QJ/t3IebOGEYMTgNF3Uvjxl4Jmbi5TgiexOvrBi5v6EcC1worMGoP613Ml+QFpISlk4pT+wDJzV6ZE/gEqG+jfrzBrA2bkk4owQWiafD5gJ9jsAM3AjD/bjAZDnMwCthJl6eSZH7Oyxyf+AWSjAMXzwNbIszb+n3PLXB0inVqHNKxS4Mwwdzga1xaRMjABaJV0NizHgMzMCNqrTKwG6BGXhQzMSr8ZnI/Y2N0EcsA18dd5PvGKk/IzwfZXCEyUXCWhqDmXh1/hGxr+mB249l4GMZHP97NYM3/ljc6vRGGizElYRonb/rZeU0E8uJV6cP+Ffk/nyzFXBrgHY7sSbweIHtD6LYQtFGOP4FHA18W1qIMYhF4tWJ/S34Ls/tHUY8A59EMQMH+CGDkV4fMA1bbi4m5+KWCOwD3oQZuDosEvfD1sAtkfr6PbCZp7bOAQ7w1FYWpxNmmOQInLFvQrzPUlcWABcAlwKPCGsxcmIm7o+YB9JHSiWm3tuJX4lxXZypHxm535Q4DjgReEVaiFEeS6f4I+YY7jsr7DuTuAb+eeIbOLhI8ossnYpp//Mx3LGoOw8De+FmRg49BsdgBp48Fon7JebBXJFiN+BUYFYgLd34MWmmOHYGJuNKHUwkjWBnEXA4ruLkfbJSjJiYiftlOLAkYn95ov8pyKzUc8NA33VmOLDqwJ9huBRO6/+jcGPhRwxstyKwVkZ7TwGLB/5+CjeEr/XnOdzC1q9gk2eMNszE/fMobhWSGMwHNujw8xG4RZ2louBQLzENwxiCmXgYmnxQtweulRZhGE0hhVxfisSYHq+RdTADN4yoWCQejqYdWKlFKwyj0VgkHo4mmVqTPqthqMJMPCx1X1x4DmbghiGKpVPC8xpuokXdOBBXV8MwDEHMxONQt4O8HDZW2TBUYOmUOKwoLcATN+HSJ2bghqEEi8TjkvLBngj8VlqEYRhLY5F4XCSmv/ugDzNww1CJmXhctpMWUJBDsNEnhqGaYdICGkgf+tMq9wIbSYswDCMbM3EZtBr5AmBtaRGGYeTH0ilyaEtT7IMZuGEkh5m4LBqM/AScjoukhRiGURwzcXn6cGmM2Jw10PdXBfo2DMMTNk5cDxsDdwfu42lgR+CuwP0YhhEJM3F9hDghs4B9sUVxDaN2WDpFH33AlZ7a2nSgvY9jBm4YtcQicd0UPTnzgb2w1c4NozFYJK6bvoE/h3b5/TXAuLbtNsAM3DAahUXihmEYCWORuGEYRsKYiRuGYSSMmbhhGEbCmIkbhmEkjJm4YRhGwpiJG4ZhJIyZuGEYRsKYiRuGYSSMmbhhGEbC/C/Iga0IJRuekgAAAABJRU5ErkJggg=='

const WEEKDAYS = [
  '일요일',
  '월요일',
  '화요일',
  '수요일',
  '목요일',
  '금요일',
  '토요일',
]

function translateAuthError(error) {
  const message = String(error?.message || '').toLowerCase()

  if (message.includes('invalid login credentials') || message.includes('invalid credentials')) {
    return '이메일 또는 비밀번호가 올바르지 않습니다.'
  }
  if (message.includes('user already registered') || message.includes('already registered') || message.includes('already exists')) {
    return '이미 가입된 계정입니다. 기존 계정으로 로그인해주세요.'
  }
  if (message.includes('email not confirmed')) return '이메일 인증이 완료되지 않은 계정입니다.'
  if (message.includes('password should be at least')) return '비밀번호는 6자 이상 입력해주세요.'
  if (message.includes('unable to validate email')) return '올바른 이메일 주소를 입력해주세요.'
  if (message.includes('email rate limit exceeded')) return '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.'
  return error?.message || '로그인에 실패했습니다. 잠시 후 다시 시도해주세요.'
}

function toIsoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function normalizeLunarSolarDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day + 1))
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  }
}

function getRecurringOccurrenceDate(schedule, year) {
  const month = Number(schedule.recurrence_month)
  const day = Number(schedule.recurrence_day)
  if (!month || !day) return null
  if (schedule.recurrence_calendar !== 'lunar') {
    const maxDay = new Date(year, month, 0).getDate()
    return toIsoDate(year, month, Math.min(day, maxDay))
  }
  try {
    const solar = Lunar.fromYmd(year, month, day).getSolar()
    const normalized = normalizeLunarSolarDate(solar.getYear(), solar.getMonth(), solar.getDay())
    return toIsoDate(normalized.year, normalized.month, normalized.day)
  } catch (error) {
    console.warn('음력 반복 일정 변환 실패:', schedule.title, year, error)
    return null
  }
}

function getRecurringScheduleInstances(schedules, years) {
  const result = []
  schedules.filter((schedule) => schedule.recurrence_type === 'yearly').forEach((schedule) => {
    years.forEach((year) => {
      const eventDate = getRecurringOccurrenceDate(schedule, year)
      if (!eventDate) return
      const isYbDebut = schedule.recurrence_key === 'yb-debut'
      const title = isYbDebut ? `YB 데뷔 ${year - 1995}주년` : schedule.title
      result.push({
        ...schedule,
        id: `recurring-instance-${schedule.id}-${year}`,
        sourceScheduleId: schedule.id,
        isRecurringInstance: true,
        event_date: eventDate,
        end_date: null,
        title,
        calendar_title: isYbDebut ? title : (schedule.calendar_title || ''),
        details: isYbDebut ? `1995년 8월 24일 데뷔 기준 · ${year - 1995}주년` : schedule.details,
      })
    })
  })
  return result
}

function App() {
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loginError, setLoginError] = useState('')
  const [isSignupMode, setIsSignupMode] = useState(false)
  const [signupMessage, setSignupMessage] = useState('')
  const [showAuthPrompt, setShowAuthPrompt] = useState(false)

  const [schedules, setSchedules] = useState([])
  const [scheduleLoadError, setScheduleLoadError] = useState('')
  const [recurringTitleOverrides, setRecurringTitleOverrides] = useState({})
  // 일정과 반복 기념일 사용자 설정을 모두 불러오기 전에는 기본 반복 일정이 먼저 노출되지 않도록 한다.
  const [initialCalendarDataLoaded, setInitialCalendarDataLoaded] = useState(false)

  // 날짜 선택 → 일정 목록
  const [selectedDate, setSelectedDate] = useState(null)
  const [selectedSchedules, setSelectedSchedules] = useState([])

  // 일정 목록 → 특정 일정 상세
  const [selectedSchedule, setSelectedSchedule] = useState(null)

  const [page, setPage] = useState('calendar')
  const [infoSection, setInfoSection] = useState('home')
  const [archiveTab, setArchiveTab] = useState('recap')
  const [archiveYear, setArchiveYear] = useState('all')
  const [archiveSearch, setArchiveSearch] = useState('')
  const [showAllTopSongs, setShowAllTopSongs] = useState(false)
  const [focusedArchiveScheduleId, setFocusedArchiveScheduleId] = useState(null)
  const [archiveAddScheduleId, setArchiveAddScheduleId] = useState('')
  const [editingSetlistSchedule, setEditingSetlistSchedule] = useState(null)
  const [setlistDraft, setSetlistDraft] = useState('')
  const [showYearRecapModal, setShowYearRecapModal] = useState(false)
  const [setlistSaving, setSetlistSaving] = useState(false)
  const [ybeezPolls, setYbeezPolls] = useState([])
  const [ybeezPollResponses, setYbeezPollResponses] = useState([])
  const [pollsLoading, setPollsLoading] = useState(false)
  const [pollDrafts, setPollDrafts] = useState({})
  const [pollSubmittingId, setPollSubmittingId] = useState('')
  const [editingPollRespId, setEditingPollRespId] = useState('')
  const [editingPollRespDraft, setEditingPollRespDraft] = useState({ answer_text: '', comment: '' })
  const [showNewPollForm, setShowNewPollForm] = useState(false)
  const [newPollForm, setNewPollForm] = useState({
    title: '',
    description: '',
    poll_type: 'free',
    optionsText: '',
  })
  const [pollSaving, setPollSaving] = useState(false)
  const [guideImages, setGuideImages] = useState([])
  const [guideLoading, setGuideLoading] = useState(false)
  const [guideMessage, setGuideMessage] = useState('')
  const [guideUploading, setGuideUploading] = useState(false)

  // 일정별 공식 정보 및 관리자 수집 후보 검토
  const [eventInfoItems, setEventInfoItems] = useState([])
  const [eventInfoLoading, setEventInfoLoading] = useState(false)
  const [detailTab, setDetailTab] = useState('basic')
  const [eventInfoSearch, setEventInfoSearch] = useState('')
  const [eventInfoCategoryFilter, setEventInfoCategoryFilter] = useState('전체')
  const [expandedInfoIds, setExpandedInfoIds] = useState({})
  const detailSheetRef = useRef(null)
  const [eventReviewRuns, setEventReviewRuns] = useState([])
  const [eventReviewItems, setEventReviewItems] = useState([])
  const [eventReviewDecisions, setEventReviewDecisions] = useState([])
  const [eventReviewLoading, setEventReviewLoading] = useState(false)
  const [eventReviewMessage, setEventReviewMessage] = useState('')
  const [eventReviewDrafts, setEventReviewDrafts] = useState({})
  const [calendarView, setCalendarView] = useState('month')

  const [calendarCursor, setCalendarCursor] = useState(
    new Date()
  )
  const [showMonthPicker, setShowMonthPicker] = useState(false)
  const [monthPickerYear, setMonthPickerYear] = useState(new Date().getFullYear())
  const [monthPickerMonth, setMonthPickerMonth] = useState(new Date().getMonth())

  async function loadGuideImages() {
    setGuideLoading(true)
    const { data, error } = await supabase
      .from('guide_images')
      .select('id, title, image_url, storage_path, sort_order, created_at')
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true })
    if (error) {
      console.error('이용 가이드 이미지 불러오기 실패:', error)
      setGuideMessage('가이드 이미지를 불러오지 못했습니다. Supabase 설정을 확인해주세요.')
      setGuideImages([])
    } else {
      setGuideImages(data || [])
    }
    setGuideLoading(false)
  }

  async function uploadGuideImages(event) {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    if (!files.length) return
    if (!isAdmin) {
      setGuideMessage('관리자만 이미지를 등록할 수 있습니다.')
      return
    }
    setGuideUploading(true)
    setGuideMessage('')
    try {
      let nextOrder = guideImages.length
      for (const file of files) {
        if (!file.type.startsWith('image/')) throw new Error('이미지 파일만 등록할 수 있습니다.')
        if (file.size > 10 * 1024 * 1024) throw new Error('이미지 한 장의 용량은 10MB 이하여야 합니다.')
        const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
        const storagePath = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`
        const { error: uploadError } = await supabase.storage.from('guide-images').upload(storagePath, file, { upsert: false, contentType: file.type })
        if (uploadError) throw uploadError
        const { data: publicData } = supabase.storage.from('guide-images').getPublicUrl(storagePath)
        const { error: insertError } = await supabase.from('guide_images').insert({
          title: file.name.replace(/\.[^.]+$/, ''),
          image_url: publicData.publicUrl,
          storage_path: storagePath,
          sort_order: nextOrder,
        })
        if (insertError) {
          await supabase.storage.from('guide-images').remove([storagePath])
          throw insertError
        }
        nextOrder += 1
      }
      setGuideMessage(`${files.length}장 등록했습니다.`)
      await loadGuideImages()
    } catch (error) {
      console.error('이용 가이드 이미지 등록 실패:', error)
      setGuideMessage(error?.message || '이미지 등록에 실패했습니다. Supabase 권한을 확인해주세요.')
    } finally {
      setGuideUploading(false)
    }
  }

  async function deleteGuideImage(image) {
    if (!isAdmin || !window.confirm(`'${image.title || '이 이미지'}'를 삭제할까요?`)) return
    setGuideMessage('')
    const { error } = await supabase.from('guide_images').delete().eq('id', image.id)
    if (error) {
      setGuideMessage('이미지를 삭제하지 못했습니다. Supabase 권한을 확인해주세요.')
      return
    }
    if (image.storage_path) {
      const { error: storageError } = await supabase.storage.from('guide-images').remove([image.storage_path])
      if (storageError) console.warn('이미지 파일 삭제 실패:', storageError)
    }
    await loadGuideImages()
    setGuideMessage('이미지를 삭제했습니다.')
  }

  async function moveGuideImage(index, direction) {
    if (!isAdmin) return
    const targetIndex = index + direction
    if (targetIndex < 0 || targetIndex >= guideImages.length) return
    const reordered = [...guideImages]
    ;[reordered[index], reordered[targetIndex]] = [reordered[targetIndex], reordered[index]]
    setGuideImages(reordered)
    const updates = reordered.map((item, sort_order) => ({ id: item.id, sort_order }))
    for (const item of updates) {
      const { error } = await supabase.from('guide_images').update({ sort_order: item.sort_order }).eq('id', item.id)
      if (error) {
        setGuideMessage('순서를 저장하지 못했습니다. Supabase 권한을 확인해주세요.')
        await loadGuideImages()
        return
      }
    }
    setGuideMessage('이미지 순서를 저장했습니다.')
  }

  useEffect(() => {
    if (page === 'info' && infoSection === 'guide') loadGuideImages()
  }, [page, infoSection])

  const recurringSchedules = useMemo(() => {
    const year = calendarCursor.getFullYear()
    return getRecurringScheduleInstances(schedules, Array.from({ length: 21 }, (_, index) => year - 10 + index))
  }, [calendarCursor, schedules])

  const calendarSchedules = useMemo(
    () => initialCalendarDataLoaded ? [...schedules.filter((schedule) => schedule.recurrence_type !== 'yearly'), ...recurringSchedules] : [],
    [initialCalendarDataLoaded, schedules, recurringSchedules]
  )

  const timetableScrollRef = useRef(null)

  const [searchText, setSearchText] = useState('')
  const [showSearchResults, setShowSearchResults] = useState(false)
  const [filterTypes, setFilterTypes] = useState([])
  const [showTypeFilter, setShowTypeFilter] = useState(false)

  const [scheduleListFilter, setScheduleListFilter] =
    useState('upcoming')

  const [showForm, setShowForm] = useState(false)
  const [editingSchedule, setEditingSchedule] = useState(null)
  const [editingRecurringSchedule, setEditingRecurringSchedule] = useState(null)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  // 개인 메모
  const [memos, setMemos] = useState({})
  const [attendanceStatuses, setAttendanceStatuses] = useState({})
  const [memoText, setMemoText] = useState({})
  const [editingMemoId, setEditingMemoId] = useState(null)
  const [memoSaving, setMemoSaving] = useState(null)

  // 요청사항
  const [showRequestForm, setShowRequestForm] = useState(false)
  const [editingRequest, setEditingRequest] = useState(null)
  const [requestForm, setRequestForm] = useState(
    EMPTY_REQUEST_FORM
  )
  const [requestSaving, setRequestSaving] = useState(false)
  const [requestError, setRequestError] = useState('')
  const [myRequests, setMyRequests] = useState([])
  const [allRequests, setAllRequests] = useState([])
  const [requestLoading, setRequestLoading] = useState(false)

  // 업데이트 현황
  const [updates, setUpdates] = useState([])
  const [expandedUpdateId, setExpandedUpdateId] = useState(null)
  const [lightboxImageUrl, setLightboxImageUrl] = useState('')
  const [lightboxImageZoomed, setLightboxImageZoomed] = useState(false)
  const [lightboxImageScale, setLightboxImageScale] = useState(1)
  const [updateForm, setUpdateForm] = useState({
    title: '',
    content: '',
    is_important: false,
    image_url: '',
    image_file: null,
  })
  const [editingUpdate, setEditingUpdate] = useState(null)
  const [showUpdateForm, setShowUpdateForm] = useState(false)
  const [updateSaving, setUpdateSaving] = useState(false)
  const [updateLoading, setUpdateLoading] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [importantNotice, setImportantNotice] = useState(null)
  const [showImportantNotice, setShowImportantNotice] = useState(false)
  const [hasUnreadUpdates, setHasUnreadUpdates] = useState(false)

  // 스케줄표 자동 등록
  const [showAutoImport, setShowAutoImport] = useState(false)
  const [autoImportMode, setAutoImportMode] = useState('image')
  const [autoImportYear, setAutoImportYear] = useState(
    new Date().getFullYear()
  )
  const [autoImportMonth, setAutoImportMonth] = useState(
    new Date().getMonth() + 1
  )
  const [autoImportText, setAutoImportText] = useState('')
  const [autoImportImageData, setAutoImportImageData] = useState('')
  const [autoImportImageName, setAutoImportImageName] = useState('')
  const [autoImportCandidates, setAutoImportCandidates] = useState([])
  const [autoImportStage, setAutoImportStage] = useState('input')
  const [autoImportLoading, setAutoImportLoading] = useState(false)
  const [autoImportSaving, setAutoImportSaving] = useState(false)
  const [autoImportError, setAutoImportError] = useState('')
  const [collectingEventInfo, setCollectingEventInfo] = useState(false)
  const [showManualInfoModal, setShowManualInfoModal] = useState(false)
  const [manualInfoMode, setManualInfoMode] = useState('text')
  const [manualInfoText, setManualInfoText] = useState('')
  const [manualInfoImages, setManualInfoImages] = useState([])
  const [manualInfoSourceUrl, setManualInfoSourceUrl] = useState('')
  const [manualInfoCandidates, setManualInfoCandidates] = useState([])
  const [manualInfoLoading, setManualInfoLoading] = useState(false)
  const [manualInfoSaving, setManualInfoSaving] = useState(false)
  const [manualInfoError, setManualInfoError] = useState('')
  const manualInfoFileRef = useRef(null)
  const [dismissedNextScheduleId, setDismissedNextScheduleId] = useState(() => {
    try {
      return localStorage.getItem('yb_dismissed_next_schedule_id') || ''
    } catch {
      return ''
    }
  })
  const autoImportFileRef = useRef(null)
  const [showAddScheduleMenu, setShowAddScheduleMenu] = useState(false)

  useEffect(() => {
    if (page === 'archive') {
      loadYbeezPolls()
    }
  }, [page])

  useEffect(() => {
    loadYbeezPolls()
  }, [])

  useEffect(() => {
    if (!showTypeFilter && !showMonthPicker && !showAddScheduleMenu) return
    const handleOutsidePress = (event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (showTypeFilter && !target.closest('.schedule-type-filter-wrap')) {
        setShowTypeFilter(false)
      }
      if (
        showMonthPicker &&
        !target.closest('.calendar-month-picker-trigger') &&
        !target.closest('.calendar-month-picker')
      ) {
        setShowMonthPicker(false)
      }
      if (showAddScheduleMenu && !target.closest('.add-schedule-menu')) {
        setShowAddScheduleMenu(false)
      }
    }
    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        setShowTypeFilter(false)
        setShowMonthPicker(false)
        setShowAddScheduleMenu(false)
      }
    }
    document.addEventListener('mousedown', handleOutsidePress)
    document.addEventListener('touchstart', handleOutsidePress, { passive: true })
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleOutsidePress)
      document.removeEventListener('touchstart', handleOutsidePress)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [showTypeFilter, showMonthPicker, showAddScheduleMenu])

  // 관리자 요청사항 필터
  const [requestStatusFilter, setRequestStatusFilter] =
    useState('pending')

  const isAdmin = profile?.role === 'admin'

  const today = new Date()
  const todayDateString = `${today.getFullYear()}-${String(
    today.getMonth() + 1
  ).padStart(2, '0')}-${String(
    today.getDate()
  ).padStart(2, '0')}`

  function isPastSchedule(schedule) {
    const scheduleEndDate =
      schedule.end_date || schedule.event_date

    return Boolean(
      scheduleEndDate &&
        scheduleEndDate < todayDateString
    )
  }

  const scheduleListSchedules = useMemo(() => {
    if (scheduleListFilter === 'past') {
      return calendarSchedules.filter(isPastSchedule)
    }

    if (scheduleListFilter === 'all') {
      return calendarSchedules
    }

    return calendarSchedules.filter(
      (schedule) => !isPastSchedule(schedule)
    )
  }, [calendarSchedules, scheduleListFilter, todayDateString])

  useEffect(() => {
    checkSession()

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(
      (_event, newSession) => {
        setSession(newSession)

        if (newSession?.user) {
          loadProfile(newSession.user.id)
          loadAttendanceStatuses(newSession.user.id)
        } else {
          setProfile(null)
          setMemos({})
          setMemoText({})
          setEditingMemoId(null)
          setAttendanceStatuses({})
          setMyRequests([])
          setAllRequests([])
          setEditingRequest(null)
        }
      }
    )

    return () => subscription.unsubscribe()
  }, [])

  useEffect(() => {
    loadSchedules()
    loadImportantNotice()
    refreshUpdateNotification()
    const updateCheckInterval = window.setInterval(() => {
      refreshUpdateNotification()
    }, 60000)
    return () => window.clearInterval(updateCheckInterval)
  }, [])

  useEffect(() => {
    // 계정이 바뀌면 해당 계정의 읽음 상태를 다시 확인한다.
    refreshUpdateNotification(null, session?.user?.id || null)
  }, [session?.user?.id])

  useEffect(() => {
    if (session?.user) {
      loadMyRequests()
    } else {
      setMyRequests([])
    }
  }, [session?.user?.id])

  useEffect(() => {
    if (isAdmin) {
      loadAllRequests()
    } else {
      setAllRequests([])
    }
  }, [isAdmin])

  useEffect(() => {
    setDetailTab('basic')
    setEventInfoSearch('')
    setEventInfoCategoryFilter('전체')
    setExpandedInfoIds({})
    loadEventInfoItems(selectedSchedule?.id)
  }, [selectedSchedule?.id])

  useEffect(() => {
    if (page === 'event-review' && isAdmin) loadEventReviewQueue()
  }, [page, isAdmin])

  useEffect(() => {
    if (
      page !== 'calendar' ||
      calendarView !== 'week'
    ) {
      return
    }

    const resetTimetableScroll = () => {
      const element = timetableScrollRef.current

      if (!element) return

      element.scrollTop = 0
      element.scrollLeft = 0
    }

    const frame = window.requestAnimationFrame(
      resetTimetableScroll
    )

    return () =>
      window.cancelAnimationFrame(frame)
  }, [
    page,
    calendarView,
    calendarCursor,
  ])

  async function checkSession() {
    const { data } = await supabase.auth.getSession()
    const currentSession = data.session

    setSession(currentSession)

    if (currentSession?.user) {
      await loadProfile(currentSession.user.id)
      await loadAttendanceStatuses(currentSession.user.id)
    }
  }

  async function loadProfile(userId) {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, email, role')
      .eq('id', userId)
      .maybeSingle()

    if (error) {
      console.error('프로필 조회 실패:', error)
      setProfile(null)
      return
    }

    setProfile(data)
  }

  async function loadEventInfoItems(scheduleId) {
    if (!scheduleId) {
      setEventInfoItems([])
      return
    }
    setEventInfoLoading(true)
    const { data, error } = await supabase
      .from('event_info_items')
      .select('id, category, title, content, source_url, collected_at, review_status')
      .eq('schedule_id', scheduleId)
      .or('review_status.eq.approved,review_status.eq.pending,review_status.is.null')
      .order('collected_at', { ascending: false })
    if (error) {
      console.error('일정 정보 불러오기 실패:', error)
      setEventInfoItems([])
    } else {
      setEventInfoItems(data || [])
    }
    setEventInfoLoading(false)
  }

  const preparedEventInfoItems = useMemo(
    () => prepareEventInfoItems(eventInfoItems),
    [eventInfoItems]
  )

  const groupedEventInfo = useMemo(() => {
    const groups = {
      schedule: [],
      booking: [],
      transport: [],
      entry: [],
      etc: [],
    }
    preparedEventInfoItems.forEach((item) => {
      const groupKey = getEventInfoTabGroup(item)
      if (groups[groupKey]) groups[groupKey].push(item)
      else groups.etc.push(item)
    })
    return groups
  }, [preparedEventInfoItems])

  const visibleDetailTabs = useMemo(() => {
    return DETAIL_TAB_CONFIG.filter((tab) => {
      if (tab.key === 'basic') return true
      return (groupedEventInfo[tab.key] || []).length > 0
    })
  }, [groupedEventInfo])

  const activeDetailTab = visibleDetailTabs.some((tab) => tab.key === detailTab)
    ? detailTab
    : 'basic'

  const activeTabConfig = DETAIL_TAB_CONFIG.find((tab) => tab.key === activeDetailTab) || DETAIL_TAB_CONFIG[0]

  function handleDetailTabChange(nextTabKey) {
    setDetailTab(nextTabKey)
    setEventInfoSearch('')
    setEventInfoCategoryFilter('전체')
    setExpandedInfoIds({})
    if (detailSheetRef.current) {
      detailSheetRef.current.scrollTop = 0
    }
  }

  function renderEventInfoPanel(items, tabConfig, options = {}) {
    if (!items.length) return null
    const { headingTitle = '', showTabHint = false, compactThreshold = 4 } = options
    const totalCount = items.length
    const useAccordion = totalCount >= compactThreshold
    const showSearch = totalCount >= 6

    const categoryCounts = items.reduce((acc, item) => {
      const cat = String(item?.category || '기타').trim() || '기타'
      acc[cat] = (acc[cat] || 0) + 1
      return acc
    }, {})

    const orderedCategories = [
      ...tabConfig.categories.filter((cat) => categoryCounts[cat] > 0),
      ...Object.keys(categoryCounts).filter((cat) => !tabConfig.categories.includes(cat)),
    ]

    const showCategoryFilters = orderedCategories.length > 1
    const activeCategoryFilter =
      showCategoryFilters && orderedCategories.includes(eventInfoCategoryFilter)
        ? eventInfoCategoryFilter
        : '전체'

    const query = showSearch ? eventInfoSearch.trim().toLowerCase() : ''
    const filteredItems = items.filter((item) => {
      const cat = String(item?.category || '기타').trim() || '기타'
      if (activeCategoryFilter !== '전체' && cat !== activeCategoryFilter) {
        return false
      }
      if (!query) return true
      const title = String(item?.displayTitle || item?.title || '').toLowerCase()
      const content = String(item?.content || '').toLowerCase()
      return (
        title.includes(query) ||
        content.includes(query) ||
        cat.toLowerCase().includes(query)
      )
    })

    const isItemExpanded = (itemId) => Boolean(expandedInfoIds[itemId])

    const allFilteredExpanded =
      filteredItems.length > 0 &&
      filteredItems.every((item) => Boolean(expandedInfoIds[item.id]))

    const toggleExpandAll = () => {
      const targetValue = !allFilteredExpanded
      setExpandedInfoIds((prev) => {
        const next = { ...prev }
        filteredItems.forEach((item) => {
          next[item.id] = targetValue
        })
        return next
      })
    }

    const toggleSingleItem = (itemId) => {
      setExpandedInfoIds((prev) => ({
        ...prev,
        [itemId]: !Boolean(prev[itemId]),
      }))
    }

    const isFiltered = Boolean(query) || activeCategoryFilter !== '전체'

    return (
      <section className="event-info-section">
        {headingTitle && (
          <div className="event-info-section-head">
            <strong>{headingTitle}</strong>
            <span>{totalCount}건</span>
          </div>
        )}

        {showTabHint && tabConfig.hint && (
          <p className="event-info-tab-hint">{tabConfig.hint}</p>
        )}

        {(showSearch || showCategoryFilters) && (
          <div className="event-info-filter-box">
            {showSearch && (
              <div className="event-info-search-wrap">
                <input
                  type="text"
                  className="event-info-search-input"
                  value={eventInfoSearch}
                  onChange={(e) => setEventInfoSearch(e.target.value)}
                  placeholder="제목·내용·카테고리 검색"
                  aria-label={`${tabConfig.label} 안내 검색`}
                />
                {eventInfoSearch && (
                  <button
                    type="button"
                    className="event-info-search-clear"
                    onClick={() => setEventInfoSearch('')}
                    aria-label="검색어 지우기"
                  >
                    ×
                  </button>
                )}
              </div>
            )}

            {showCategoryFilters && (
              <div className="event-info-category-chips" role="group" aria-label="카테고리 필터">
                <button
                  type="button"
                  className={activeCategoryFilter === '전체' ? 'event-info-chip active' : 'event-info-chip'}
                  onClick={() => setEventInfoCategoryFilter('전체')}
                >
                  전체 {totalCount}
                </button>
                {orderedCategories.map((cat) => (
                  <button
                    type="button"
                    key={cat}
                    className={activeCategoryFilter === cat ? 'event-info-chip active' : 'event-info-chip'}
                    onClick={() => setEventInfoCategoryFilter(cat)}
                  >
                    {cat} {categoryCounts[cat]}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {filteredItems.length >= 2 && (
          <div className="event-info-toolbar">
            <span className="event-info-count">
              {isFiltered
                ? `${filteredItems.length} / ${totalCount}개 표시`
                : `총 ${totalCount}개 안내`}
            </span>
            <button
              type="button"
              className="event-info-toggle-all"
              onClick={toggleExpandAll}
              disabled={filteredItems.length === 0}
            >
              {allFilteredExpanded ? '전체 접기' : '전체 펼치기'}
            </button>
          </div>
        )}

        {filteredItems.length === 0 ? (
          <div className="event-info-empty-filter">
            <p>검색 조건과 일치하는 안내가 없습니다.</p>
            <button
              type="button"
              className="event-info-reset-filter"
              onClick={() => {
                setEventInfoSearch('')
                setEventInfoCategoryFilter('전체')
              }}
            >
              필터 초기화
            </button>
          </div>
        ) : (
          <div className="event-info-card-list">
            {filteredItems.map((item) => {
              const expanded = isItemExpanded(item.id)
              return (
                <article
                  key={item.id}
                  className={expanded ? 'event-info-card is-expanded' : 'event-info-card'}
                >
                  <button
                    type="button"
                    className="event-info-card-header"
                    onClick={() => toggleSingleItem(item.id)}
                    aria-expanded={expanded}
                  >
                    <div className="event-info-card-heading">
                      <span className="event-info-category-badge">{item.category}</span>
                      <strong className="event-info-card-title">{item.displayTitle || item.title}</strong>
                    </div>
                    <span className="event-info-card-chevron" aria-hidden="true">
                      {expanded ? '▴' : '▾'}
                    </span>
                  </button>

                  {expanded && (() => {
                    const blocks = buildStructuredInfoBlocks(item.content)
                    const useBullets = blocks.length >= 2
                    return (
                      <div className="event-info-card-body">
                        <div className="event-info-block-list">
                          {blocks.map((block, bIdx) => (
                            <div
                              key={bIdx}
                              className={
                                block.isSubItem
                                  ? 'event-info-block-item is-subitem'
                                  : useBullets
                                    ? 'event-info-block-item has-bullet'
                                    : 'event-info-block-item'
                              }
                            >
                              {block.isSubItem ? (
                                <span className="event-info-sub-dash" aria-hidden="true">–</span>
                              ) : (
                                useBullets && <span className="event-info-block-dot" aria-hidden="true">•</span>
                              )}
                              <div className="event-info-block-text">{renderFormattedInfoLine(block.text)}</div>
                            </div>
                          ))}
                        </div>
                        {(item.source_url || isAdmin) && (
                          <div className="event-info-card-footer">
                            {item.source_url ? (
                              <a
                                href={item.source_url}
                                target="_blank"
                                rel="noreferrer"
                                className="reference-link event-info-source-link"
                              >
                                출처 확인 ↗
                              </a>
                            ) : <span />}
                            {isAdmin && (
                              <button
                                type="button"
                                className="event-info-hide-button"
                                onClick={() => hideEventInfoItemFromDetail(item)}
                              >
                                이 항목 숨기기
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })()}
                </article>
              )
            })}
          </div>
        )}
      </section>
    )
  }

  async function loadEventReviewQueue() {
    if (!isAdmin) return
    setEventReviewLoading(true)
    setEventReviewMessage('')
    const { data: pendingItems, error: pendingItemsError } = await supabase
      .from('event_info_items')
      .select('id, schedule_id, source_id, category, title, content, source_url, collected_at, review_status')
      .eq('review_status', 'pending')
      .order('collected_at', { ascending: false })
      .limit(200)
    if (pendingItemsError) {
      console.error('기존 대기 정보 불러오기 실패:', pendingItemsError)
      setEventReviewItems([])
      setEventReviewMessage('기존 대기 항목을 불러오지 못했습니다. 검토용 SQL 적용 여부를 확인해주세요.')
    } else {
      setEventReviewItems(pendingItems || [])
    }
    const { data: runs, error: runsError } = await supabase
      .from('event_collection_runs')
      .select('id, started_at, status, candidate_previews')
      .not('candidate_previews', 'is', null)
      .order('started_at', { ascending: false })
      .limit(30)
    if (runsError) {
      console.error('수집 후보 불러오기 실패:', runsError)
      setEventReviewMessage('수집 후보를 불러오지 못했습니다. SQL 적용 여부와 관리자 권한을 확인해주세요.')
      setEventReviewRuns([])
      setEventReviewLoading(false)
      return
    }
    const validRuns = (runs || []).filter((run) => Array.isArray(run.candidate_previews) && run.candidate_previews.length)
    setEventReviewRuns(validRuns)
    const runIds = validRuns.map((run) => run.id)
    if (runIds.length) {
      const { data: decisions, error: decisionsError } = await supabase
        .from('event_info_review_decisions')
        .select('run_id, candidate_key, review_status')
        .in('run_id', runIds)
      if (decisionsError) {
        console.error('검토 상태 불러오기 실패:', decisionsError)
        setEventReviewMessage('검토 상태를 불러오지 못했습니다. SQL 적용 여부를 확인해주세요.')
        setEventReviewDecisions([])
      } else {
        setEventReviewDecisions(decisions || [])
      }
    } else {
      setEventReviewDecisions([])
    }
    setEventReviewLoading(false)
  }

  function isCollectibleOfficialUrl(url) {
    const value = String(url || '').trim()
    if (!/^https?:\/\//i.test(value)) return false
    if (/instagram\.com|instagr\.am/i.test(value)) return false
    return true
  }

  async function syncAndCollectEventInfo(targetSchedules, options = {}) {
    const { silent = false, singleScheduleId = '' } = options
    const list = (Array.isArray(targetSchedules) ? targetSchedules : []).filter(
      (s) => s?.id && isCollectibleOfficialUrl(s.related_link)
    )
    if (!list.length) {
      if (!silent) {
        alert('수집 가능한 공식 홈페이지 링크가 등록된 일정이 없습니다.\n(인스타그램 링크는 자동 수집에서 제외됩니다.)')
      }
      return { ok: false, skipped: true }
    }

    if (!silent) {
      setCollectingEventInfo(true)
      setEventReviewMessage('공식 링크에서 행사 정보를 수집하고 있습니다…')
    }

    try {
      const scheduleIds = list.map((s) => s.id)
      const { data: existingSources } = await supabase
        .from('event_info_sources')
        .select('id, schedule_id, source_url')
        .in('schedule_id', scheduleIds)

      const sourceBySchedule = new Map()
      ;(existingSources || []).forEach((src) => {
        if (!sourceBySchedule.has(src.schedule_id)) {
          sourceBySchedule.set(src.schedule_id, src)
        }
      })

      for (const item of list) {
        const cleanUrl = String(item.related_link || '').trim()
        const existing = sourceBySchedule.get(item.id)
        if (existing) {
          if (existing.source_url !== cleanUrl) {
            await supabase
              .from('event_info_sources')
              .update({
                source_name: item.title || '공식 안내',
                source_url: cleanUrl,
                is_active: true,
              })
              .eq('id', existing.id)
          }
        } else {
          await supabase.from('event_info_sources').insert({
            schedule_id: item.id,
            source_name: item.title || '공식 안내',
            source_url: cleanUrl,
            source_type: 'official',
            is_active: true,
          })
        }
      }

      const { data: sessionData } = await supabase.auth.getSession()
      const accessToken = sessionData?.session?.access_token || session?.access_token || ''
      const invokeHeaders = accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined

      let totalFound = 0
      let totalChecked = 0
      const targetsToCollect = singleScheduleId
        ? list.filter((s) => s.id === singleScheduleId)
        : list

      for (let idx = 0; idx < targetsToCollect.length; idx += 1) {
        const target = targetsToCollect[idx]
        if (!silent && targetsToCollect.length > 1) {
          setEventReviewMessage(`공식 링크 수집 중 (${idx + 1}/${targetsToCollect.length}): ${target.title || '일정'}`)
        }
        const { data, error } = await supabase.functions.invoke('collect-event-info', {
          body: { schedule_id: target.id },
          headers: invokeHeaders,
        })

        if (error) {
          let detailMsg = error.message
          try {
            if (error.context && typeof error.context.json === 'function') {
              const errJson = await error.context.json()
              if (errJson?.error || errJson?.message || errJson?.detail) {
                detailMsg = `${errJson.error || errJson.message}${errJson.detail ? ` (${errJson.detail})` : ''}`
              }
            }
          } catch {}
          if (!silent) {
            setEventReviewMessage(`정보 수집 실패 (${target.title || '일정'}): ${detailMsg}`)
            alert(`정보 수집에 실패했습니다.\n[${target.title || '일정'}] ${detailMsg}`)
          }
          return { ok: false, error }
        }
        totalFound += Number(data?.items_found || 0)
        totalChecked += Number(data?.sources_checked || 0)
      }

      if (singleScheduleId && selectedSchedule?.id === singleScheduleId) {
        await loadEventInfoItems(singleScheduleId)
      }
      if (page === 'event-review') {
        await loadEventReviewQueue()
      }

      if (!silent) {
        const msg = `정보 수집 완료: ${totalChecked}개 링크 확인, 새 안내 ${totalFound}건 자동 등록`
        setEventReviewMessage(msg)
        alert(msg)
      }
      return { ok: true, data: { items_found: totalFound, sources_checked: totalChecked } }
    } catch (err) {
      if (!silent) {
        const msg = err?.message || String(err)
        setEventReviewMessage(`정보 수집 오류: ${msg}`)
        alert(`정보 수집 중 오류가 발생했습니다.\n${msg}`)
      }
      return { ok: false, error: err }
    } finally {
      if (!silent) {
        setCollectingEventInfo(false)
      }
    }
  }

  function openManualInfoModal(schedule) {
    if (!isAdmin || !schedule?.id) return
    setShowManualInfoModal(true)
    setManualInfoMode('text')
    setManualInfoText('')
    setManualInfoImages([])
    setManualInfoSourceUrl(schedule.related_link || '')
    setManualInfoCandidates([])
    setManualInfoError('')
  }

  function closeManualInfoModal() {
    setShowManualInfoModal(false)
    setManualInfoError('')
  }

  async function handleManualInfoImageChange(event) {
    const files = Array.from(event.target.files || []).slice(0, 6)
    event.target.value = ''
    if (!files.length) return
    try {
      const readAll = await Promise.all(
        files.map(
          (file) =>
            new Promise((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve({ name: file.name, dataUrl: String(reader.result || '') })
              reader.onerror = () => reject(new Error(`${file.name} 파일을 읽지 못했습니다.`))
              reader.readAsDataURL(file)
            })
        )
      )
      setManualInfoImages(readAll.filter((entry) => entry.dataUrl))
      setManualInfoError('')
    } catch (err) {
      setManualInfoError(err?.message || '이미지를 읽지 못했습니다.')
    }
  }

  async function handleExtractManualInfo() {
    setManualInfoError('')
    if (manualInfoMode === 'text') {
      const extracted = extractManualEventInfoFromText(manualInfoText)
      if (!extracted.length) {
        setManualInfoError('추출할 수 있는 안내 내용을 찾지 못했습니다. 공지 본문을 붙여넣어 주세요.')
        return
      }
      setManualInfoCandidates(extracted)
      return
    }

    if (!manualInfoImages.length) {
      setManualInfoError('먼저 공지 이미지(카드뉴스)를 선택해 주세요.')
      return
    }
    setManualInfoLoading(true)
    try {
      const { data: sessionData } = await supabase.auth.getSession()
      const accessToken = sessionData?.session?.access_token || session?.access_token || ''
      const { data, error } = await supabase.functions.invoke('collect-event-info', {
        body: {
          mode: 'extract_images',
          images: manualInfoImages.map((img) => img.dataUrl),
        },
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
      })
      if (error) {
        let detailMsg = error.message
        try {
          if (error.context && typeof error.context.json === 'function') {
            const errJson = await error.context.json()
            if (errJson?.error || errJson?.message) {
              detailMsg = errJson.error || errJson.message
            }
          }
        } catch {}
        throw new Error(detailMsg)
      }
      const items = (Array.isArray(data?.items) ? data.items : []).map((item, idx) => ({
        id: `img-${idx + 1}`,
        checked: true,
        category: item.category || '기타',
        title: item.title || '공지 안내',
        content: item.content || '',
      }))
      if (!items.length) {
        throw new Error('이미지에서 안내 항목을 찾지 못했습니다.')
      }
      setManualInfoCandidates(items)
    } catch (err) {
      setManualInfoError(err?.message || '이미지 분석에 실패했습니다.')
    } finally {
      setManualInfoLoading(false)
    }
  }

  async function handleSaveManualInfo() {
    if (!isAdmin || !selectedSchedule?.id) return
    const selected = manualInfoCandidates.filter(
      (item) => item.checked && String(item.title || '').trim() && String(item.content || '').trim()
    )
    if (!selected.length) {
      setManualInfoError('등록할 항목을 1개 이상 선택해 주세요.')
      return
    }
    setManualInfoSaving(true)
    setManualInfoError('')
    try {
      const sourceUrl = manualInfoSourceUrl.trim() || null
      const rows = selected.map((item) => ({
        schedule_id: selectedSchedule.id,
        source_id: null,
        category: item.category || '기타',
        title: item.title.trim(),
        content: item.content.trim(),
        source_url: sourceUrl,
        review_status: 'approved',
      }))

      const { error: directErr } = await supabase.from('event_info_items').insert(rows)
      if (directErr) {
        const { data: sessionData } = await supabase.auth.getSession()
        const accessToken = sessionData?.session?.access_token || session?.access_token || ''
        const { error: fnErr } = await supabase.functions.invoke('collect-event-info', {
          body: {
            mode: 'manual_insert',
            schedule_id: selectedSchedule.id,
            source_url: sourceUrl,
            items: selected,
          },
          headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
        })
        if (fnErr) {
          throw new Error(directErr.message || fnErr.message)
        }
      }

      await loadEventInfoItems(selectedSchedule.id)
      closeManualInfoModal()
      alert(`${selected.length}개 안내 항목을 등록했습니다.`)
    } catch (err) {
      setManualInfoError(err?.message || '안내 항목 저장에 실패했습니다.')
    } finally {
      setManualInfoSaving(false)
    }
  }

  function updateEventReviewDraft(candidate, field, value) {
    const key = candidate.candidate_key
    setEventReviewDrafts((previous) => ({
      ...previous,
      [key]: { ...(previous[key] || candidate), [field]: value },
    }))
  }

  async function reviewEventInfoCandidate(run, candidate, action) {
    if (!isAdmin) return
    const draft = eventReviewDrafts[candidate.candidate_key] || candidate
    if (action === 'approve' && (!String(draft.title || '').trim() || !String(draft.content || '').trim())) {
      setEventReviewMessage('제목과 내용을 입력해주세요.')
      return
    }
    const actionLabel = action === 'approve' ? '승인' : '제외'
    if (!window.confirm(`이 수집 후보를 ${actionLabel} 처리할까요?`)) return
    setEventReviewMessage('처리 중…')
    const { data, error } = await supabase.rpc('admin_review_event_info_candidate', {
      p_run_id: run.id,
      p_candidate_key: candidate.candidate_key,
      p_action: action,
      p_schedule_id: candidate.schedule_id,
      p_source_id: candidate.source_id,
      p_category: draft.category || candidate.category,
      p_title: String(draft.title || '').trim(),
      p_content: String(draft.content || '').trim(),
      p_source_url: candidate.source_url,
    })
    if (error) {
      console.error('수집 후보 검토 실패:', error)
      setEventReviewMessage(`처리하지 못했습니다: ${error.message}`)
      return
    }
    setEventReviewMessage(action === 'approve' ? '승인했습니다. 해당 일정 상세 화면에 정보가 표시됩니다.' : '후보를 제외했습니다.')
    await loadEventReviewQueue()
    if (selectedSchedule?.id === candidate.schedule_id) await loadEventInfoItems(candidate.schedule_id)
  }

  async function reviewExistingEventInfoItem(item, action) {
    if (!isAdmin) return
    const draft = eventReviewDrafts[`existing-${item.id}`] || item
    if (action === 'approve' && (!String(draft.title || '').trim() || !String(draft.content || '').trim())) {
      setEventReviewMessage('제목과 내용을 입력해주세요.')
      return
    }
    const actionLabel = action === 'approve' ? '승인' : '제외'
    if (!window.confirm(`이 기존 항목을 ${actionLabel} 처리할까요?`)) return
    setEventReviewMessage('처리 중…')
    const { error } = await supabase.rpc('admin_review_existing_event_info_item', {
      p_item_id: item.id,
      p_action: action,
      p_category: String(draft.category || item.category || '기타').trim(),
      p_title: String(draft.title || '').trim(),
      p_content: String(draft.content || '').trim(),
      p_source_url: draft.source_url || item.source_url || null,
    })
    if (error) {
      console.error('기존 일정 정보 검토 실패:', error)
      setEventReviewMessage(`처리하지 못했습니다: ${error.message}`)
      return
    }
    setEventReviewMessage(action === 'approve' ? '기존 항목을 승인했습니다.' : '기존 항목을 제외했습니다.')
    await loadEventReviewQueue()
    if (selectedSchedule?.id === item.schedule_id) await loadEventInfoItems(item.schedule_id)
  }

  async function hideEventInfoItemFromDetail(item) {
    if (!isAdmin || !item?.id) return
    const targetIds = Array.isArray(item.mergedIds) && item.mergedIds.length ? item.mergedIds : [item.id]
    const confirmMsg =
      targetIds.length > 1
        ? `합쳐진 ${targetIds.length}개 원본 항목을 모두 상세 화면에서 숨길까요?`
        : '이 안내 항목을 상세 화면에서 숨길까요?'
    if (!window.confirm(confirmMsg)) return
    for (const targetId of targetIds) {
      const original = eventInfoItems.find((entry) => entry.id === targetId) || item
      const { error } = await supabase.rpc('admin_review_existing_event_info_item', {
        p_item_id: targetId,
        p_action: 'reject',
        p_category: String(original.category || '기타').trim(),
        p_title: String(original.title || '').trim(),
        p_content: String(original.content || '').trim(),
        p_source_url: original.source_url || null,
      })
      if (error) {
        console.error('일정 정보 숨김 실패:', error)
        alert(`숨김 처리하지 못했습니다: ${error.message}`)
        return
      }
    }
    const hiddenSet = new Set(targetIds)
    setEventInfoItems((prev) => prev.filter((entry) => !hiddenSet.has(entry.id)))
  }

  async function approveAllExistingEventInfoItems() {
    if (!isAdmin || !eventReviewItems.length) return
    if (!window.confirm(`대기 중인 ${eventReviewItems.length}건의 항목을 한 번에 모두 승인할까요?`)) return
    setEventReviewMessage(`일괄 승인 처리 중… (0/${eventReviewItems.length})`)
    let successCount = 0
    let failCount = 0
    for (const item of eventReviewItems) {
      const draft = eventReviewDrafts[`existing-${item.id}`] || item
      const title = String(draft.title || '').trim()
      const content = String(draft.content || '').trim()
      if (!title || !content) {
        failCount += 1
        continue
      }
      const { error } = await supabase.rpc('admin_review_existing_event_info_item', {
        p_item_id: item.id,
        p_action: 'approve',
        p_category: String(draft.category || item.category || '기타').trim(),
        p_title: title,
        p_content: content,
        p_source_url: draft.source_url || item.source_url || null,
      })
      if (error) {
        failCount += 1
      } else {
        successCount += 1
      }
      setEventReviewMessage(`일괄 승인 처리 중… (${successCount + failCount}/${eventReviewItems.length})`)
    }
    setEventReviewMessage(
      failCount > 0
        ? `${successCount}건 승인 완료, ${failCount}건 실패했습니다.`
        : `${successCount}건을 한 번에 승인했습니다.`
    )
    await loadEventReviewQueue()
    if (selectedSchedule?.id) await loadEventInfoItems(selectedSchedule.id)
  }

  async function approveAllRunCandidates(run, candidates) {
    if (!isAdmin) return
    const targets = candidates.filter((candidate) => candidate.decision !== 'duplicate')
    if (!targets.length) {
      setEventReviewMessage('승인할 수 있는 신규 후보가 없습니다.')
      return
    }
    if (!window.confirm(`중복을 제외한 ${targets.length}건의 수집 후보를 한 번에 모두 승인할까요?`)) return
    setEventReviewMessage(`일괄 승인 처리 중… (0/${targets.length})`)
    let successCount = 0
    let failCount = 0
    for (const candidate of targets) {
      const draft = eventReviewDrafts[candidate.candidate_key] || candidate
      const title = String(draft.title || '').trim()
      const content = String(draft.content || '').trim()
      if (!title || !content) {
        failCount += 1
        continue
      }
      const { error } = await supabase.rpc('admin_review_event_info_candidate', {
        p_run_id: run.id,
        p_candidate_key: candidate.candidate_key,
        p_action: 'approve',
        p_schedule_id: candidate.schedule_id,
        p_source_id: candidate.source_id,
        p_category: draft.category || candidate.category,
        p_title: title,
        p_content: content,
        p_source_url: candidate.source_url,
      })
      if (error) {
        failCount += 1
      } else {
        successCount += 1
      }
      setEventReviewMessage(`일괄 승인 처리 중… (${successCount + failCount}/${targets.length})`)
    }
    setEventReviewMessage(
      failCount > 0
        ? `${successCount}건 승인 완료, ${failCount}건 실패했습니다.`
        : `${successCount}건을 한 번에 승인했습니다.`
    )
    await loadEventReviewQueue()
    if (selectedSchedule?.id) await loadEventInfoItems(selectedSchedule.id)
  }

  async function loadRecurringTitleOverrides() {
  const { data, error } = await supabase
    .from('recurring_schedule_overrides')
    .select('recurring_key, title, calendar_title, details')

  if (error) {
    console.error('반복 기념일 설정 조회 실패:', error)
    return
  }

  const overrides = {}
  ;(data || []).forEach((item) => {
    overrides[item.recurring_key] = {
      title: item.title || '',
      calendar_title: item.calendar_title || '',
      details: item.details,
    }
  })

  setRecurringTitleOverrides(overrides)
}

async function handleEditRecurringTitle(schedule) {
  if (!isAdmin || !schedule?.isRecurringVirtual) return

  const current = recurringTitleOverrides[schedule.recurringKey] || {}

  const nextTitle = window.prompt(
    '정식 일정명을 입력해주세요.',
    current.title || schedule.title
  )
  if (nextTitle === null) return

  if (!nextTitle.trim()) {
    alert('정식 일정명을 입력해주세요.')
    return
  }

  const nextCalendarTitle = window.prompt(
    '캘린더 노출용 일정명을 입력해주세요. 비우면 정식 일정명이 표시됩니다.',
    current.calendar_title ?? schedule.calendar_title ?? ''
  )
  if (nextCalendarTitle === null) return

  const nextDetails = window.prompt(
    '일정 세부정보를 입력해주세요.',
    current.details ?? schedule.details ?? ''
  )
  if (nextDetails === null) return

  const override = {
    title: nextTitle.trim(),
    calendar_title: nextCalendarTitle.trim(),
    details: nextDetails.trim(),
  }

  const { error } = await supabase
    .from('recurring_schedule_overrides')
    .upsert(
      {
        recurring_key: schedule.recurringKey,
        ...override,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'recurring_key' }
    )

  if (error) {
    console.error('반복 기념일 설정 저장 실패:', error)
    alert(`기념일 설정 저장에 실패했습니다.
${error.message}

Supabase의 recurring_schedule_overrides 테이블과 권한 설정을 확인해주세요.`)
    return
  }

  setRecurringTitleOverrides((prev) => ({
    ...prev,
    [schedule.recurringKey]: override,
  }))

  const applyOverride = (item) =>
    item?.recurringKey === schedule.recurringKey
      ? {
          ...item,
          ...override,
          calendar_title: override.calendar_title || '',
        }
      : item

  setSelectedSchedule((prev) => applyOverride(prev))
  setSelectedSchedules((prev) => prev.map(applyOverride))
}

  async function loadSchedules() {
    setScheduleLoadError('')

    const { data, error } = await supabase
      .from('schedules')
      .select('*')
      .order('event_date', { ascending: true })
      .order('event_time', { ascending: true })

    if (error) {
      console.error('일정 조회 실패:', error)
      setScheduleLoadError(
        `일정을 불러오지 못했습니다. 잠시 후 다시 시도해주세요.\n${error.message}`
      )
      // 일정 조회가 실패해도 반복 기념일 사용자 설정은 불러와서 초기 로딩을 마친다.
      await loadRecurringTitleOverrides()
      setInitialCalendarDataLoaded(true)
      return
    }

    setSchedules(
      (data || []).map((row) => ({
        ...row,
        schedule_type: normalizeScheduleType(row.schedule_type),
      }))
    )
    await loadRecurringTitleOverrides()
    setInitialCalendarDataLoaded(true)
  }

  async function loadAttendanceStatuses(userId = session?.user?.id) {
    if (!userId) {
      setAttendanceStatuses({})
      return
    }

    const { data, error } = await supabase
      .from('schedule_attendance')
      .select('schedule_id, status')
      .eq('user_id', userId)

    if (error) {
      console.warn('참석 여부 조회 실패:', error)
      setAttendanceStatuses({})
      return
    }

    const map = {}
    ;(data || []).forEach((row) => {
      map[row.schedule_id] = row.status
    })
    setAttendanceStatuses(map)
  }

  async function handleAttendanceChange(scheduleId, status) {
    if (!session?.user) {
      openAuthPrompt()
      return
    }

    const userId = session.user.id

    if (!status) {
      const { error } = await supabase
        .from('schedule_attendance')
        .delete()
        .eq('schedule_id', scheduleId)
        .eq('user_id', userId)

      if (error) {
        console.error('참석 여부 삭제 실패:', error)
        alert(`참석 여부 저장에 실패했습니다.\n${error.message}`)
        return
      }

      setAttendanceStatuses((prev) => {
        const next = { ...prev }
        delete next[scheduleId]
        return next
      })
      return
    }

    const { error } = await supabase
      .from('schedule_attendance')
      .upsert(
        {
          schedule_id: scheduleId,
          user_id: userId,
          status,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'schedule_id,user_id' }
      )

    if (error) {
      console.error('참석 여부 저장 실패:', error)
      alert(`참석 여부 저장에 실패했습니다.\n${error.message}`)
      return
    }

    setAttendanceStatuses((prev) => ({
      ...prev,
      [scheduleId]: status,
    }))
  }

  function getAttendanceIcon(status) {
    if (status === '참석') return '✓'
    if (status === '불참') return '×'
    return ''
  }

  // =========================
  // 스케줄표 자동 등록
  // =========================

  function openAutoImport() {
    const cursorYear = calendarCursor.getFullYear()
    const cursorMonth = calendarCursor.getMonth() + 1

    setAutoImportYear(cursorYear)
    setAutoImportMonth(cursorMonth)
    setAutoImportMode('image')
    setAutoImportText('')
    setAutoImportImageData('')
    setAutoImportImageName('')
    setAutoImportCandidates([])
    setAutoImportStage('input')
    setAutoImportError('')
    setAutoImportLoading(false)
    setAutoImportSaving(false)
    setShowAutoImport(true)
  }

  function closeAutoImport() {
    if (autoImportLoading || autoImportSaving) return

    setShowAutoImport(false)
    setAutoImportCandidates([])
    setAutoImportStage('input')
    setAutoImportError('')
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()

      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () =>
        reject(new Error('이미지를 읽지 못했습니다.'))

      reader.readAsDataURL(file)
    })
  }

  async function handleAutoImportImageChange(e) {
    const file = e.target.files?.[0]

    if (!file) return

    if (!file.type.startsWith('image/')) {
      setAutoImportError(
        'JPG, PNG, WEBP 같은 이미지 파일을 선택해주세요.'
      )
      return
    }

    if (file.size > 8 * 1024 * 1024) {
      setAutoImportError(
        '이미지는 8MB 이하로 선택해주세요.'
      )
      return
    }

    try {
      setAutoImportError('')
      const dataUrl = await fileToDataUrl(file)

      setAutoImportImageData(dataUrl)
      setAutoImportImageName(file.name)
    } catch (error) {
      console.error('이미지 읽기 실패:', error)
      setAutoImportError(
        '이미지를 읽지 못했습니다. 다시 선택해주세요.'
      )
    }
  }

      function renderAddScheduleMenu() {
    return (
      <div className="add-schedule-menu">
        <button
          className="add-schedule-button"
          type="button"
          onClick={() => setShowAddScheduleMenu((prev) => !prev)}
        >
          + 일정 추가
        </button>
        {showAddScheduleMenu && (
          <div className="add-schedule-menu-panel">
            <button
              type="button"
              onClick={() => {
                setShowAddScheduleMenu(false)
                openNewScheduleForm()
              }}
            >
              직접 일정 추가
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddScheduleMenu(false)
                openAutoImport()
              }}
            >
              스케줄표로 일정 추가
            </button>
          </div>
        )}
      </div>
    )
  }

  function isImportedScheduleDuplicate(candidate) {
    const normalize = (value) =>
      String(value || '')
        .trim()
        .toLowerCase()
        .replace(/\\s+/g, ' ')

    return schedules.some((schedule) => {

  return (
        normalize(schedule.title) ===
          normalize(candidate.title) &&
        schedule.event_date === candidate.event_date &&
        (schedule.event_time || '') ===
          (candidate.event_time || '') &&
        normalizeScheduleType(schedule.schedule_type) ===
          normalizeScheduleType(candidate.schedule_type)
      )
    })
  }

  function updateAutoImportCandidate(id, field, value) {
    setAutoImportCandidates((prev) =>
      prev.map((candidate) =>
        candidate.id === id
          ? {
              ...candidate,
              [field]: value,
              duplicate: isImportedScheduleDuplicate({
                ...candidate,
                [field]: value,
              }),
            }
          : candidate
      )
    )
  }

  async function handleAnalyzeAutoImport() {
    if (!isAdmin) return

    if (
      autoImportMode === 'image' &&
      !autoImportImageData
    ) {
      setAutoImportError(
        '먼저 스케줄표 이미지를 선택해주세요.'
      )
      return
    }

    if (
      autoImportMode === 'text' &&
      !autoImportText.trim()
    ) {
      setAutoImportError(
        '카페 글 내용을 붙여넣어주세요.'
      )
      return
    }

    setAutoImportLoading(true)
    setAutoImportError('')

    try {
      const { data, error } =
        await supabase.functions.invoke(
          'import-schedules',
          {
            body: {
              image_data_url:
                autoImportMode === 'image'
                  ? autoImportImageData
                  : '',
              source_text:
                autoImportMode === 'text'
                  ? autoImportText.trim()
                  : '',
              year: Number(autoImportYear),
              month: Number(autoImportMonth),
            },
          }
        )

      if (error) {
        throw new Error(
          error.message ||
            '스케줄표 분석에 실패했습니다.'
        )
      }

      const imported =
        Array.isArray(data?.schedules)
          ? data.schedules
          : []

      if (!imported.length) {
        throw new Error(
          '일정을 찾지 못했습니다. 이미지나 원문 내용을 확인해주세요.'
        )
      }

      const candidates = imported.map(
        (schedule, index) => ({
          id: `import-${Date.now()}-${index}`,
          selected: !isImportedScheduleDuplicate(
            schedule
          ),
          duplicate:
            isImportedScheduleDuplicate(
              schedule
            ),
          title: schedule.title || '',
          calendar_title: schedule.calendar_title || '',
          schedule_type:
            TYPE_OPTIONS.includes(normalizeScheduleType(schedule.schedule_type))
              ? normalizeScheduleType(schedule.schedule_type)
              : '축제/행사',
          event_date:
            schedule.event_date || '',
          event_time:
            schedule.event_time || '',
          end_date:
            schedule.end_date || '',
          end_time:
            schedule.end_time || '',
          place: schedule.place || '',
          details: schedule.details || '',
          related_link:
            schedule.related_link || '',
          related_link_text:
            schedule.related_link_text || '',
          confidence:
            schedule.confidence || 'medium',
          warning:
            schedule.warning || '',
          source_text:
            schedule.source_text || '',
        })
      )

      setAutoImportCandidates(candidates)
      setAutoImportStage('review')
    } catch (error) {
      console.error(
        '스케줄표 자동 분석 실패:',
        error
      )
      setAutoImportError(
        error.message ||
          '스케줄표 분석에 실패했습니다.'
      )
    } finally {
      setAutoImportLoading(false)
    }
  }

  function toggleAutoImportCandidate(id) {
    setAutoImportCandidates((prev) =>
      prev.map((candidate) =>
        candidate.id === id
          ? {
              ...candidate,
              selected: !candidate.selected,
            }
          : candidate
      )
    )
  }

  function toggleAllAutoImportCandidates() {
    setAutoImportCandidates((prev) => {
      const selectable = prev.filter(
        (candidate) => !candidate.duplicate
      )
      const shouldSelect =
        selectable.some(
          (candidate) => !candidate.selected
        )

      return prev.map((candidate) =>
        candidate.duplicate
          ? candidate
          : {
              ...candidate,
              selected: shouldSelect,
            }
      )
    })
  }

  async function handleSaveAutoImport() {
    if (!isAdmin) return

    const selected =
      autoImportCandidates.filter(
        (candidate) => candidate.selected
      )

    if (!selected.length) {
      setAutoImportError(
        '등록할 일정을 하나 이상 선택해주세요.'
      )
      return
    }

    for (const candidate of selected) {
      if (
        !candidate.title.trim() ||
        !candidate.event_date
      ) {
        setAutoImportError(
          '제목과 시작 날짜가 없는 일정이 있습니다. 확인해주세요.'
        )
        return
      }

      if (
        candidate.end_date &&
        candidate.end_date <
          candidate.event_date
      ) {
        setAutoImportError(
          `"${candidate.title}"의 종료 날짜가 시작 날짜보다 빠릅니다.`
        )
        return
      }

      const effectiveEndDate =
        candidate.end_date ||
        (candidate.end_time
          ? candidate.event_date
          : '')

      if (
        effectiveEndDate ===
          candidate.event_date &&
        candidate.event_time &&
        candidate.end_time &&
        candidate.end_time <
          candidate.event_time
      ) {
        setAutoImportError(
          `"${candidate.title}"의 종료 시간이 시작 시간보다 빠릅니다.`
        )
        return
      }
    }

    setAutoImportSaving(true)
    setAutoImportError('')

    const payloads = selected.map(
      (candidate) => ({
        title: candidate.title.trim(),
        calendar_title: candidate.calendar_title?.trim() || null,
        schedule_type:
          candidate.schedule_type,
        event_date:
          candidate.event_date,
        event_time:
          candidate.event_time || null,
        end_date:
          candidate.end_date ||
          (candidate.end_time
            ? candidate.event_date
            : null),
        end_time:
          candidate.end_time || null,
        place:
          candidate.place.trim() || null,
        address: null,
        members:
          candidate.schedule_type !== '기념일' &&
          candidate.schedule_type !== '예매일정' &&
          Array.isArray(candidate.members) &&
          candidate.members.length
            ? candidate.members
            : null,
        details:
          candidate.details.trim() || null,
        related_link:
          candidate.related_link.trim() ||
          null,
        related_link_text:
          candidate.related_link_text.trim() ||
          null,
        updated_at:
          new Date().toISOString(),
      })
    )

    const { data: insertedRows, error } = await supabase
      .from('schedules')
      .insert(payloads)
      .select('id, title, related_link')

    if (error) {
      console.error(
        '자동 등록 저장 실패:',
        error
      )
      setAutoImportError(
        `일정 등록에 실패했습니다.\n${error.message}`
      )
      setAutoImportSaving(false)
      return
    }

    if (Array.isArray(insertedRows) && insertedRows.length) {
      syncAndCollectEventInfo(insertedRows, { silent: true })
    }

    await loadSchedules()

    const savedCount = selected.length

    setAutoImportSaving(false)
    setShowAutoImport(false)
    setAutoImportCandidates([])
    setAutoImportStage('input')
    setAutoImportError('')

    alert(
      `${savedCount}개의 일정이 등록되었습니다.`
    )
  }

  async function handleLogin(e) {
    e.preventDefault()

    setLoginError('')
    setSignupMessage('')

    const { error } =
      await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      })

    if (error) {
      setLoginError(translateAuthError(error))
      return
    }

    setShowAuthPrompt(false)
  }

  async function handleSignup(e) {
    e.preventDefault()

    setLoginError('')
    setSignupMessage('')

    if (!email.trim() || !password) {
      setLoginError(
        '이메일과 비밀번호를 입력해주세요.'
      )
      return
    }

    if (password.length < 6) {
      setLoginError(
        '비밀번호는 6자 이상 입력해주세요.'
      )
      return
    }

    const { data, error } =
      await supabase.auth.signUp({
        email: email.trim(),
        password,
      })

    if (error) {
      setLoginError(translateAuthError(error))
      return
    }

    if (data.session) {
      setSignupMessage(
        '회원가입이 완료되었습니다.'
      )
      setShowAuthPrompt(false)
    } else {
      setSignupMessage(
        '회원가입이 완료되었습니다.'
      )
    }
  }

  async function handleLogout() {
    await supabase.auth.signOut()

    setSession(null)
    setProfile(null)
    setPage('calendar')
    setSelectedDate(null)
    setSelectedSchedules([])
    setSelectedSchedule(null)
    setMemos({})
    setMemoText({})
    setEditingMemoId(null)
    setAttendanceStatuses({})
    setMyRequests([])
    setAllRequests([])
    setEditingRequest(null)
    setShowRequestForm(false)
    setUpdates([])
    setEditingUpdate(null)
    setUpdateForm({ title: '', content: '', is_important: false, image_url: '', image_file: null })
    setUpdateError('')
  }

  function openNewScheduleForm(date = '') {
    setEditingSchedule(null)
    setEditingRecurringSchedule(null)
    setForm({ ...EMPTY_FORM, event_date: date || '' })
    setFormError('')
    setShowForm(true)
  }

  function openEditForm(schedule) {
    if (schedule?.isRecurringInstance) {
      const source = schedules.find((item) => String(item.id) === String(schedule.sourceScheduleId))
      if (source) schedule = source
    }
    if (schedule?.isRecurringVirtual) {
      const current = recurringTitleOverrides[schedule.recurringKey] || {}
      setEditingSchedule(null)
      setEditingRecurringSchedule(schedule)
      setForm({
        ...EMPTY_FORM,
        title: current.title || schedule.title || '',
        calendar_title: current.calendar_title ?? schedule.calendar_title ?? '',
        details: current.details ?? schedule.details ?? '',
      })
      setFormError('')
      setShowForm(true)
      return
    }
    setEditingRecurringSchedule(null)
    setEditingSchedule(schedule)

    setForm({
      title: schedule.title || '',
      calendar_title: schedule.calendar_title || '',
      schedule_type:
        TYPE_OPTIONS.includes(normalizeScheduleType(schedule.schedule_type))
          ? normalizeScheduleType(schedule.schedule_type)
          : '축제/행사',
      event_date: schedule.event_date || '',
      event_time: schedule.event_time
        ? schedule.event_time.slice(0, 5)
        : '',
      end_date: schedule.end_date || '',
      end_time: schedule.end_time
        ? schedule.end_time.slice(0, 5)
        : '',
      stage_time: schedule.stage_time || '',
      rehearsal_time: schedule.rehearsal_time || '',
      members: Array.isArray(schedule.members) ? schedule.members : [],
      setlist: schedule.setlist || '',
      place: schedule.place || '',
      address: schedule.address || '',
      details: schedule.details || '',
      related_link: schedule.related_link || '',
      related_link_text:
        schedule.related_link_text || '',
      recurrence_type: schedule.recurrence_type || 'none',
      recurrence_calendar: schedule.recurrence_calendar || 'solar',
      recurrence_month: schedule.recurrence_month ? String(schedule.recurrence_month) : '',
      recurrence_day: schedule.recurrence_day ? String(schedule.recurrence_day) : '',
    })

    setFormError('')
    setShowForm(true)
  }

  function closeForm() {
    setShowForm(false)
    setEditingSchedule(null)
    setEditingRecurringSchedule(null)
    setForm(EMPTY_FORM)
    setFormError('')
  }

  function handleFormChange(e) {
    const { name, value } = e.target

    setForm((prev) => ({
      ...prev,
      [name]: value,
    }))
  }

  async function handleSaveSchedule(e) {
    e.preventDefault()

    if (!isAdmin) return

    if (!form.title.trim()) {
      setFormError(
        '일정 제목을 입력해주세요.'
      )
      return
    }

    if (editingRecurringSchedule) {
      setSaving(true)
      setFormError('')

      const override = {
        title: form.title.trim(),
        calendar_title: form.calendar_title.trim(),
        details: form.details.trim(),
      }
      const { error } = await supabase
        .from('recurring_schedule_overrides')
        .upsert({
          recurring_key: editingRecurringSchedule.recurringKey,
          ...override,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'recurring_key' })

      if (error) {
        console.error('반복 기념일 설정 저장 실패:', error)
        setFormError(`기념일 설정 저장에 실패했습니다. ${error.message}`)
        setSaving(false)
        return
      }

      setRecurringTitleOverrides((prev) => ({
        ...prev,
        [editingRecurringSchedule.recurringKey]: override,
      }))
      const applyOverride = (item) =>
        item?.recurringKey === editingRecurringSchedule.recurringKey
          ? { ...item, ...override, calendar_title: override.calendar_title || '' }
          : item
      setSelectedSchedule((prev) => applyOverride(prev))
      setSelectedSchedules((prev) => prev.map(applyOverride))
      setSaving(false)
      closeForm()
      return
    }

    if (!form.event_date) {
      setFormError(
        '시작 날짜를 선택해주세요.'
      )
      return
    }

    if (form.recurrence_type === 'yearly' && form.schedule_type === '기념일') {
      const month = Number(form.recurrence_month)
      const day = Number(form.recurrence_day)
      if (!month || !day || month < 1 || month > 12 || day < 1 || day > 30) {
        setFormError('반복할 월과 일을 올바르게 입력해주세요. (음력은 1~30일)')
        return
      }
    }

    if (
      form.end_date &&
      form.end_date < form.event_date
    ) {
      setFormError(
        '종료 일자는 시작 일자보다 빠를 수 없습니다.'
      )
      return
    }

    const effectiveEndDate =
      form.end_date ||
      (form.end_time
        ? form.event_date
        : '')

    if (
      effectiveEndDate ===
        form.event_date &&
      form.event_time &&
      form.end_time &&
      form.end_time < form.event_time
    ) {
      setFormError(
        '같은 날짜라면 종료 시간은 시작 시간보다 빠를 수 없습니다.'
      )
      return
    }

    setSaving(true)
    setFormError('')

    const corePayload = {
      title: form.title.trim(),
      calendar_title: form.calendar_title.trim() || null,
      schedule_type: form.schedule_type,
      event_date: form.event_date,
      event_time: form.event_time || null,
      end_date: effectiveEndDate || null,
      end_time: form.end_time || null,
      place: form.place.trim() || null,
      address: form.address.trim() || null,
      details: form.details.trim() || null,
      related_link:
        form.related_link.trim() || null,
      related_link_text:
        form.related_link_text.trim() || null,
      recurrence_type: form.schedule_type === '기념일' ? form.recurrence_type : 'none',
      recurrence_calendar: form.schedule_type === '기념일' ? form.recurrence_calendar : 'solar',
      recurrence_month: form.schedule_type === '기념일' && form.recurrence_type === 'yearly' ? Number(form.recurrence_month) : null,
      recurrence_day: form.schedule_type === '기념일' && form.recurrence_type === 'yearly' ? Number(form.recurrence_day) : null,
      updated_at: new Date().toISOString(),
    }

    const isStageSchedule = !NON_PERFORMANCE_TYPES.includes(form.schedule_type)
    const canSelectMembers = form.schedule_type !== '기념일' && form.schedule_type !== '예매일정'

    const extendedPayload = {
      ...corePayload,
      stage_time: isStageSchedule ? (form.stage_time.trim() || null) : null,
      rehearsal_time: isStageSchedule ? (form.rehearsal_time.trim() || null) : null,
      members: canSelectMembers
        ? (Array.isArray(form.members) && form.members.length ? form.members : null)
        : null,
    }

    const savePayload = async (dataToSave) => {
      if (editingSchedule) {
        return supabase
          .from('schedules')
          .update(dataToSave)
          .eq('id', editingSchedule.id)
          .select('id, title, related_link')
          .single()
      }
      return supabase
        .from('schedules')
        .insert(dataToSave)
        .select('id, title, related_link')
        .single()
    }

    let { data: savedRow, error } = await savePayload(extendedPayload)
    let schemaMissingNotice = false

    if (error && /(?:column|schema cache)/i.test(error.message || '')) {
      const hasExtendedData = Boolean(
        extendedPayload.stage_time ||
        extendedPayload.rehearsal_time ||
        (extendedPayload.members && extendedPayload.members.length) ||
        extendedPayload.setlist
      )
      const fallbackResult = await savePayload(corePayload)
      savedRow = fallbackResult.data
      error = fallbackResult.error
      if (!error && hasExtendedData) {
        schemaMissingNotice = true
      }
    }

    if (error) {
      console.error(
        '일정 저장 실패:',
        error
      )

      setFormError(error.message)
      setSaving(false)
      return
    }

    if (savedRow && isCollectibleOfficialUrl(savedRow.related_link)) {
      syncAndCollectEventInfo([savedRow], { silent: true, singleScheduleId: savedRow.id })
    }

    await loadSchedules()

    setSaving(false)
    closeForm()
    setSelectedDate(null)
    setSelectedSchedules([])
    setSelectedSchedule(null)

    if (schemaMissingNotice) {
      alert('기본 일정은 저장되었습니다.\n무대 시간·참가 멤버를 저장하려면 테스트 Supabase에 컬럼 추가 SQL을 1회 실행해 주세요.')
    }
  }

  async function loadYbeezPolls() {
    setPollsLoading(true)
    const { data: pollsData, error: pollsErr } = await supabase
      .from('ybeez_polls')
      .select('*')
      .order('created_at', { ascending: false })
    if (pollsErr) {
      setPollsLoading(false)
      return
    }
    const { data: responsesData } = await supabase
      .from('ybeez_poll_responses')
      .select('id, poll_id, user_id, answer_text, comment, created_at, updated_at')
      .order('updated_at', { ascending: false })

    setYbeezPolls(pollsData || [])
    setYbeezPollResponses(responsesData || [])
    setPollsLoading(false)
  }

  function normalizePollAnswerKey(value) {
    return String(value || '')
      .replace(/\s+/g, '')
      .toLowerCase()
      .trim()
  }

  async function handleSubmitPollResponse(poll) {
    if (!session?.user?.id) {
      openAuthPrompt()
      return
    }
    const myExisting = ybeezPollResponses.filter(
      (r) => r.poll_id === poll.id && r.user_id === session.user.id
    )
    const draft = pollDrafts[poll.id] || { answer_text: '', comment: '', selectedOptions: [] }

    if (poll.poll_type === 'choice') {
      const selected = Array.isArray(draft.selectedOptions)
        ? draft.selectedOptions
        : myExisting.map((r) => r.answer_text).filter(Boolean)
      const sharedComment = String(draft.comment || '').trim()
      const entries = selected.slice(0, 3).map((opt, idx) => ({
        answer_text: String(opt).trim(),
        comment: idx === 0 ? sharedComment : '',
      }))
      if (!entries.length) {
        alert('보기를 1개 이상 선택해 주세요. (최대 3개)')
        return
      }
      setPollSubmittingId(poll.id)
      const { error: deleteErr } = await supabase
        .from('ybeez_poll_responses')
        .delete()
        .eq('poll_id', poll.id)
        .eq('user_id', session.user.id)
      if (deleteErr) {
        setPollSubmittingId('')
        alert(`응답 저장에 실패했습니다.\n${deleteErr.message}`)
        return
      }
      const nowIso = new Date().toISOString()
      const { error: insertErr } = await supabase
        .from('ybeez_poll_responses')
        .insert(
          entries.map((entry) => ({
            poll_id: poll.id,
            user_id: session.user.id,
            answer_text: entry.answer_text.slice(0, 80),
            comment: entry.comment ? entry.comment.slice(0, 200) : null,
            updated_at: nowIso,
          }))
        )
      setPollSubmittingId('')
      if (insertErr) {
        alert(`응답 저장에 실패했습니다.\n${insertErr.message}`)
        return
      }
      setPollDrafts((prev) => {
        const next = { ...prev }
        delete next[poll.id]
        return next
      })
      await loadYbeezPolls()
      return
    }

    if (myExisting.length >= 3) {
      alert('이미 이번 부문의 투표권 3표를 모두 사용하셨습니다.\n아래 내 답변에서 수정 또는 삭제 후 다시 투표할 수 있어요.')
      return
    }

    const answerText = String(draft.answer_text || '').trim()
    const commentText = String(draft.comment || '').trim()
    if (!answerText) {
      alert('곡 제목 또는 공연명을 입력해 주세요.')
      return
    }

    const newKey = normalizePollAnswerKey(answerText)
    if (myExisting.some((r) => normalizePollAnswerKey(r.answer_text) === newKey)) {
      alert(`"${answerText}" 항목은 이미 투표하셨습니다.\n부문별 중복 투표는 불가합니다.`)
      return
    }

    setPollSubmittingId(poll.id)
    const { error: insertErr } = await supabase
      .from('ybeez_poll_responses')
      .insert({
        poll_id: poll.id,
        user_id: session.user.id,
        answer_text: answerText.slice(0, 80),
        comment: commentText ? commentText.slice(0, 200) : null,
        updated_at: new Date().toISOString(),
      })

    setPollSubmittingId('')
    if (insertErr) {
      if (insertErr.code === '23505') {
        alert('이미 동일한 항목에 투표하셨거나 다중 투표 SQL 적용이 필요합니다.')
      } else {
        alert(`응답 저장에 실패했습니다.\n${insertErr.message}`)
      }
      return
    }
    setPollDrafts((prev) => ({
      ...prev,
      [poll.id]: { answer_text: '', comment: '' },
    }))
    await loadYbeezPolls()
  }

  async function handleUpdateSinglePollResponse(poll, resp) {
    if (!session?.user?.id || !resp?.id) return
    const answerText = String(editingPollRespDraft.answer_text || '').trim()
    const commentText = String(editingPollRespDraft.comment || '').trim()
    if (!answerText) {
      alert('답변을 입력해 주세요.')
      return
    }
    const newKey = normalizePollAnswerKey(answerText)
    const duplicates = ybeezPollResponses.some(
      (r) =>
        r.poll_id === poll.id &&
        r.user_id === session.user.id &&
        r.id !== resp.id &&
        normalizePollAnswerKey(r.answer_text) === newKey
    )
    if (duplicates) {
      alert(`"${answerText}" 항목은 이미 투표하셨습니다.\n부문별 중복 투표는 불가합니다.`)
      return
    }
    setPollSubmittingId(resp.id)
    const { error } = await supabase
      .from('ybeez_poll_responses')
      .update({
        answer_text: answerText.slice(0, 80),
        comment: commentText ? commentText.slice(0, 200) : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', resp.id)
      .eq('user_id', session.user.id)
    setPollSubmittingId('')
    if (error) {
      alert(`답변 수정에 실패했습니다.\n${error.message}`)
      return
    }
    setEditingPollRespId('')
    setEditingPollRespDraft({ answer_text: '', comment: '' })
    await loadYbeezPolls()
  }

  async function handleDeleteSinglePollResponse(respId) {
    if (!session?.user?.id || !respId) return
    if (!window.confirm('정말 삭제하시겠습니까?\n(삭제 시 투표권은 복구됩니다.)')) return
    setPollSubmittingId(respId)
    const { error } = await supabase
      .from('ybeez_poll_responses')
      .delete()
      .eq('id', respId)
      .eq('user_id', session.user.id)
    setPollSubmittingId('')
    if (error) {
      alert(`답변 삭제에 실패했습니다.\n${error.message}`)
      return
    }
    if (editingPollRespId === respId) {
      setEditingPollRespId('')
    }
    await loadYbeezPolls()
  }

  async function handleCreateYbeezPoll(e) {
    e.preventDefault()
    if (!isAdmin) return
    const title = newPollForm.title.trim()
    if (!title) {
      alert('설문 제목을 입력해 주세요.')
      return
    }
    const options = newPollForm.poll_type === 'choice'
      ? newPollForm.optionsText
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
      : []
    if (newPollForm.poll_type === 'choice' && options.length < 2) {
      alert('선택지 투표형은 보기를 2개 이상(한 줄에 하나씩) 입력해 주세요.')
      return
    }
    setPollSaving(true)
    const { error } = await supabase.from('ybeez_polls').insert({
      title,
      description: newPollForm.description.trim() || null,
      poll_type: newPollForm.poll_type,
      options: options.length ? options : null,
      is_active: true,
      is_published: true,
    })
    setPollSaving(false)
    if (error) {
      alert(`설문 등록에 실패했습니다.\n${error.message}`)
      return
    }
    setNewPollForm({ title: '', description: '', poll_type: 'free', optionsText: '' })
    setShowNewPollForm(false)
    await loadYbeezPolls()
  }

  async function handleTogglePollActive(poll) {
    if (!isAdmin) return
    const { error } = await supabase
      .from('ybeez_polls')
      .update({ is_active: !poll.is_active })
      .eq('id', poll.id)
    if (error) {
      alert(`상태 변경에 실패했습니다.\n${error.message}`)
      return
    }
    await loadYbeezPolls()
  }

  async function handleDeleteYbeezPoll(poll) {
    if (!isAdmin) return
    if (!window.confirm(`"${poll.title}" 설문을 삭제할까요? 참여 내역도 함께 삭제됩니다.`)) return
    const { error } = await supabase.from('ybeez_polls').delete().eq('id', poll.id)
    if (error) {
      alert(`설문 삭제에 실패했습니다.\n${error.message}`)
      return
    }
    await loadYbeezPolls()
  }

  function openSetlistEditor(schedule) {
    if (!isAdmin || !schedule) return
    setEditingSetlistSchedule(schedule)
    setSetlistDraft(schedule.setlist || '')
  }

  async function handleSaveSetlistOnly(e) {
    e.preventDefault()
    if (!isAdmin || !editingSetlistSchedule) return
    const extracted = extractSetlistFromPostText(setlistDraft)
    const normalizedSetlist = (extracted.length ? extracted : parseSetlistLines(setlistDraft)).join('\n')
    const savedSetlist = normalizedSetlist.trim() || null
    const targetId = editingSetlistSchedule.id
    setSetlistSaving(true)
    const { error } = await supabase
      .from('schedules')
      .update({
        setlist: savedSetlist,
        updated_at: new Date().toISOString(),
      })
      .eq('id', editingSetlistSchedule.id)
    setSetlistSaving(false)
    if (error) {
      alert(`셋리스트 저장에 실패했습니다.\n${error.message}`)
      return
    }
    setSelectedSchedule((prev) =>
      prev && prev.id === targetId ? { ...prev, setlist: savedSetlist } : prev
    )
    setEditingSetlistSchedule(null)
    setSetlistDraft('')
    setArchiveAddScheduleId('')
    await loadSchedules()
  }

  async function handleDeleteSchedule(
    schedule
  ) {
    if (!isAdmin || schedule?.isRecurringVirtual) return
    if (schedule?.isRecurringInstance) {
      schedule = schedules.find((item) => String(item.id) === String(schedule.sourceScheduleId)) || schedule
    }

    const confirmed = window.confirm(
      `"${schedule.title}" 일정을 삭제할까요?`
    )

    if (!confirmed) return

    const { error } = await supabase
      .from('schedules')
      .delete()
      .eq('id', schedule.id)

    if (error) {
      console.error(
        '일정 삭제 실패:',
        error
      )

      alert(
        `삭제에 실패했습니다.\n${error.message}`
      )

      return
    }

    await loadSchedules()

    setSelectedDate(null)
    setSelectedSchedules([])
    setSelectedSchedule(null)
  }

  // =========================
  // 개인 메모
  // =========================

  async function loadMemos(scheduleIds) {
    // 로그인 직후 메모 로딩에서 사용하는 일정 ID 목록
    // (이전 버전의 ids 오타로 로그인 후 화면이 암전되는 문제 방지)
    const ids = (scheduleIds || []).filter((id) => !String(id).startsWith('recurring-'))

    if (
      !session?.user ||
      !ids.length
    ) {
      setMemos({})
      setMemoText({})
      setEditingMemoId(null)
      return
    }

    const { data, error } =
      await supabase
        .from('memos')
        .select('*')
        .eq('user_id', session.user.id)
        .in('schedule_id', ids)

    if (error) {
      console.error(
        '메모 조회 실패:',
        error
      )

      return
    }

    const memoMap = {}
    const textMap = {}

    ;(data || []).forEach((memo) => {
      memoMap[memo.schedule_id] = memo
      textMap[memo.schedule_id] =
        memo.content
    })

    setMemos(memoMap)
    setMemoText(textMap)
    setEditingMemoId(null)
  }

  async function handleSaveMemo(
    scheduleId
  ) {
    if (!session?.user) return

    const content = (
      memoText[scheduleId] || ''
    ).trim()

    if (!content) return

    setMemoSaving(scheduleId)

    const existingMemo =
      memos[scheduleId]

    let result

    if (existingMemo) {
      result = await supabase
        .from('memos')
        .update({
          content,
          updated_at:
            new Date().toISOString(),
        })
        .eq('id', existingMemo.id)
        .eq(
          'user_id',
          session.user.id
        )
    } else {
      result = await supabase
        .from('memos')
        .insert({
          user_id: session.user.id,
          schedule_id: scheduleId,
          content,
        })
    }

    if (result.error) {
      console.error(
        '메모 저장 실패:',
        result.error
      )

      alert(
        `메모 저장에 실패했습니다.\n${result.error.message}`
      )

      setMemoSaving(null)
      return
    }

    await loadMemos(
      selectedSchedules.map(
        (schedule) => schedule.id
      )
    )

    setEditingMemoId(null)
    setMemoSaving(null)
  }

  async function handleDeleteMemo(
    scheduleId
  ) {
    if (!session?.user) return

    const memo = memos[scheduleId]

    if (!memo) return

    const confirmed = window.confirm(
      '이 메모를 삭제할까요?'
    )

    if (!confirmed) return

    const { error } = await supabase
      .from('memos')
      .delete()
      .eq('id', memo.id)
      .eq(
        'user_id',
        session.user.id
      )

    if (error) {
      console.error(
        '메모 삭제 실패:',
        error
      )

      alert(
        `메모 삭제에 실패했습니다.\n${error.message}`
      )

      return
    }

    setMemoText((prev) => ({
      ...prev,
      [scheduleId]: '',
    }))

    await loadMemos(
      selectedSchedules.map(
        (schedule) => schedule.id
      )
    )
  }

  function isScheduleOnDate(
    schedule,
    dateString
  ) {
    if (
      !schedule?.event_date ||
      !dateString
    ) {
      return false
    }

    const startDate =
      schedule.event_date

    const endDate =
      schedule.end_date ||
      startDate

    return (
      dateString >= startDate &&
      dateString <= endDate
    )
  }

  async function handleDateStringClick(
    date
  ) {
    if (!date) return

    const daySchedules =
      calendarSchedules
        .filter(
          (schedule) =>
            isScheduleOnDate(
              schedule,
              date
            )
        )
        .sort((a, b) => {
          const timeCompare = (
            a.event_time || '99:99'
          ).localeCompare(
            b.event_time || '99:99'
          )

          if (timeCompare !== 0) {
            return timeCompare
          }

          return a.title.localeCompare(
            b.title
          )
        })

    setSelectedDate(date)
    setSelectedSchedules(
      daySchedules
    )
    setSelectedSchedule(null)

    await loadMemos(
      daySchedules.map(
        (schedule) => schedule.id
      )
    )
  }

  async function handleEventClick(
    schedule,
    dateString = schedule?.event_date
  ) {
    if (!schedule) return

    const targetDate =
      dateString || schedule.event_date

    const daySchedules =
      calendarSchedules
        .filter((item) =>
          isScheduleOnDate(
            item,
            targetDate
          )
        )
        .sort((a, b) =>
          (
            a.event_time ||
            '99:99'
          ).localeCompare(
            b.event_time ||
              '99:99'
          )
        )

    setSelectedDate(targetDate)
    setSelectedSchedules(daySchedules)
    setSelectedSchedule(schedule)
    setDetailTab('basic')
    setEventInfoSearch('')
    setEventInfoCategoryFilter('전체')
    setExpandedInfoIds({})

    await loadMemos(
      daySchedules.map(
        (item) => item.id
      )
    )
  }

  function openAuthPrompt() {
    setLoginError('')
    setSignupMessage('')
    setShowAuthPrompt(true)
  }

  function closeAuthPrompt() {
    setShowAuthPrompt(false)
    setLoginError('')
    setSignupMessage('')
  }

  function closeScheduleOverlay() {
    setSelectedDate(null)
    setSelectedSchedules([])
    setSelectedSchedule(null)
    setDetailTab('basic')
    setEventInfoSearch('')
    setEventInfoCategoryFilter('전체')
    setExpandedInfoIds({})
  }

  function backToScheduleList() {
    setSelectedSchedule(null)
    setEditingMemoId(null)
    setDetailTab('basic')
    setEventInfoSearch('')
    setEventInfoCategoryFilter('전체')
    setExpandedInfoIds({})
  }

  // =========================
  // 요청사항
  // =========================

  function openRequestForm() {
    setEditingRequest(null)

    setRequestForm(
      EMPTY_REQUEST_FORM
    )

    setRequestError('')
    setShowRequestForm(true)
  }

  function openEditRequestForm(request) {
    setEditingRequest(request)

    setRequestForm({
      title: request.title || '',
      request_type:
        request.request_type === '기타'
          ? '개선사항'
          : request.request_type || '일정 추가',
      details: request.details || '',
    })

    setRequestError('')
    setShowRequestForm(true)
  }

  function closeRequestForm() {
    setShowRequestForm(false)
    setEditingRequest(null)
    setRequestForm(
      EMPTY_REQUEST_FORM
    )
    setRequestError('')
  }

  function handleRequestFormChange(e) {
    const { name, value } = e.target

    setRequestForm((prev) => ({
      ...prev,
      [name]: value,
    }))
  }

  async function handleSubmitRequest(e) {
    e.preventDefault()

    if (!session?.user) return

    if (!requestForm.title.trim()) {
      setRequestError(
        '제목을 입력해주세요.'
      )

      return
    }

    if (
      !requestForm.details.trim()
    ) {
      setRequestError(
        '요청 내용을 입력해주세요.'
      )

      return
    }

    setRequestSaving(true)
    setRequestError('')

    let result

    if (editingRequest) {
      if (
        editingRequest.submitter_email?.toLowerCase() !==
        session.user.email?.toLowerCase()
      ) {
        setRequestError(
          '본인이 작성한 요청사항만 수정할 수 있습니다.'
        )
        setRequestSaving(false)
        return
      }

      result = await supabase
        .from('schedule_requests')
        .update({
          title:
            requestForm.title.trim(),
          request_type:
            requestForm.request_type,
          details:
            requestForm.details.trim(),
        })
        .eq('id', editingRequest.id)
        .eq(
          'submitter_email',
          session.user.email
        )
    } else {
      result = await supabase
        .from('schedule_requests')
        .insert({
          title:
            requestForm.title.trim(),
          request_type:
            requestForm.request_type,
          details:
            requestForm.details.trim(),
          submitter_email:
            session.user.email,
        })
    }

    if (result.error) {
      console.error(
        editingRequest
          ? '요청사항 수정 실패:'
          : '요청사항 등록 실패:',
        result.error
      )

      setRequestError(
        result.error.message
      )
      setRequestSaving(false)
      return
    }

    if (!editingRequest) {
      supabase.functions
        .invoke('notify-schedule-request', {
          body: {
            title: requestForm.title.trim(),
            request_type: requestForm.request_type,
            details: requestForm.details.trim(),
            submitter_email: session.user.email,
          },
        })
        .catch(() => {})
    }

    await loadMyRequests()

    if (isAdmin) {
      await loadAllRequests()
    }

    setRequestSaving(false)
    closeRequestForm()

    alert(
      editingRequest
        ? '요청사항이 수정되었습니다.'
        : '요청사항이 등록되었습니다.'
    )
  }

  async function handleDeleteRequest(
    request
  ) {
    if (!session?.user) return

    if (
      request.submitter_email?.toLowerCase() !==
      session.user.email?.toLowerCase()
    ) {
      return
    }

    const confirmed = window.confirm(
      `"${request.title}" 요청사항을 삭제할까요?`
    )

    if (!confirmed) return

    const { error } = await supabase
      .from('schedule_requests')
      .delete()
      .eq('id', request.id)
      .eq(
        'submitter_email',
        session.user.email
      )

    if (error) {
      console.error(
        '요청사항 삭제 실패:',
        error
      )

      alert(
        `삭제에 실패했습니다.\n${error.message}`
      )

      return
    }

    if (!editingRequest) {
      supabase.functions
        .invoke('notify-schedule-request', {
          body: {
            title: requestForm.title.trim(),
            request_type: requestForm.request_type,
            details: requestForm.details.trim(),
            submitter_email: session.user.email,
          },
        })
        .catch(() => {})
    }

    await loadMyRequests()

    if (isAdmin) {
      await loadAllRequests()
    }
  }

  async function loadMyRequests() {
    if (!session?.user?.email) {
      setMyRequests([])
      return
    }

    const { data, error } =
      await supabase
        .from('schedule_requests')
        .select('*')
        .eq(
          'submitter_email',
          session.user.email
        )
        .order('created_at', {
          ascending: false,
        })

    if (error) {
      console.error(
        '내 요청사항 조회 실패:',
        error
      )

      return
    }

    setMyRequests(data || [])
  }

  async function loadAllRequests() {
    if (!isAdmin) {
      setAllRequests([])
      return
    }

    setRequestLoading(true)

    const { data, error } =
      await supabase
        .from('schedule_requests')
        .select('*')
        .order('created_at', {
          ascending: false,
        })

    if (error) {
      console.error(
        '요청사항 전체 조회 실패:',
        error
      )

      setRequestLoading(false)
      return
    }

    setAllRequests(data || [])
    setRequestLoading(false)
  }

  async function handleToggleRequestStatus(
    request
  ) {
    if (!isAdmin) return

    const nextStatus =
      request.status === '반영 완료'
        ? '반영 전'
        : '반영 완료'

    const { error } =
      await supabase
        .from('schedule_requests')
        .update({
          status: nextStatus,
        })
        .eq('id', request.id)

    if (error) {
      console.error(
        '요청사항 상태 변경 실패:',
        error
      )

      alert(
        `상태 변경에 실패했습니다.\n${error.message}`
      )

      return
    }

    await loadAllRequests()
  }

  // =========================
  // 업데이트 현황
  // =========================

  async function loadUpdates() {
    setUpdateLoading(true)
    setUpdateError('')

    const { data, error } = await supabase
      .from('updates')
      .select('*')
      .order('created_at', { ascending: false })

    if (error) {
      console.error('업데이트 현황 조회 실패:', error)
      setUpdateError(`업데이트 현황을 불러오지 못했습니다.\n${error.message}`)
      setUpdates([])
      setUpdateLoading(false)
      return
    }

    let rows = data || []
    const legacyTitle = '[업데이트] 상세 안내·셋리스트·방송 표기·리캡 기능 개선'
    const findSameDayOrLegacy = (item) =>
      rows.find((row) => {
        const t = String(row.title || '').trim()
        return t === item.title || t.startsWith(item.datePrefix) || t === legacyTitle
      })

    if (isAdmin) {
      for (const item of AUTO_RELEASE_UPDATES) {
        const matched = findSameDayOrLegacy(item)
        if (!matched) {
          const { data: insertedRow, error: autoInsertErr } = await supabase
            .from('updates')
            .insert({
              title: item.title,
              content: item.content,
              is_important: Boolean(item.is_important),
            })
            .select('*')
            .maybeSingle()
          if (!autoInsertErr && insertedRow) {
            rows = [insertedRow, ...rows]
          }
        } else if (
          matched.title === legacyTitle ||
          String(matched.content || '').trim() !== String(item.content || '').trim()
        ) {
          const { data: updatedRow, error: autoUpdateErr } = await supabase
            .from('updates')
            .update({
              title: item.title,
              content: item.content,
            })
            .eq('id', matched.id)
            .select('*')
            .maybeSingle()
          if (!autoUpdateErr && updatedRow) {
            rows = rows.map((r) => (r.id === updatedRow.id ? updatedRow : r))
          }
        }
      }
    }

    const fallbackAuto = AUTO_RELEASE_UPDATES.filter((item) => !findSameDayOrLegacy(item)).map(
      (item, idx) => ({ ...item, id: `auto-release-${item.datePrefix}-${idx}` })
    )
    const mergedUpdates = [...fallbackAuto, ...rows].sort((a, b) =>
      String(b.created_at || '').localeCompare(String(a.created_at || ''))
    )

    setUpdates(mergedUpdates)
    setUpdateLoading(false)
    refreshUpdateNotification(mergedUpdates)
    return mergedUpdates
  }

  const UPDATE_SEEN_KEY = 'yb-updates-last-seen-at-v1'
  const UPDATE_BASELINE_KEY = 'yb-updates-baseline-set-v1'

  async function refreshUpdateNotification(knownUpdates = null, userIdOverride = undefined) {
    let rows = knownUpdates
    if (!rows) {
      const { data, error } = await supabase
        .from('updates')
        .select('id, created_at, is_important')
        .order('created_at', { ascending: false })
        .limit(100)
      if (error) {
        console.warn('새 업데이트 확인 실패:', error)
        return
      }
      rows = data || []
    }

    const newestTime = rows[0]?.created_at || ''
    const userId = userIdOverride === undefined ? session?.user?.id : userIdOverride

    // 로그인 사용자는 계정별 Supabase 기록으로 읽음 여부를 판단한다.
    if (userId) {
      const { data: readStatus, error } = await supabase
        .from('update_read_status')
        .select('last_seen_at')
        .eq('user_id', userId)
        .maybeSingle()

      if (error) {
        console.warn('계정별 업데이트 읽음 상태 조회 실패:', error)
        // 조회에 실패했을 때는 알림을 숨기지 않고, 새 업데이트가 있으면 표시한다.
        setHasUnreadUpdates(Boolean(newestTime))
        return
      }

      // 해당 계정의 기록이 없으면 아직 읽지 않은 것으로 처리한다.
      const seenAt = readStatus?.last_seen_at || '1970-01-01T00:00:00.000Z'
      setHasUnreadUpdates(Boolean(newestTime && newestTime > seenAt))
      return
    }

    // 비로그인 방문자는 기존처럼 이 브라우저의 localStorage를 사용한다.
    if (!window.localStorage.getItem(UPDATE_BASELINE_KEY)) {
      window.localStorage.setItem(UPDATE_BASELINE_KEY, '1')
      if (newestTime) window.localStorage.setItem(UPDATE_SEEN_KEY, newestTime)
      setHasUnreadUpdates(false)
      return
    }

    const seenAt = window.localStorage.getItem(UPDATE_SEEN_KEY) || ''
    setHasUnreadUpdates(Boolean(newestTime && newestTime > seenAt))
  }

  async function markUpdatesAsSeen(rows = updates) {
    const newestTime = rows?.[0]?.created_at || new Date().toISOString()
    const userId = session?.user?.id

    if (userId) {
      const { error } = await supabase
        .from('update_read_status')
        .upsert(
          { user_id: userId, last_seen_at: newestTime },
          { onConflict: 'user_id' }
        )

      if (error) {
        console.warn('계정별 업데이트 읽음 상태 저장 실패:', error)
        return
      }
    } else {
      if (newestTime) window.localStorage.setItem(UPDATE_SEEN_KEY, newestTime)
    }

    setHasUnreadUpdates(false)
  }

  async function loadImportantNotice() {
    const { data, error } = await supabase
      .from('updates')
      .select('id, title, content, image_url, is_important, created_at')
      .eq('is_important', true)
      .order('created_at', { ascending: false })
      .limit(1)

    if (error) {
      console.warn('중요 공지 조회 실패:', error)
      return
    }

    const notice = data?.[0] || null
    setImportantNotice(notice)

    if (!notice) return

    const seenKey = `yb-important-notice-seen-${notice.id}`
    if (window.localStorage.getItem(seenKey) !== '1') {
      setShowImportantNotice(true)
    }
  }

  function closeImportantNotice() {
    if (importantNotice?.id) {
      window.localStorage.setItem(
        `yb-important-notice-seen-${importantNotice.id}`,
        '1'
      )
    }
    setShowImportantNotice(false)
  }

  function openNewUpdateForm() {
    if (!isAdmin) return
    setEditingUpdate(null)
    setShowUpdateForm(true)
    setUpdateForm({ title: '', content: '', is_important: false, image_url: '', image_file: null })
    setUpdateError('')
  }

  function openEditUpdateForm(update) {
    if (!isAdmin) return
    setEditingUpdate(update)
    setShowUpdateForm(true)
    setUpdateForm({
      title: update.title || '',
      content: update.content || '',
      is_important: Boolean(update.is_important),
      image_url: update.image_url || '',
      image_file: null,
    })
    setUpdateError('')
  }

  function cancelUpdateForm() {
    setEditingUpdate(null)
    setShowUpdateForm(false)
    setUpdateForm({ title: '', content: '', is_important: false, image_url: '', image_file: null })
    setUpdateError('')
  }

  async function handleSaveUpdate(e) {
    e.preventDefault()
    if (!isAdmin) return

    const title = updateForm.title.trim()
    const content = updateForm.content.trim()

    if (!title || !content) {
      setUpdateError('제목과 내용을 모두 입력해주세요.')
      return
    }

    setUpdateSaving(true)
    setUpdateError('')

    let imageUrl = updateForm.image_url || ''

    if (updateForm.image_file) {
      const file = updateForm.image_file
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
      const filePath = `${session?.user?.id || 'admin'}/${Date.now()}-${safeName}`

      const { error: uploadError } = await supabase.storage
        .from('update-images')
        .upload(filePath, file, { upsert: false })

      if (uploadError) {
        console.error('공지 이미지 업로드 실패:', uploadError)
        setUpdateError(`이미지 업로드에 실패했습니다.\n${uploadError.message}`)
        setUpdateSaving(false)
        return
      }

      const { data: publicUrlData } = supabase.storage
        .from('update-images')
        .getPublicUrl(filePath)

      imageUrl = publicUrlData?.publicUrl || ''
    }

    let result

    if (editingUpdate) {
      result = await supabase
        .from('updates')
        .update({
          title,
          content,
          image_url: imageUrl,
          is_important: updateForm.is_important,
          updated_at: new Date().toISOString(),
        })
        .eq('id', editingUpdate.id)
    } else {
      result = await supabase
        .from('updates')
        .insert({
          title,
          content,
          image_url: imageUrl,
          is_important: updateForm.is_important,
          author_id: session?.user?.id || null,
        })
    }

    if (result.error) {
      console.error('업데이트 저장 실패:', result.error)
      setUpdateError(result.error.message)
      setUpdateSaving(false)
      return
    }

    await loadUpdates()
    cancelUpdateForm()
    setUpdateSaving(false)
  }

  async function handleDeleteUpdate(update) {
    if (!isAdmin) return

    const confirmed = window.confirm(`\"${update.title}\" 업데이트를 삭제할까요?`)
    if (!confirmed) return

    const { error } = await supabase
      .from('updates')
      .delete()
      .eq('id', update.id)

    if (error) {
      console.error('업데이트 삭제 실패:', error)
      alert(`삭제에 실패했습니다.\n${error.message}`)
      return
    }

    if (editingUpdate?.id === update.id) {
      cancelUpdateForm()
    }

    await loadUpdates()
  }

  // =========================
  // 날짜 / 달력
  // =========================

  function getDaysInMonth(
    year,
    month
  ) {
    return new Date(
      year,
      month + 1,
      0
    ).getDate()
  }

  function getFirstDayOfMonth(
    year,
    month
  ) {
    return new Date(
      year,
      month,
      1
    ).getDay()
  }

  function toDateString(date) {
    const year =
      date.getFullYear()

    const month = String(
      date.getMonth() + 1
    ).padStart(2, '0')

    const day = String(
      date.getDate()
    ).padStart(2, '0')

    return `${year}-${month}-${day}`
  }

  function getWeekDates(date) {
    const base = new Date(date)
    const day = base.getDay()

    const start = new Date(base)

    start.setDate(
      base.getDate() - day
    )

    return Array.from(
      { length: 7 },
      (_, index) => {
        const current =
          new Date(start)

        current.setDate(
          start.getDate() + index
        )

        return current
      }
    )
  }

  function formatTime(time) {
    if (!time) return ''

    const [hourString, minute] =
      time.split(':')

    const hour =
      Number(hourString)

    if (hour === 0) {
      return `오전 12:${minute}`
    }

    if (hour < 12) {
      return `오전 ${hour}:${minute}`
    }

    if (hour === 12) {
      return `오후 12:${minute}`
    }

    return `오후 ${hour - 12}:${minute}`
  }

  function formatDateText(
    dateString
  ) {
    if (!dateString) return ''

    const [
      year,
      month,
      day,
    ] = dateString.split('-')

    return `${year}. ${Number(
      month
    )}. ${Number(day)}.`
  }

  function formatListDate(
    dateString
  ) {
    if (!dateString) return ''

    const [
      year,
      month,
      day,
    ] = dateString.split('-')

    return `${year}.${month}.${day}.`
  }

  function formatRequestDate(
    dateString
  ) {
    if (!dateString) return ''

    const date =
      new Date(dateString)

    if (
      Number.isNaN(
        date.getTime()
      )
    ) {
      return ''
    }

    return `${date.getFullYear()}.${String(
      date.getMonth() + 1
    ).padStart(2, '0')}.${String(
      date.getDate()
    ).padStart(2, '0')}`
  }

  function formatScheduleDateTime(
    schedule
  ) {
    if (!schedule?.event_date) {
      return ''
    }

    const startDate =
      formatDateText(
        schedule.event_date
      )

    const endDate =
      schedule.end_date &&
      schedule.end_date !==
        schedule.event_date
        ? formatDateText(
            schedule.end_date
          )
        : ''

    const startTime =
      schedule.event_time
        ? formatTime(
            schedule.event_time
          )
        : ''

    const endTime =
      schedule.end_time
        ? formatTime(
            schedule.end_time
          )
        : ''

    let result = startDate

    if (startTime) {
      result += ` ${startTime}`
    }

    if (endDate) {
      result += ` ~ ${endDate}`

      if (endTime) {
        result += ` ${endTime}`
      }
    } else if (endTime) {
      result += ` ~ ${endTime}`
    }

    return result
  }

  function formatScheduleTimeRange(
    schedule
  ) {
    const startTime =
      schedule.event_time
        ? formatTime(
            schedule.event_time
          )
        : ''

    const endTime =
      schedule.end_time
        ? formatTime(
            schedule.end_time
          )
        : ''

    if (startTime && endTime) {
      return `${startTime} ~ ${endTime}`
    }

    if (startTime) {
      return startTime
    }

    if (endTime) {
      return `~ ${endTime}`
    }

    if (
      schedule.schedule_type ===
      '기념일'
    ) {
      return ''
    }

    return '시간 미정'
  }

  function isSameDay(
    first,
    second
  ) {
    return (
      first.getFullYear() ===
        second.getFullYear() &&
      first.getMonth() ===
        second.getMonth() &&
      first.getDate() ===
        second.getDate()
    )
  }

  function getMonthTitle(date) {
    return `${date.getFullYear()}. ${String(
      date.getMonth() + 1
    ).padStart(2, '0')}`
  }

  function getWeekTitle(date) {
    // 일요일~토요일 한 주에서 과반수(4일 이상)가 속한 달(수요일 기준)로 주차를 계산
    // 예: 1월 31일(일)~2월 6일(토)은 수요일(2월 3일) 기준 '2월 1주'로 표기됨
    const weekStart = new Date(date.getFullYear(), date.getMonth(), date.getDate())
    weekStart.setDate(weekStart.getDate() - weekStart.getDay())
    const midWeek = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 3)

    const monthStart = new Date(midWeek.getFullYear(), midWeek.getMonth(), 1)
    const firstWednesdayDay = 1 + ((3 - monthStart.getDay() + 7) % 7)
    const weekNumber = Math.floor((midWeek.getDate() - firstWednesdayDay) / 7) + 1

    return `${midWeek.getMonth() + 1}월 ${weekNumber}주`
  }

  function moveCalendar(
    direction
  ) {
    setCalendarCursor(
      (prev) => {
        const next =
          new Date(prev)

        if (
          calendarView === 'week'
        ) {
          next.setDate(
            next.getDate() +
              direction * 7
          )
        } else {
          next.setMonth(
            next.getMonth() +
              direction
          )
          next.setDate(1)
        }

        return next
      }
    )
  }

  function moveToToday() {
    setCalendarCursor(
      new Date()
    )
  }

  const currentYear =
    calendarCursor.getFullYear()

  const currentMonth =
    calendarCursor.getMonth()

  const daysInMonth =
    getDaysInMonth(
      currentYear,
      currentMonth
    )

  const firstDay =
    getFirstDayOfMonth(
      currentYear,
      currentMonth
    )

  const calendarDays = []

  for (
    let i = 0;
    i < firstDay;
    i++
  ) {
    calendarDays.push(null)
  }

  for (
    let day = 1;
    day <= daysInMonth;
    day++
  ) {
    calendarDays.push(day)
  }

  const weekDates =
    getWeekDates(
      calendarCursor
    )

  // =========================
  // 검색 / 필터 적용
  // =========================

  const normalizedSearch =
    searchText.trim().toLowerCase()

  const filteredSchedules =
    useMemo(() => {
      return calendarSchedules.filter(
        (schedule) => {
          const matchesType =
            filterTypes.length === 0 ||
            filterTypes.includes(schedule.schedule_type)

          if (!matchesType) {
            return false
          }

          if (!normalizedSearch) {
            return true
          }

          const searchableText = [
            schedule.title,
            schedule.calendar_title,
            schedule.recurringKey,
            schedule.recurring_key,
            schedule.place,
            schedule.address,
            schedule.details,
            schedule.related_link,
            schedule.related_link_text,
            schedule.schedule_type,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()

          return searchableText.includes(
            normalizedSearch
          )
        }
      )
    }, [
      calendarSchedules,
      filterTypes,
      normalizedSearch,
    ])

  const agendaMonthStart = `${currentYear}-${String(
    currentMonth + 1
  ).padStart(2, '0')}-01`

  const agendaMonthEnd = `${currentYear}-${String(
    currentMonth + 1
  ).padStart(2, '0')}-${String(
    daysInMonth
  ).padStart(2, '0')}`

  const agendaSchedules =
    [...filteredSchedules]
      .filter((schedule) => {
        const scheduleStart =
          schedule.event_date

        const scheduleEnd =
          schedule.end_date ||
          schedule.event_date

        return (
          scheduleStart <=
            agendaMonthEnd &&
          scheduleEnd >=
            agendaMonthStart
        )
      })
      .sort((a, b) => {
        const dateCompare =
          a.event_date.localeCompare(
            b.event_date
          )

        if (
          dateCompare !== 0
        ) {
          return dateCompare
        }

        return (
          a.event_time ||
          '99:99'
        ).localeCompare(
          b.event_time ||
            '99:99'
        )
      })

  function getSchedulesForDate(
    day
  ) {
    if (!day) return []

    const date = `${currentYear}-${String(
      currentMonth + 1
    ).padStart(2, '0')}-${String(
      day
    ).padStart(2, '0')}`

    return filteredSchedules.filter(
      (schedule) =>
        isScheduleOnDate(
          schedule,
          date
        )
    )
  }

  function getWeekSchedules(
    dateString
  ) {
    return filteredSchedules
      .filter(
        (schedule) =>
          isScheduleOnDate(
            schedule,
            dateString
          )
      )
      .sort((a, b) =>
        (
          a.event_time ||
          '99:99'
        ).localeCompare(
          b.event_time ||
            '99:99'
        )
      )
  }

  // =========================
  // 주간 시간표
  // =========================

  const weekDateStrings =
    weekDates.map(toDateString)

  const weekSchedules =
    filteredSchedules.filter(
      (schedule) =>
        weekDateStrings.some(
          (dateString) =>
            isScheduleOnDate(
              schedule,
              dateString
            )
        )
    )

  const untimedWeekSchedules =
    weekSchedules
      .filter(
        (schedule) =>
          !schedule.event_time &&
          schedule.schedule_type !==
            '기념일'
      )
      .sort((a, b) =>
        a.event_date.localeCompare(
          b.event_date
        )
      )

  const untimedAnniversarySchedules =
    weekSchedules
      .filter(
        (schedule) =>
          schedule.schedule_type ===
            '기념일' &&
          !schedule.event_time
      )
      .sort((a, b) =>
        a.event_date.localeCompare(
          b.event_date
        )
      )

  const timedWeekSchedules =
    weekSchedules.filter(
      (schedule) =>
        !!schedule.event_time
    )

  function getMinutesFromTime(
    time
  ) {
    if (!time) return null

    const [
      hourString,
      minuteString,
    ] = time.split(':')

    const hour = Number(
      hourString
    )

    const minute = Number(
      minuteString
    )

    if (
      Number.isNaN(hour) ||
      Number.isNaN(minute)
    ) {
      return null
    }

    return hour * 60 + minute
  }

  const weekStartHour = 6
  const weekEndHour = 23
  const weekStartMinutes =
    weekStartHour * 60
  const weekEndMinutes =
    (weekEndHour + 1) * 60

  const weekTimeSlots =
    Array.from(
      {
        length:
          weekEndHour -
          weekStartHour +
          1,
      },
      (_, index) =>
        weekStartHour + index
    )

  function getScheduleTimeRange(
    schedule,
    dateString
  ) {
    const startDate =
      schedule.event_date

    const endDate =
      schedule.end_date ||
      startDate

    const startMinutes =
      getMinutesFromTime(
        schedule.event_time
      )

    const endMinutes =
      getMinutesFromTime(
        schedule.end_time
      )

    if (startMinutes === null) {
      return null
    }

    let rangeStart = 0
    let rangeEnd = 24 * 60

    if (dateString === startDate) {
      rangeStart = startMinutes
    }

    if (dateString === endDate) {
      rangeEnd =
        endMinutes !== null
          ? endMinutes
          : 24 * 60
    }

    if (startDate === endDate) {
      if (endMinutes === null) {
        rangeEnd = Math.min(
          startMinutes + 60,
          24 * 60
        )
      } else if (
        rangeEnd <= rangeStart
      ) {
        rangeEnd = Math.min(
          rangeStart + 60,
          24 * 60
        )
      }
    }

    return {
      start: rangeStart,
      end: rangeEnd,
    }
  }

  function getTimedSchedulesForDate(
    dateString
  ) {
    return timedWeekSchedules
      .filter((schedule) =>
        isScheduleOnDate(
          schedule,
          dateString
        )
      )
      .sort((a, b) =>
        (
          a.event_time ||
          '99:99'
        ).localeCompare(
          b.event_time ||
            '99:99'
        )
      )
  }

  function getAnniversariesForDate(
    dateString
  ) {
    return untimedAnniversarySchedules.filter(
      (schedule) =>
        isScheduleOnDate(
          schedule,
          dateString
        )
    )
  }

  async function handleWeekBlankClick(
    dateString
  ) {
    const anniversaries =
      getAnniversariesForDate(
        dateString
      )

    if (anniversaries.length === 1) {
      await handleEventClick(
        anniversaries[0],
        dateString
      )
    } else if (
      anniversaries.length > 1
    ) {
      setSelectedDate(dateString)
      setSelectedSchedules(
        anniversaries
      )
      setSelectedSchedule(null)
      await loadMemos(
        anniversaries.map(
          (schedule) => schedule.id
        )
      )
    }
  }

  // =========================
  // 관리자 요청사항 필터
  // =========================

  const filteredAdminRequests =
    useMemo(() => {
      if (
        requestStatusFilter ===
        'completed'
      ) {
        return allRequests.filter(
          (request) =>
            request.status ===
            '반영 완료'
        )
      }

      return allRequests.filter(
        (request) =>
          request.status !==
          '반영 완료'
      )
    }, [
      allRequests,
      requestStatusFilter,
    ])

  // =========================
  // 화면
  // =========================

  return (
    <div className="app">
      <style>{`
        .yb-logo-mark {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 42px;
          height: 42px;
          flex: 0 0 42px;
          border-radius: 0;
          background: transparent !important;
          color: #fff;
          overflow: hidden;
        }

        .yb-logo-image {
          display: block;
          width: 42px;
          height: 42px;
          object-fit: contain;
        }

        .calendar-day .date-number {
          display: inline-flex !important;
          align-items: center !important;
          justify-content: center !important;
          box-sizing: border-box !important;
          padding: 0 !important;
          line-height: 1 !important;
        }

        .calendar-day.today {
          background: rgba(159, 41, 64, 0.12) !important;
        }

        .calendar-day.today .date-number {
          top: 10px !important;
          left: 10px !important;
          background: transparent !important;
          border: 0 !important;
          box-shadow: none !important;
          color: #fff !important;
        }

        .calendar-day .events {
          overflow: visible !important;
          min-height: 0 !important;
        }

        .calendar-day .event {
          position: relative !important;
          display: flex !important;
          align-items: center !important;
          width: calc(100% + 6px) !important;
          min-width: 0 !important;
          gap: 0 !important;
          margin: 0 !important;
          padding: 0 !important;
          overflow: visible !important;
        }

        .calendar-day .event-title-row {
          position: relative !important;
          left: -3px !important;
          flex: 1 1 auto !important;
          width: calc(100% + 3px) !important;
          min-width: 0 !important;
          box-sizing: border-box !important;
          background: var(--event-bg, color-mix(in srgb, var(--event-color, #777) 24%, #202020)) !important;
          border-radius: 5px !important;
          border-left: 3px solid var(--event-color, #777) !important;
          overflow: visible !important;
        }


        .calendar-day .event-title-row > .event-title {
          box-sizing: border-box !important;
          display: block !important;
          flex: 1 1 auto !important;
          width: 100% !important;
          min-width: 0 !important;
        }

        .calendar-day .event-dot {
          display: none !important;
        }

        .calendar-day .event-title {
          display: block !important;
          flex: 1 1 auto !important;
          width: 100% !important;
          min-width: 0 !important;
          max-width: none !important;
          margin-top: 0 !important;
          margin-bottom: 0 !important;
          font-size: 14px !important;
          line-height: 1.15 !important;
          color: #fff !important;
          white-space: nowrap !important;
          overflow: hidden !important;
          text-overflow: clip !important;
        }

        .calendar-day .event-title {
          padding: 2px 6px !important;
          border-radius: 0 !important;
          background: transparent !important;
          border-left: 0 !important;
          box-sizing: border-box !important;
          text-align: left !important;
        }

        .calendar-day .event-title-row:has(.attendance-icon) {
          padding-right: 6px !important;
        }

        /* 달력 일정 위치/간격 */
        .calendar-day .events {
          margin-top: -2px !important;
          gap: 2px !important;
        }

        /* 날짜를 눌렀을 때 올라오는 목록/상세 모달 기본값 */
        .schedule-view-sheet.schedule-selection-sheet {
          height: auto !important;
          min-height: 0 !important;
          max-height: 66vh !important;
        }

        .schedule-view-sheet.schedule-detail-sheet {
          height: auto !important;
          min-height: 0 !important;
          max-height: calc(100dvh - 24px) !important;
        }

        .address-link,
        .place-link {
          color: #fff !important;
          text-decoration: underline !important;
          text-decoration-color: #666 !important;
          text-underline-offset: 3px;
          line-height: 1.45;
          word-break: break-word;
          cursor: pointer;
        }

        .place-text {
          color: #fff !important;
          line-height: 1.45;
          word-break: break-word;
        }

        .address-link:hover,
        .place-link:hover {
          color: #fff !important;
          text-decoration-color: #aaa !important;
        }

        .attendance-icon {
          flex: 0 0 auto !important;
          margin-left: 4px !important;
          padding: 0 !important;
          background: transparent !important;
          border: 0 !important;
          font-size: 11px !important;
          font-weight: 800 !important;
          line-height: 1 !important;
          pointer-events: none !important;
        }

        .attendance-icon.attendance-참석 {
          color: #34d399 !important;
        }
        .attendance-icon.attendance-미정 {
          color: #fbbf24 !important;
        }

        .calendar-day .event-title-row.is-attendance-absent {
          opacity: 0.45 !important;
        }

        .attendance-section {
          margin: 12px 0 16px;
          padding: 10px 11px;
          border: 1px solid #333;
          border-radius: 11px;
          background: #1b1b1b;
        }

        .attendance-heading {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 8px;
        }

        .attendance-heading strong { font-size: 12px; }
        .attendance-heading span { color: #777; font-size: 10px; }
        .attendance-buttons { display: flex; flex-wrap: wrap; gap: 6px; }
        .attendance-button,
        .attendance-reset-button {
          border: 1px solid #3a3a3a;
          border-radius: 8px;
          background: #151515;
          color: #aaa;
          padding: 7px 9px;
          font: inherit;
          font-size: 11px;
          font-weight: 800;
          cursor: pointer;
        }
        .attendance-button.active { border-color: #7b202d; background: #2a1b20; color: #fff; }
        .attendance-reset-button { color: #777; }
        .form-help { display: block; margin-top: 4px; color: #777; font-size: 10px; line-height: 1.4; }

        .agenda-item.past {
          opacity: 0.48;
        }

        .agenda-item.past:hover {
          opacity: 0.7;
        }

        .auth-switch-button {
          width: 100%;
          min-height: 42px;
          padding: 10px 12px;
          border: 1px solid #4a2b32 !important;
          border-radius: 9px;
          background: #171313 !important;
          color: #d8a3ad !important;
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
        }

        .auth-switch-button:hover {
          background: #211619 !important;
          border-color: #7b202d !important;
          color: #fff !important;
        }

        /* 검색 결과 목록: PC와 모바일에서 기존 UI에 맞는 작은 글씨 사용 */
        .search-results-list > div:first-child {
          font-size: 11px !important;
        }
        .search-results-list > div:last-child > button {
          min-width: 0 !important;
          padding: 7px 3px !important;
          gap: 8px !important;
          box-sizing: border-box !important;
        }
        .search-results-list > div:last-child > button span {
          min-width: 0 !important;
        }
        .search-results-list > div:last-child > button strong {
          font-size: 12px !important;
          line-height: 1.35 !important;
        }
        .search-results-list > div:last-child > button small {
          display: block;
          margin-top: 2px;
          font-size: 10px !important;
          line-height: 1.35 !important;
        }

        /* 일정 유형 필터 팝업: 캘린더 상단 및 주간 달력에 가려지지 않도록 표시 영역 확보 */
        .calendar-tools { position: relative !important; z-index: 80 !important; overflow: visible !important; }
        .schedule-type-filter-wrap { position: relative !important; z-index: 90 !important; overflow: visible !important; }
        .schedule-type-filter-panel { z-index: 95 !important; }
        .overlay { z-index: 1200 !important; }
        .calendar-card, .week-timetable-card, .timetable-scroll { overflow: visible; }
        @media (max-width: 700px) {
          .calendar-tools { z-index: 80 !important; }
          .schedule-type-filter-panel { max-width: calc(100vw - 24px) !important; box-sizing: border-box !important; }
        }

        /* 주간 달력: PC에서도 날짜별 이벤트 레이어가 각 날짜 칸 안에 머물도록 고정 */
        .timetable-scroll,
        .timetable,
        .timetable-body {
          min-width: 0 !important;
          max-width: 100% !important;
          box-sizing: border-box !important;
        }
        .timetable-header,
        .timetable-row {
          display: grid !important;
          grid-template-columns: 70px repeat(7, minmax(0, 1fr)) !important;
          width: 100% !important;
          min-width: 0 !important;
          box-sizing: border-box !important;
        }
        .timetable-events-layer {
          left: 0 !important;
          right: 0 !important;
          width: 100% !important;
          grid-template-columns: 70px repeat(7, minmax(0, 1fr)) !important;
          min-width: 0 !important;
          box-sizing: border-box !important;
          overflow: hidden !important;
        }
        .timetable-day-event-layer {
          min-width: 0 !important;
          width: 100% !important;
          max-width: 100% !important;
          padding: 0 3px !important;
          overflow: hidden !important;
          box-sizing: border-box !important;
        }
        .timetable-event {
          left: 3px !important;
          right: 3px !important;
          width: auto !important;
          max-width: calc(100% - 6px) !important;
          min-width: 0 !important;
          box-sizing: border-box !important;
        }
        .timetable-row > .time-label,
        .timetable-header > .time-column-head {
          min-width: 0 !important;
          width: auto !important;
          box-sizing: border-box !important;
        }
        .timetable-row > .timetable-cell {
          min-width: 0 !important;
          width: auto !important;
          box-sizing: border-box !important;
        }

        .timetable-day-head {
          position: relative !important;
          padding: 0 3px 7px !important;
          overflow: visible !important;
          min-width: 0;
          box-sizing: border-box;
        }

        .timetable-day-head > strong {
          white-space: nowrap;
          font-size: clamp(10px, 2.8vw, 13px);
          letter-spacing: -0.4px;
        }

        .timetable-day-head > span:not(.timetable-anniversary-badge) {
          display: block;
          margin: 0 0 4px !important;
        }

        .timetable-day-head > strong {
          display: block;
          line-height: 1.1;
        }

        .timetable-anniversary-badge {
          position: absolute !important;
          top: 3px !important;
          right: 4px !important;
          left: auto !important;
          transform: none !important;
          margin: 0 !important;
          padding: 2px 5px !important;
          border: 0 !important;
          border-radius: 999px !important;
          background: rgba(217, 201, 0, 0.14) !important;
          color: #D9C900 !important;
          font-size: 8px !important;
          font-weight: 800 !important;
          line-height: 1.2 !important;
          white-space: nowrap;
          z-index: 2;
          pointer-events: none;
        }

        .calendar-header > .admin-list-actions {
          flex: 0 0 auto;
        }

        .logo-title {
          font-weight: 800;
          letter-spacing: -0.4px;
        }

        .timetable-body {
          position: relative;
        }

        .timetable-row {
          height: 72px !important;
          min-height: 72px !important;
        }

        .timetable-events-layer {
          position: absolute;
          inset: 0;
          display: grid;
          grid-template-columns: 70px repeat(7, minmax(0, 1fr));
          width: 100%;
          min-width: 0;
          box-sizing: border-box;
          pointer-events: none;
          z-index: 5;
          overflow: hidden;
        }

        .timetable-day-event-layer {
          position: relative;
          width: 100%;
          min-width: 0;
          max-width: 100%;
          height: 100%;
          padding: 0 4px;
          box-sizing: border-box;
          overflow: hidden;
        }

        .timetable-event {
          position: absolute;
          left: 4px;
          right: 4px;
          margin: 0;
          min-height: 24px;
          padding: 5px 6px 5px 8px;
          overflow: hidden;
          border: 0;
          border-left: 3px solid var(--event-color, #999);
          border-radius: 7px;
          z-index: 2;
          background: color-mix(
            in srgb,
            var(--event-color, #999) 18%,
            #181818
          );
          color: #fff;
          text-align: left;
          cursor: pointer;
          pointer-events: auto;
          box-sizing: border-box;
        }

        .timetable-event {
          background: color-mix(in srgb, var(--event-color, #999) 24%, #202020) !important;
          border-left: 4px solid var(--event-color, #999) !important;
        }

        .timetable-event:hover {
          filter: brightness(0.97);
        }

        .timetable-event-time {
          display: block;
          margin-bottom: 2px;
          color: #c0c0c0;
          font-size: 10px;
          font-weight: 700;
          line-height: 1.2;
        }

        .timetable-event-title {
          display: -webkit-box;
          overflow: hidden;
          color: #fff;
          font-size: 12px;
          font-weight: 700;
          line-height: 1.3;
          -webkit-box-orient: vertical;
          -webkit-line-clamp: 3;
        }



        /* 모바일 주간 달력에서는 전체 일정명 대신 요약명을 표시 */
        .timetable-event-summary-title {
          display: none !important;
        }
        @media (max-width: 700px) {
          .timetable-event-full-title {
            display: none !important;
          }
          .timetable-event-summary-title {
            display: -webkit-box !important;
            overflow: hidden !important;
            -webkit-box-orient: vertical !important;
            -webkit-line-clamp: 2 !important;
            overflow-wrap: anywhere !important;
          }
        }

        .timetable-anniversary {
          position: absolute;
          inset: 0;
          border: 0;
          border-radius: 0;
          background: rgba(255, 227, 0, 0.055);
          color: #fff;
          pointer-events: none;
          box-sizing: border-box;
          z-index: 0;
        }

        .timetable-anniversary span,
        .timetable-anniversary strong {
          display: none;
        }

        .timetable-anniversary-badge {
          display: inline-flex !important;
          align-items: center;
          margin-top: 5px;
          padding: 3px 7px;
          border: 1px solid rgba(255, 227, 0, 0.65);
          border-radius: 999px;
          background: rgba(255, 227, 0, 0.16);
          color: #FFE300 !important;
          font-size: 9px !important;
          font-weight: 800;
        }

        .list-item-date {
          display: flex;
          flex-direction: column;
          justify-content: center;
          gap: 3px;
          flex: 0 0 120px;
          min-width: 0;
        }

        .list-item-date-text {
          font-size: 13px;
          font-weight: 800;
          line-height: 1.2;
          white-space: nowrap;
        }

        .list-item-date-mobile {
          display: none;
        }

        .list-item-time-text {
          color: #777;
          font-size: 11px;
          line-height: 1.2;
          white-space: normal;
        }

        .schedule-detail {
          padding-top: 2px;
        }

        .address-link {
          color: #d7d7d7;
          text-decoration: none;
          line-height: 1.45;
          word-break: break-word;
          cursor: pointer;
        }

        .address-link:hover {
          color: #ffffff;
          text-decoration: underline;
          text-underline-offset: 3px;
        }

        .schedule-detail > p {
          margin: 8px 0;
          color: #888;
          text-align: center;
        }

        .schedule-selection-list {
          display: grid;
          gap: 9px;
        }

        .schedule-selection-item {
          display: grid;
          grid-template-columns: 9px minmax(0, 1fr) auto;
          align-items: center;
          gap: 10px;
          width: 100%;
          padding: 14px 13px;
          border: 1px solid #353535;
          border-radius: 13px;
          background: #202020;
          color: #f4f4f4;
          text-align: left;
          box-shadow: 0 2px 12px rgba(0,0,0,0.18);
          cursor: pointer;
          box-sizing: border-box;
          transition: background 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
        }

        .schedule-selection-item:hover {
          background: #282828;
          border-color: #454545;
          transform: translateY(-1px);
        }

        .selection-type-dot {
          width: 8px;
          height: 34px;
          border-radius: 99px;
        }

        .selection-main {
          display: grid;
          gap: 3px;
          min-width: 0;
        }

        .selection-type {
          color: #a8a8a8;
          font-size: 10px;
          font-weight: 700;
        }

        .selection-main strong {
          overflow: hidden;
          font-size: 14px;
          line-height: 1.35;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .selection-time {
          color: #9a9a9a;
          font-size: 11px;
        }

        .selection-arrow {
          color: #8d8d8d;
          font-size: 22px;
        }

        .auth-sheet {
          max-width: 460px;
        }

        .auth-prompt-text {
          margin: 0 0 18px;
          color: #666;
          font-size: 13px;
          line-height: 1.6;
        }

        .auth-form {
          display: grid;
          gap: 9px;
        }

        .auth-form input {
          width: 100%;
          box-sizing: border-box;
          padding: 12px 13px;
          border: 1px solid #ddd;
          border-radius: 9px;
          font: inherit;
        }

        .auth-form > button[type='submit'] {
          padding: 12px;
          border: 0;
          border-radius: 9px;
          background: #171717;
          color: #fff;
          font-weight: 700;
          cursor: pointer;
        }

        .login-required-button {
          width: 100%;
          padding: 11px 12px;
          border: 1px dashed #d5d5d5;
          border-radius: 9px;
          background: #fafafa;
          color: #777;
          font-size: 12px;
          cursor: pointer;
        }

        .admin-list-actions {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          gap: 8px;
          flex-wrap: wrap;
        }

        .schedule-list-toolbar {
          display: flex;
          align-items: center;
          gap: 9px;
          margin: 0 0 14px;
          padding: 0 2px;
        }

        .schedule-list-filter-label {
          color: #8f8f8f;
          font-size: 12px;
          font-weight: 700;
        }

        .schedule-list-filter {
          min-height: 36px;
          padding: 0 32px 0 11px;
          border: 1px solid #353535;
          border-radius: 9px;
          background: #1b1b1b;
          color: #f1f1f1;
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
        }

        .schedule-list-count {
          color: #777;
          font-size: 11px;
        }

        @media (max-width: 700px) {
          .calendar-view-select {
            width: auto !important;
            min-width: 72px !important;
            white-space: nowrap !important;
            flex: 0 0 auto !important;
          }

          .calendar-day {
            display: flex !important;
            flex-direction: column !important;
            align-items: stretch !important;
            justify-content: flex-start !important;
            min-width: 0 !important;
            max-width: 100% !important;
            width: 100% !important;
            min-height: 80px !important;
            height: auto !important;
            padding: 4px 1.5px 5px !important;
            box-sizing: border-box !important;
            overflow: hidden !important;
          }

          .calendar-day .date-number {
            position: static !important;
            display: inline-flex !important;
            align-items: center !important;
            justify-content: center !important;
            width: fit-content !important;
            min-width: 17px !important;
            height: 17px !important;
            margin: 0 0 3px 3px !important;
            padding: 0 2px !important;
            line-height: 1 !important;
            font-size: 11px !important;
            text-align: center !important;
          }

          .calendar-day.today .date-number {
            position: static !important;
            width: 18px !important;
            height: 18px !important;
            margin: 0 0 3px 3px !important;
            padding: 0 !important;
          }

          .calendar-day .events {
            position: static !important;
            display: flex !important;
            flex-direction: column !important;
            gap: 2px !important;
            margin: 0 !important;
            width: 100% !important;
            max-width: 100% !important;
            padding: 0 !important;
            box-sizing: border-box !important;
            transform: none !important;
            max-height: none !important;
            overflow: visible !important;
          }

          .calendar-day .event {
            position: relative !important;
            left: 0 !important;
            box-sizing: border-box !important;
            width: 100% !important;
            min-height: 14px !important;
            height: auto !important;
            flex: 0 0 auto !important;
            min-width: 0 !important;
            max-width: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: hidden !important;
          }

          .calendar-day .event-title-row {
            position: relative !important;
            left: 0 !important;
            width: 100% !important;
            flex: 1 1 100% !important;
            min-width: 0 !important;
            max-width: 100% !important;
            margin: 0 !important;
            box-sizing: border-box !important;
            overflow: hidden !important;
          }

          .calendar-day .event-title {
            display: -webkit-box !important;
            -webkit-line-clamp: 2 !important;
            -webkit-box-orient: vertical !important;
            white-space: normal !important;
            overflow: hidden !important;
            word-break: keep-all !important;
            overflow-wrap: anywhere !important;
            font-size: 9px !important;
            line-height: 1.15 !important;
            letter-spacing: -0.6px !important;
            padding: 2px 3px !important;
            text-overflow: ellipsis !important;
          }

          .calendar-day .event-title-row:has(.attendance-icon) .event-title {
            padding: 2px 13px 2px 3px !important;
          }

          .calendar-day .attendance-icon {
            position: absolute !important;
            right: 2px !important;
            top: 50% !important;
            transform: translateY(-50%) !important;
            margin-left: 0 !important;
            font-size: 9px !important;
          }

          .calendar-day .attendance-icon {
            left: auto !important;
            right: 2px !important;
            top: 2px !important;
            transform: none !important;
            width: 6px !important;
            height: 6px !important;
            font-size: 0 !important;
            border-width: 0 !important;
          }

          .schedule-list-toolbar {
            gap: 7px;
            margin-bottom: 11px;
          }

          .schedule-list-filter {
            min-height: 34px;
            max-width: 170px;
          }
        }

        .info-menu-grid {
          display: flex;
          flex-direction: column;
          gap: 12px;
          margin-top: 22px;
        }

        .info-menu-card {
          display: flex;
          align-items: center;
          gap: 14px;
          width: 100%;
          text-align: left;
          border: 1px solid #2e2e2e;
          border-radius: 14px;
          background: linear-gradient(135deg, #191919 0%, #121212 100%);
          color: #fff;
          padding: 16px 18px;
          cursor: pointer;
          transition: border-color 0.15s ease, transform 0.15s ease, background 0.15s ease;
        }

        .info-menu-card:hover {
          border-color: #7b202d;
          background: linear-gradient(135deg, rgba(123, 32, 45, 0.18) 0%, #141414 100%);
          transform: translateY(-1px);
        }

        .info-menu-icon {
          flex: 0 0 42px;
          width: 42px;
          height: 42px;
          border-radius: 11px;
          background: rgba(123, 32, 45, 0.22);
          border: 1px solid #4d2028;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-size: 19px;
          line-height: 1;
        }

        .info-menu-card.is-admin-card .info-menu-icon {
          background: #232323;
          border-color: #3a3a3a;
        }

        .info-menu-content {
          flex: 1 1 auto;
          min-width: 0;
        }

        .info-menu-card strong {
          display: flex;
          align-items: center;
          gap: 7px;
          font-size: 16px;
          font-weight: 800;
          margin-bottom: 4px;
          color: #fff;
        }

        .info-menu-arrow {
          flex: 0 0 auto;
          font-size: 20px;
          color: #777;
          line-height: 1;
        }

        .info-menu-card:hover .info-menu-arrow {
          color: #ea8e9c;
        }

        .new-update-dot {
          display: inline-block;
          width: 7px;
          height: 7px;
          flex: 0 0 7px;
          border-radius: 50%;
          background: #ff4d67;
          box-shadow: 0 0 8px rgba(255, 77, 103, 0.65);
          vertical-align: middle;
        }

        .info-menu-card .info-menu-desc {
          display: block;
          color: #a6a6a6;
          font-size: 13px;
          line-height: 1.45;
        }

        .guide-gallery-card { width: 100%; }
        .guide-gallery-card .guide-image-list { width: 100%; max-width: 680px; margin: 0 auto; }
        .guide-gallery-card .guide-image-item { border: 0; border-radius: 0; background: transparent; }
        .guide-gallery-card .guide-image-link { cursor: default; }
        @media (min-width: 768px) { .guide-gallery-card .guide-image-list { max-width: 620px; } }
        @media (max-width: 767px) { .guide-gallery-card .guide-image-list { max-width: 100%; } }
        .guide-admin-panel { margin: 18px 0 22px; padding: 16px; border: 1px solid #454545; border-radius: 12px; background: #181818; }
        .guide-admin-panel > strong { display: block; margin-bottom: 5px; }
        .guide-admin-panel p { margin: 6px 0 12px; color: #aaa; line-height: 1.5; }
        .guide-upload-button { display: inline-flex; align-items: center; justify-content: center; min-height: 42px; padding: 0 16px; border-radius: 9px; background: #852c3c; color: #fff; font-weight: 600; cursor: pointer; }
        .guide-upload-button input { display: none; }
        .guide-status-message { margin-top: 10px !important; color: #f0a0b4 !important; }
        .guide-image-list { display: flex; flex-direction: column; gap: 20px; margin-top: 18px; }
        .guide-image-item { overflow: hidden; border: 1px solid #353535; border-radius: 12px; background: #101010; }
        .guide-image-link { display: block; line-height: 0; }
        .guide-image-link img { display: block; width: 100%; height: auto; object-fit: contain; }
        .guide-image-controls { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; flex-wrap: wrap; }
        .guide-image-controls span { color: #ccc; font-size: 13px; overflow-wrap: anywhere; }
        .guide-image-controls div { display: flex; gap: 6px; }
        .guide-image-controls button { border: 1px solid #4a4a4a; border-radius: 7px; padding: 7px 10px; background: #222; color: #eee; cursor: pointer; }
        .guide-image-controls button:disabled { opacity: .35; cursor: default; }
        .guide-image-controls .guide-delete-button { color: #ff9aaa; }
        .guide-empty-state { margin-top: 18px; padding: 24px 16px; border: 1px dashed #484848; border-radius: 10px; text-align: center; }
        .guide-empty-state p { margin: 6px 0; }
        .info-detail-card {
          margin-top: 16px;
          padding: 18px;
          border: 1px solid #333;
          border-radius: 12px;
          background: #1d1d1d;
        }

        .info-detail-card h2 { margin: 0 0 12px; }
        .info-detail-card p { margin: 7px 0; color: #ccc; line-height: 1.6; }

        @media (max-width: 700px) {
          .info-menu-grid { grid-template-columns: 1fr; }
        }

        /* 업데이트 현황 전용 UI */
        .update-page .list-page-header {
          margin-bottom: 22px;
        }

        .update-post-row { padding: 0 !important; overflow: hidden; }
        .update-post-toggle { display: flex; align-items: center; justify-content: space-between; gap: 14px; width: 100%; padding: 14px 15px; border: 0; background: transparent; color: #f5f5f5; text-align: left; cursor: pointer; }
        .update-post-heading { display: flex; align-items: center; gap: 9px; min-width: 0; flex-wrap: wrap; }
        .update-post-title { font-size: 14px; font-weight: 700; line-height: 1.45; overflow-wrap: anywhere; }
        .update-post-trailing { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
        .update-post-chevron { color: #aaa; font-size: 20px; line-height: 1; }
        .update-post-detail { padding: 0 15px 15px; border-top: 1px solid #303030; }
        .update-post-detail .update-card-image { display: block; width: auto; max-width: 100%; max-height: none; height: auto; margin: 14px auto 0; cursor: zoom-in; border-radius: 8px; }
        .update-image-lightbox { position: fixed; inset: 0; z-index: 10050; display: flex; align-items: center; justify-content: center; padding: 24px; box-sizing: border-box; background: rgba(0,0,0,.9); cursor: zoom-out; overflow: auto; }
        .update-image-lightbox img { display: block; max-width: 96vw; max-height: 92dvh; width: auto; height: auto; object-fit: contain; border-radius: 4px; }
        .update-image-lightbox-close { position: absolute; top: 14px; right: 18px; width: 42px; height: 42px; border: 1px solid #555; border-radius: 50%; background: #222; color: #fff; font-size: 28px; line-height: 1; cursor: pointer; }
        .update-image-zoom-controls { display: none; }
        @media (min-width: 701px) {
          /* PC: 본문 미리보기는 적당한 크기, 클릭 시 열리는 뷰어는 더 크게 */
          .update-post-detail .update-card-image { width: auto; max-width: min(100%, 1020px); max-height: 90vh; object-fit: contain; }
          .update-image-lightbox { padding: 20px; overflow: auto; }
          .update-image-lightbox img { width: auto; height: auto; max-width: 88vw; max-height: 84dvh; cursor: zoom-in; transform: scale(var(--image-zoom, 1)); transform-origin: center center; transition: transform .08s linear; }
          .update-image-lightbox img.is-zoomed { max-width: 88vw; max-height: 84dvh; cursor: zoom-in; }
          .update-image-zoom-controls { position: absolute; bottom: 18px; left: 50%; transform: translateX(-50%); display: flex; gap: 8px; z-index: 2; }
          .update-image-zoom-controls button { min-width: 42px; height: 40px; border: 1px solid #666; border-radius: 20px; background: #222; color: #fff; font-size: 20px; cursor: pointer; }
        }
        @media (max-width: 700px) { .update-image-lightbox { padding: 12px; } .update-image-lightbox img { max-width: 98vw; max-height: 88dvh; } }
        .update-post-detail .update-card-content { margin: 14px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
        .update-post-detail .update-card-actions { margin-top: 14px; }
        .update-post-row.is-expanded { border-color: #5b3038; }
        @media (max-width: 700px) {
          .update-post-toggle { align-items: flex-start; padding: 12px; gap: 8px; }
          .update-post-title { font-size: 13px; }
          .update-post-trailing { gap: 6px; }
          .update-post-trailing .update-card-date { font-size: 10px; }
          .update-post-detail { padding: 0 12px 12px; }
        }

        .update-editor-overlay {
          position: fixed;
          inset: 0;
          z-index: 100;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 20px;
          background: rgba(0,0,0,.68);
          box-sizing: border-box;
        }

        .update-editor {
          width: min(620px, 100%);
          max-height: min(760px, calc(100dvh - 40px));
          overflow-y: auto;
          padding: 22px;
          border: 1px solid #363636;
          border-radius: 18px;
          background: #171717;
          box-shadow: 0 24px 70px rgba(0,0,0,.45);
          box-sizing: border-box;
        }

        .update-editor-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 18px;
        }

        .update-editor-header h2 {
          margin: 0;
          color: #fff;
          font-size: 18px;
          line-height: 1.35;
        }

        .update-editor-close {
          width: 34px;
          height: 34px;
          flex: 0 0 34px;
          border: 1px solid #383838;
          border-radius: 9px;
          background: #202020;
          color: #aaa;
          font-size: 20px;
          line-height: 1;
          cursor: pointer;
        }

        .update-editor-form {
          display: grid;
          gap: 12px;
        }

        .update-editor-form input[type='text'],
        .update-editor-form textarea {
          width: 100%;
          box-sizing: border-box;
          border: 1px solid #363636;
          border-radius: 10px;
          background: #222;
          color: #f4f4f4;
          outline: none;
          font: inherit;
        }

        .update-editor-form input[type='text'] {
          height: 48px;
          padding: 0 14px;
          font-size: 14px;
        }

        .update-editor-form textarea {
          min-height: 180px;
          padding: 13px 14px;
          font-size: 13px;
          line-height: 1.65;
          resize: vertical;
        }

        .update-editor-form input[type='text']:focus,
        .update-editor-form textarea:focus {
          border-color: #7b202d;
          box-shadow: 0 0 0 2px rgba(123,32,45,.18);
        }

        .update-editor-form input::placeholder,
        .update-editor-form textarea::placeholder {
          color: #777;
        }

        .update-image-field {
          display: grid;
          gap: 7px;
        }

        .update-image-label {
          color: #ddd;
          font-size: 12px;
          font-weight: 700;
        }

        .update-image-field input[type='file'] {
          width: 100%;
          box-sizing: border-box;
          color: #aaa;
          font: inherit;
          font-size: 12px;
        }

        .update-image-preview,
        .update-card-image,
        .important-notice-image {
          display: block;
          width: 100%;
          max-width: 100%;
          height: auto;
          border-radius: 10px;
          object-fit: contain;
        }

        .update-image-preview {
          max-height: 260px;
          background: #111;
        }

        .update-image-name {
          margin: 0;
          color: #888;
          font-size: 11px;
        }

        .update-card-image {
          margin: 0 0 11px;
          max-height: 520px;
          background: #111;
        }

        .update-important-check {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          width: fit-content;
          color: #ddd;
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
        }

        .update-important-check input {
          width: 15px;
          height: 15px;
          margin: 0;
          accent-color: #a52a3b;
        }

        .update-editor-error {
          margin: 0;
          padding: 9px 11px;
          border: 1px solid #54252b;
          border-radius: 9px;
          background: #25181a;
          color: #e9a5ad;
          font-size: 12px;
          line-height: 1.5;
          white-space: pre-line;
        }

        .update-editor-actions {
          display: flex;
          justify-content: flex-end;
          gap: 8px;
          margin-top: 3px;
        }

        .update-editor-cancel,
        .update-editor-submit {
          min-height: 38px;
          padding: 0 15px;
          border-radius: 9px;
          font: inherit;
          font-size: 12px;
          font-weight: 800;
          cursor: pointer;
        }

        .update-editor-cancel {
          border: 1px solid #383838;
          background: #202020;
          color: #bbb;
        }

        .update-editor-submit {
          border: 1px solid #7b202d;
          background: #7b202d;
          color: #fff;
        }

        .update-editor-submit:disabled {
          opacity: .55;
          cursor: default;
        }

        .update-list {
          display: grid;
          gap: 10px;
        }

        .update-card {
          padding: 17px 18px;
          border: 1px solid #303030;
          border-radius: 14px;
          background: #171717;
          box-shadow: 0 5px 18px rgba(0,0,0,.12);
        }

        .update-card-meta {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
          margin-bottom: 8px;
        }

        .update-important-badge {
          padding: 4px 8px;
          border-radius: 999px;
          background: #7b202d;
          color: #fff;
          font-size: 10px;
          font-weight: 800;
        }

        .update-card-date {
          color: #777;
          font-size: 11px;
        }

        .update-card-title {
          margin: 0 0 8px;
          color: #fff;
          font-size: 16px;
          line-height: 1.45;
        }

        .update-card-content {
          margin: 0;
          color: #aaa;
          font-size: 13px;
          line-height: 1.65;
          white-space: pre-line;
        }

        .update-card-actions {
          display: flex;
          gap: 7px;
          margin-top: 13px;
        }

        .update-card-actions button {
          padding: 6px 10px;
          border: 1px solid #383838;
          border-radius: 8px;
          background: #202020;
          color: #aaa;
          font: inherit;
          font-size: 11px;
          cursor: pointer;
        }

        .update-card-actions .update-delete-button {
          border-color: #54252b;
          color: #d99098;
        }

        @media (max-width: 640px) {
          .update-editor-overlay {
            align-items: flex-end;
            padding: 0;
          }

          .update-editor {
            width: 100%;
            max-height: 88dvh;
            padding: 18px 16px 20px;
            border-radius: 18px 18px 0 0;
            border-bottom: 0;
          }

          .update-editor-header {
            margin-bottom: 14px;
          }

          .update-editor-form textarea {
            min-height: 150px;
          }

          .update-editor-actions > button {
            flex: 1 1 0;
          }

          .update-card {
            padding: 15px;
          }
        }

        .calendar-header { position: relative; z-index: 95; }
        .add-schedule-menu { position: relative; flex: 0 0 auto; z-index: 120; }
        .add-schedule-chevron { display: inline-block; margin-left: 4px; opacity: .75; }
        .add-schedule-menu-panel { position: absolute; top: calc(100% + 6px); right: 0; left: auto; z-index: 130; min-width: 170px; max-width: calc(100vw - 24px); padding: 5px; border: 1px solid #383838; border-radius: 10px; background: #1b1b1b; box-shadow: 0 10px 24px rgba(0,0,0,.45); box-sizing: border-box; }
        .add-schedule-menu-panel button { display: block; width: 100%; padding: 9px 10px; border: 0; border-radius: 7px; background: transparent; color: #eee; text-align: left; font: inherit; font-size: 12px; cursor: pointer; }
        .add-schedule-menu-panel button:hover { background: #2a2a2a; }

        .auto-import-button {
          border: 1px solid #5b4650;
          border-radius: 10px;
          background: #241d20;
          color: #f0dce2;
          padding: 10px 13px;
          font: inherit;
          font-size: 12px;
          font-weight: 800;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease;
        }

        .auto-import-button:hover {
          background: #302327;
          border-color: #775865;
        }

        .auto-import-sheet {
          max-width: 900px;
        }

        .auto-import-intro {
          margin: 0 0 14px;
          color: #8f8f8f;
          font-size: 12px;
          line-height: 1.55;
        }

        .auto-import-source-tabs {
          display: flex;
          gap: 7px;
          margin-bottom: 12px;
        }

        .auto-import-source-tab {
          border: 1px solid #353535;
          border-radius: 9px;
          background: #1b1b1b;
          color: #999;
          padding: 8px 11px;
          font: inherit;
          font-size: 11px;
          font-weight: 800;
          cursor: pointer;
        }

        .auto-import-source-tab.active {
          border-color: #7b202d;
          background: #2a1b20;
          color: #f4e6ea;
        }

        .auto-import-context {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 9px;
          margin-bottom: 12px;
        }

        .auto-import-context label {
          display: grid;
          gap: 5px;
          color: #aaa;
          font-size: 11px;
          font-weight: 700;
        }

        .auto-import-context input,
        .auto-import-context select,
        .auto-import-textarea {
          width: 100%;
          box-sizing: border-box;
          border: 1px solid #363636;
          border-radius: 9px;
          background: #181818;
          color: #f4f4f4;
          padding: 10px 11px;
          font: inherit;
        }

        .auto-import-textarea {
          min-height: 180px;
          resize: vertical;
          line-height: 1.55;
        }

        .auto-import-image-picker {
          display: grid;
          gap: 9px;
          padding: 16px;
          border: 1px dashed #464646;
          border-radius: 12px;
          background: #191919;
        }

        .auto-import-image-name {
          color: #999;
          font-size: 11px;
          word-break: break-all;
        }

        .auto-import-review-toolbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          margin-bottom: 10px;
          color: #999;
          font-size: 11px;
        }

        .auto-import-candidate-list {
          display: grid;
          gap: 9px;
          max-height: 52vh;
          overflow-y: auto;
          padding-right: 2px;
        }

        .auto-import-candidate {
          border: 1px solid #343434;
          border-radius: 12px;
          background: #1d1d1d;
          padding: 11px;
        }

        .auto-import-candidate.duplicate {
          border-color: #51464a;
          opacity: 0.7;
        }

        .auto-import-candidate-head {
          display: grid;
          grid-template-columns: auto minmax(0, 1fr) auto;
          align-items: center;
          gap: 9px;
          margin-bottom: 9px;
        }

        .auto-import-candidate-head input[type='checkbox'] {
          width: 16px;
          height: 16px;
          accent-color: #7b202d;
        }

        .auto-import-candidate-number {
          color: #777;
          font-size: 10px;
          font-weight: 800;
        }

        .auto-import-duplicate-label {
          color: #d1a6b0;
          font-size: 10px;
          font-weight: 800;
        }

        .auto-import-fields {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 7px;
        }

        .auto-import-field {
          display: grid;
          gap: 4px;
        }

        .auto-import-field.full {
          grid-column: 1 / -1;
        }

        .auto-import-field span {
          color: #777;
          font-size: 9px;
          font-weight: 700;
        }

        .auto-import-field input,
        .auto-import-field select,
        .auto-import-field textarea {
          width: 100%;
          box-sizing: border-box;
          border: 1px solid #333;
          border-radius: 7px;
          background: #151515;
          color: #f3f3f3;
          padding: 8px 9px;
          font: inherit;
          font-size: 11px;
        }

        .auto-import-field textarea {
          min-height: 52px;
          resize: vertical;
        }

        .auto-import-warning {
          margin: 8px 0 0;
          padding: 7px 9px;
          border-radius: 7px;
          background: #29221d;
          color: #d0ad8f;
          font-size: 10px;
          line-height: 1.45;
        }

        .auto-import-confidence {
          color: #777;
          font-size: 9px;
        }

        .auto-import-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          margin-top: 12px;
        }

        .auto-import-footer-actions {
          display: flex;
          gap: 7px;
        }

        .auto-import-secondary-button {
          border: 1px solid #373737;
          border-radius: 9px;
          background: #1b1b1b;
          color: #aaa;
          padding: 10px 13px;
          font: inherit;
          font-size: 11px;
          font-weight: 800;
          cursor: pointer;
        }

        .auto-import-primary-button {
          border: 1px solid #7b202d;
          border-radius: 9px;
          background: #7b202d;
          color: #fff;
          padding: 10px 13px;
          font: inherit;
          font-size: 11px;
          font-weight: 800;
          cursor: pointer;
        }

        .auto-import-primary-button:disabled,
        .auto-import-secondary-button:disabled,
        .auto-import-button:disabled {
          opacity: 0.5;
          cursor: default;
        }

        @media (max-width: 640px) {
          .logo-title {
            display: inline;
            font-size: 11px;
            white-space: nowrap;
            letter-spacing: -0.6px;
          }

          .yb-logo-mark {
            width: 38px;
            height: 38px;
            flex-basis: 38px;
            border-radius: 0;
          }

          .yb-logo-image {
            width: 38px;
            height: 38px;
          }

          .timetable-anniversary-badge {
            top: 2px !important;
            font-size: 7px !important;
          }

          .admin-list-actions {
            width: 100%;
            justify-content: stretch;
          }

          .admin-list-actions > button {
            flex: 1 1 0;
          }

          .admin-list-actions .add-schedule-menu { flex: 1 1 0; }
          .admin-list-actions .add-schedule-menu > .add-schedule-button { width: 100%; }
          .add-schedule-menu-panel { left: auto !important; right: 0 !important; z-index: 130 !important; }

          .auto-import-context {
            grid-template-columns: 1fr 1fr;
          }

          .auto-import-fields {
            grid-template-columns: 1fr;
          }

          .auto-import-field.full {
            grid-column: auto;
          }

          .auto-import-footer {
            align-items: stretch;
            flex-direction: column;
          }

          .auto-import-footer-actions {
            width: 100%;
          }

          .auto-import-footer-actions > button {
            flex: 1 1 0;
          }

          .list-item-date {
            flex-basis: 82px;
          }

          .list-item-date-desktop {
            display: none;
          }

          .list-item-date-mobile {
            display: block;
            font-size: 12px;
          }

          .list-item-time-text {
            font-size: 10px;
          }

          .timetable-scroll {
            overflow-x: auto !important;
            overflow-y: auto !important;
            -webkit-overflow-scrolling: touch;
          }

          .timetable,
          .timetable-body {
            min-width: 636px !important;
            width: 636px !important;
            max-width: none !important;
          }

          .timetable-header,
          .timetable-row {
            grid-template-columns: 48px repeat(7, minmax(84px, 1fr)) !important;
            min-width: 636px !important;
            width: 636px !important;
          }

          .timetable-events-layer {
            left: 0 !important;
            right: auto !important;
            width: 636px !important;
            min-width: 636px !important;
            grid-template-columns: 48px repeat(7, minmax(84px, 1fr)) !important;
          }

          .timetable-row {
            height: 68px !important;
            min-height: 68px !important;
          }

          .timetable-event {
            left: 2px !important;
            right: 2px !important;
            padding: 4px 5px 4px 7px !important;
            border-left-width: 3px !important;
            border-radius: 6px !important;
          }

          .timetable-event-time {
            font-size: 9.5px !important;
          }

          .timetable-event-title {
            font-size: 11px !important;
            line-height: 1.25 !important;
            white-space: normal !important;
            word-break: keep-all !important;
            overflow-wrap: anywhere !important;
          }

        }

        /* =========================================================
           관리자 모바일 UI 최종 보정
           ========================================================= */
        @media (max-width: 700px) {
          .calendar-header {
            min-width: 0 !important;
            align-items: flex-start !important;
            gap: 8px !important;
          }

          .calendar-header > .calendar-title-row {
            min-width: 0 !important;
            flex: 1 1 auto !important;
          }

          .calendar-header > .admin-list-actions {
            width: auto !important;
            min-width: 0 !important;
            flex: 0 0 auto !important;
            justify-content: flex-end !important;
          }

          .calendar-header > .admin-list-actions .add-schedule-menu {
            width: auto !important;
            min-width: 0 !important;
            flex: 0 0 auto !important;
          }

          .calendar-header > .admin-list-actions .add-schedule-button {
            width: auto !important;
            max-width: 100% !important;
            min-width: 0 !important;
            padding: 8px 10px !important;
            white-space: nowrap !important;
            box-sizing: border-box !important;
          }

          .schedule-form-sheet {
            overflow-x: hidden !important;
          }

          .schedule-form label {
            min-width: 0 !important;
          }

          .schedule-form input,
          .schedule-form select,
          .schedule-form textarea {
            max-width: 100% !important;
            min-width: 0 !important;
            box-sizing: border-box !important;
          }

          .schedule-view-sheet {
            align-self: center !important;
            width: calc(100% - 20px) !important;
            max-width: 620px !important;
            height: auto !important;
            min-height: 0 !important;
            max-height: calc(100dvh - 24px) !important;
            margin: auto !important;
            padding: 10px 15px 20px !important;
            border-radius: 18px !important;
            box-sizing: border-box !important;
            overflow-x: hidden !important;
            overflow-y: visible !important;
          }

          /* 모바일: 날짜 일정 목록은 내용만큼만 높이고 최대 약 1/3까지 */
          .schedule-view-sheet.schedule-selection-sheet {
            max-height: 33dvh !important;
            overflow-y: auto !important;
          }

          /* 모바일 상세는 내용이 잘리지 않게 자동 높이. 화면을 넘을 때만 스크롤 */
          .schedule-view-sheet.schedule-detail-sheet {
            max-height: calc(100dvh - 24px) !important;
            overflow-y: auto !important;
          }

          .schedule-view-sheet .schedule-detail,
          .schedule-view-sheet .schedule-selection-list,
          .schedule-view-sheet .schedule-item {
            width: 100% !important;
            max-width: 100% !important;
            min-width: 0 !important;
            box-sizing: border-box !important;
          }

          .schedule-view-sheet .schedule-item {
            padding: 14px !important;
            overflow: hidden !important;
          }

          .schedule-view-sheet .schedule-item h3 {
            max-width: 100% !important;
            overflow-wrap: anywhere !important;
            word-break: break-word !important;
          }

          .schedule-view-sheet .detail-row {
            min-width: 0 !important;
            align-items: flex-start !important;
          }

          .schedule-view-sheet .detail-row strong {
            flex: 0 0 46px !important;
          }

          .schedule-view-sheet .detail-row > span,
          .schedule-view-sheet .detail-row > a {
            min-width: 0 !important;
            max-width: 100% !important;
            overflow-wrap: anywhere !important;
            word-break: break-word !important;
          }

          .schedule-view-sheet .address-link,
          .schedule-view-sheet .place-link,
          .schedule-view-sheet .reference-link {
            overflow-wrap: anywhere !important;
            word-break: break-word !important;
          }

          .schedule-view-sheet .memo-section,
          .schedule-view-sheet .memo-editor {
            min-width: 0 !important;
            max-width: 100% !important;
          }

          /* 모바일 모달 하단의 불필요한 빈 공간 제거 */
          .schedule-form-sheet {
            overflow-x: hidden !important;
          }

          .schedule-form label {
            min-width: 0 !important;
          }

          .schedule-form input,
          .schedule-form select,
          .schedule-form textarea {
            max-width: 100% !important;
            min-width: 0 !important;
            box-sizing: border-box !important;
          }

          .schedule-view-sheet {
            padding-bottom: 4px !important;
          }

          .schedule-view-sheet .schedule-detail {
            padding-bottom: 0 !important;
            margin-bottom: 0 !important;
          }

          .schedule-view-sheet .schedule-item {
            margin-bottom: 0 !important;
          }

          .schedule-view-sheet .schedule-selection-list {
            margin-bottom: 0 !important;
          }

          /* 모바일 날짜/상세 모달은 화면 아래에 붙이고, 모달 아래 빈 공간을 만들지 않음 */
          .overlay:has(.schedule-view-sheet) {
            align-items: flex-end !important;
            justify-content: center !important;
            padding: 0 !important;
          }

          .overlay:has(.schedule-view-sheet) .schedule-view-sheet {
            align-self: flex-end !important;
            margin: 0 auto 20px !important;
            width: calc(100% - 20px) !important;
          }

          .overlay:has(.schedule-view-sheet) .schedule-view-sheet.schedule-selection-sheet {
            height: auto !important;
            max-height: 33dvh !important;
          }

          .overlay:has(.schedule-view-sheet) .schedule-view-sheet.schedule-detail-sheet {
            height: auto !important;
            min-height: 50dvh !important;
            max-height: calc(100dvh - 24px) !important;
          }
        }

        /* =========================================================
           일정 상세 모달 탭 & 안내 카드 (YB Black / White / Burgundy)
           ========================================================= */
        .schedule-detail-sheet .schedule-item {
          min-width: 0;
          max-width: 100%;
          box-sizing: border-box;
        }

        .schedule-detail-sheet .schedule-item h3,
        .schedule-detail-sheet .detail-section p {
          overflow-wrap: anywhere;
          word-break: break-word;
        }

        .schedule-detail-sheet .sheet-header-title-wrap {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
          flex: 1 1 auto;
        }

        .schedule-detail-sheet .sheet-header h2 {
          min-width: 0;
          overflow-wrap: anywhere;
          word-break: break-word;
        }

        .detail-tabs {
          display: flex;
          align-items: center;
          gap: 6px;
          width: 100%;
          max-width: 100%;
          min-width: 0;
          margin: 14px 0 16px;
          padding: 0 0 12px;
          border-bottom: 1px solid #292929;
          overflow-x: auto;
          overflow-y: hidden;
          -webkit-overflow-scrolling: touch;
          scrollbar-width: none;
          box-sizing: border-box;
        }

        .detail-tabs::-webkit-scrollbar {
          display: none;
        }

        .detail-tab {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          flex: 0 0 auto;
          padding: 7px 12px;
          border: 1px solid #2e2e2e;
          border-radius: 999px;
          background: #1a1a1a;
          color: #b5b5b5;
          font-family: inherit;
          font-size: 12px;
          font-weight: 700;
          line-height: 1.2;
          white-space: nowrap;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
        }

        .detail-tab:hover {
          background: #232323;
          border-color: #444;
          color: #fff;
        }

        .detail-tab.active {
          border-color: #7b202d;
          background: #7b202d;
          color: #fff;
        }

        .detail-tab-count {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 18px;
          height: 18px;
          padding: 0 5px;
          border-radius: 999px;
          background: #262626;
          color: #9e9e9e;
          font-size: 10px;
          font-weight: 800;
          box-sizing: border-box;
        }

        .detail-tab.active .detail-tab-count {
          background: rgba(9, 9, 9, 0.35);
          color: #fff;
        }

        .detail-tab-panel {
          min-width: 0;
          max-width: 100%;
        }

        .event-info-tab-hint {
          margin: 0;
          font-size: 12px;
          line-height: 1.45;
          color: #9a9a9a;
        }

        .detail-quick-guide {
          margin-top: 16px;
          padding: 11px 12px;
          border: 1px solid #2b2b2b;
          border-radius: 10px;
          background: #101010;
        }

        .detail-quick-guide-title {
          display: block;
          margin-bottom: 8px;
          font-size: 12px;
          font-weight: 700;
          color: #ddd;
        }

        .detail-quick-guide-links {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }

        .detail-quick-guide-chip {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 6px 10px;
          border: 1px solid #353535;
          border-radius: 999px;
          background: #181818;
          color: #e4e4e4;
          font-family: inherit;
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
          transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
        }

        .detail-quick-guide-chip:hover {
          border-color: #7b202d;
          background: #24171a;
          color: #fff;
        }

        .detail-quick-guide-chip span {
          color: #9f9f9f;
          font-size: 11px;
        }

        .event-info-loading {
          margin: 16px 0 0;
          padding-top: 14px;
          border-top: 1px solid #292929;
          font-size: 12px;
          color: #929292;
        }

        .event-info-section {
          display: flex;
          flex-direction: column;
          gap: 10px;
          min-width: 0;
          max-width: 100%;
        }

        .detail-tab-panel-basic .event-info-section {
          margin-top: 18px;
          padding-top: 14px;
          border-top: 1px solid #292929;
        }

        .event-info-section-head {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 8px;
        }

        .event-info-section-head strong {
          font-size: 14px;
          color: #fff;
        }

        .event-info-section-head span {
          font-size: 11px;
          color: #929292;
        }

        .event-info-filter-box {
          display: flex;
          flex-direction: column;
          gap: 8px;
          min-width: 0;
        }

        .event-info-search-wrap {
          position: relative;
          display: flex;
          align-items: center;
          width: 100%;
          min-width: 0;
        }

        .event-info-search-input {
          width: 100%;
          min-width: 0;
          height: 38px;
          padding: 0 34px 0 12px;
          border: 1px solid #303030;
          border-radius: 9px;
          background: #090909;
          color: #fff;
          font-family: inherit;
          font-size: 13px;
          outline: none;
          box-sizing: border-box;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }

        .event-info-search-input::placeholder {
          color: #777;
        }

        .event-info-search-input:focus {
          border-color: #7b202d;
          box-shadow: 0 0 0 2px rgba(123, 32, 45, 0.22);
        }

        .event-info-search-clear {
          position: absolute;
          right: 8px;
          width: 22px;
          height: 22px;
          border: 0;
          border-radius: 50%;
          background: #222;
          color: #bbb;
          font-size: 14px;
          line-height: 1;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }

        .event-info-search-clear:hover {
          background: #333;
          color: #fff;
        }

        .event-info-category-chips {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }

        .event-info-chip {
          padding: 5px 10px;
          border: 1px solid #2f2f2f;
          border-radius: 999px;
          background: #101010;
          color: #aaa;
          font-family: inherit;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
        }

        .event-info-chip:hover {
          border-color: #4a4a4a;
          color: #fff;
        }

        .event-info-chip.active {
          border-color: #7b202d;
          background: #2a1b20;
          color: #fff;
        }

        .event-info-toolbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
        }

        .event-info-count {
          font-size: 12px;
          color: #999;
        }

        .event-info-toggle-all {
          padding: 5px 10px;
          border: 1px solid #363636;
          border-radius: 8px;
          background: #1b1b1b;
          color: #ddd;
          font-family: inherit;
          font-size: 11px;
          font-weight: 700;
          cursor: pointer;
          transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
        }

        .event-info-toggle-all:hover:not(:disabled) {
          border-color: #7b202d;
          background: #24171a;
          color: #fff;
        }

        .event-info-toggle-all:disabled {
          opacity: 0.45;
          cursor: default;
        }

        .event-info-empty-filter {
          padding: 18px 14px;
          border: 1px dashed #2e2e2e;
          border-radius: 10px;
          background: #101010;
          text-align: center;
        }

        .event-info-empty-filter p {
          margin: 0 0 10px;
          font-size: 12px;
          color: #999;
        }

        .event-info-reset-filter {
          padding: 6px 12px;
          border: 1px solid #7b202d;
          border-radius: 8px;
          background: #24171a;
          color: #fff;
          font-family: inherit;
          font-size: 11px;
          font-weight: 700;
          cursor: pointer;
        }

        .event-info-card-list {
          display: flex;
          flex-direction: column;
          gap: 8px;
          min-width: 0;
        }

        .event-info-card {
          min-width: 0;
          max-width: 100%;
          border: 1px solid #2b2b2b;
          border-radius: 11px;
          background: #101010;
          overflow: hidden;
          transition: border-color 0.15s ease;
        }

        .event-info-card.is-expanded {
          border-color: #3a3a3a;
        }

        .event-info-card-header {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 10px;
          width: 100%;
          min-width: 0;
          padding: 11px 12px;
          border: 0;
          background: transparent;
          color: #fff;
          font-family: inherit;
          text-align: left;
          cursor: pointer;
          box-sizing: border-box;
        }

        .event-info-card-header:hover {
          background: rgba(255, 255, 255, 0.02);
        }

        .event-info-card-heading {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          gap: 5px;
          min-width: 0;
          flex: 1 1 auto;
        }

        .event-info-category-badge {
          display: inline-flex;
          align-items: center;
          padding: 2px 7px;
          border: 1px solid #59222b;
          border-radius: 5px;
          background: #241619;
          color: #eab0b8;
          font-size: 10px;
          font-weight: 700;
          line-height: 1.3;
        }

        .event-info-card-title {
          display: block;
          width: 100%;
          font-size: 13px;
          font-weight: 700;
          line-height: 1.45;
          color: #f4f4f4;
          overflow-wrap: anywhere;
          word-break: break-word;
        }

        .event-info-card-chevron {
          flex: 0 0 auto;
          padding-top: 2px;
          font-size: 12px;
          color: #888;
        }

        .event-info-card-body {
          padding: 11px 12px 12px;
          border-top: 1px solid #222;
          min-width: 0;
        }

        .event-info-block-list {
          display: flex;
          flex-direction: column;
          gap: 8px;
          min-width: 0;
        }

        .event-info-block-item {
          display: flex;
          align-items: flex-start;
          gap: 7px;
          min-width: 0;
        }

        .event-info-block-item.has-bullet {
          padding-top: 6px;
          border-top: 1px solid #1b1b1b;
        }

        .event-info-block-item.has-bullet:first-child {
          padding-top: 0;
          border-top: 0;
        }

        .event-info-block-item.is-subitem {
          padding-left: 16px;
          margin-top: -2px;
        }

        .event-info-sub-dash {
          flex: 0 0 auto;
          color: #777;
          font-size: 12px;
          line-height: 1.65;
        }

        .event-info-block-dot {
          flex: 0 0 auto;
          color: #a9515e;
          font-size: 13px;
          line-height: 1.65;
        }

        .event-info-block-text {
          min-width: 0;
          flex: 1 1 auto;
          font-size: 13px;
          line-height: 1.68;
          color: #dedede;
          overflow-wrap: anywhere;
          word-break: break-word;
        }

        .event-info-line-label {
          display: inline-block;
          margin-right: 6px;
          color: #fff;
          font-weight: 700;
        }

        .event-info-time-strong {
          color: #fff;
          font-weight: 800;
          font-variant-numeric: tabular-nums;
        }

        .event-info-card-content {
          margin: 0;
          font-size: 13px;
          line-height: 1.65;
          color: #ddd;
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          word-break: break-word;
        }

        .event-info-card-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
          margin-top: 8px;
        }

        .event-info-source-link {
          display: inline-block;
          margin-top: 0;
          font-size: 12px;
          overflow-wrap: anywhere;
          word-break: break-word;
        }

        .event-info-hide-button {
          padding: 3px 8px;
          border: 1px solid #353535;
          border-radius: 6px;
          background: transparent;
          color: #999;
          font-family: inherit;
          font-size: 11px;
          cursor: pointer;
        }

        .event-info-hide-button:hover {
          border-color: #7b202d;
          color: #f3b3bc;
        }

        .detail-admin-actions {
          flex-wrap: wrap;
        }

        .detail-admin-actions .review-open-button {
          margin-left: auto;
          border-color: #4b232a !important;
          color: #e8b4bc !important;
        }

        .detail-admin-actions .review-open-button:hover {
          border-color: #7b202d !important;
          background: #2a1b20 !important;
          color: #fff !important;
        }

        @media (max-width: 430px) {
          .detail-tabs {
            gap: 5px;
            margin: 12px 0 14px;
            padding-bottom: 10px;
          }

          .detail-tab {
            padding: 6px 10px;
            font-size: 11.5px;
          }

          .event-info-card-header {
            padding: 10px 11px;
          }

          .event-info-card-body {
            padding: 9px 11px 11px;
          }

          .detail-admin-actions .review-open-button {
            margin-left: 0;
          }
        }

.info-back-button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  padding: 0;
  margin: 0 0 18px;
  color: #aaa;
  font-size: 13px;
  cursor: pointer;
}

.info-back-button:hover {
  color: #fff;
}

.page-back-button {
  margin-bottom: 14px;
}

        .important-notice-overlay {
          position: fixed;
          inset: 0;
          z-index: 9999;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 20px;
          background: rgba(0, 0, 0, 0.58);
        }

        .important-notice-modal {
          width: min(520px, 100%);
          max-height: min(86dvh, 720px);
          max-height: min(86vh, 720px);
          box-sizing: border-box;
          display: flex;
          flex-direction: column;
          padding: 22px 24px 20px;
          border: 1px solid rgba(255, 255, 255, 0.12);
          border-radius: 14px;
          background: #202020;
          color: #fff;
          box-shadow: 0 18px 50px rgba(0, 0, 0, 0.45);
          overflow: hidden;
        }

        .important-notice-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-bottom: 10px;
          flex-shrink: 0;
        }

        .important-notice-label {
          color: #e77fb5;
          font-size: 12px;
          font-weight: 700;
        }

        .important-notice-close {
          width: 30px;
          height: 30px;
          border: 1px solid rgba(255, 255, 255, 0.14);
          border-radius: 8px;
          background: #2a2a2a;
          color: #ddd;
          font-size: 16px;
          line-height: 1;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }

        .important-notice-close:hover {
          background: #383838;
          color: #fff;
        }

        .important-notice-body {
          flex: 1 1 auto;
          min-height: 0;
          overflow-y: auto;
          padding-right: 6px;
          -webkit-overflow-scrolling: touch;
        }

        .important-notice-modal h2 {
          margin: 0 0 14px;
          font-size: 20px;
          line-height: 1.35;
        }

        .important-notice-modal p {
          margin: 0;
          white-space: pre-line;
          color: #ddd;
          font-size: 14px;
          line-height: 1.68;
          word-break: keep-all;
          overflow-wrap: anywhere;
        }

        .important-notice-actions {
          display: flex;
          gap: 8px;
          flex-shrink: 0;
          margin-top: 16px;
        }

        .important-notice-confirm {
          display: block;
          flex: 1 1 0;
          width: 100%;
          margin-top: 0;
          padding: 11px 14px;
          border: 0;
          border-radius: 8px;
          background: #7b202d;
          color: #fff;
          font-size: 14px;
          font-weight: 700;
          cursor: pointer;
        }

        .important-notice-confirm:hover {
          background: #922837;
        }

        .important-notice-confirm.secondary {
          background: #2f2f2f;
          color: #ddd;
        }

        .important-notice-confirm.secondary:hover {
          background: #3d3d3d;
          color: #fff;
        }

        /* =========================================================
           YB 무대·멤버 / 셋리스트 링크 / 아카이브·리캡
           ========================================================= */
        .yb-stage-highlight {
          display: inline-flex;
          align-items: center;
          padding: 2px 9px;
          border: 1px solid #6b2430;
          border-radius: 6px;
          background: rgba(123, 32, 45, 0.25);
          color: #ffd7dd;
          font-size: 12.5px;
          font-weight: 750;
        }

        .detail-meta-card {
          border: 1px solid #262626;
          border-radius: 12px;
          background: #101010;
          padding: 11px 13px;
          display: flex;
          flex-direction: column;
        }

        .detail-meta-row {
          display: grid;
          grid-template-columns: 64px minmax(0, 1fr);
          gap: 10px;
          align-items: baseline;
          padding: 7px 0;
          border-bottom: 1px solid #1d1d1d;
          font-size: 13px;
          line-height: 1.5;
        }

        .detail-meta-row:first-child {
          padding-top: 0;
        }

        .detail-meta-row:last-child {
          padding-bottom: 0;
          border-bottom: 0;
        }

        .detail-meta-label {
          color: #8b8b8b;
          font-size: 12px;
          font-weight: 700;
          white-space: nowrap;
        }

        .detail-meta-value {
          min-width: 0;
          color: #eee;
          overflow-wrap: anywhere;
          word-break: break-word;
        }

        .detail-meta-value p {
          margin: 0;
          color: #dcdcdc;
          font-size: 13px;
          line-height: 1.55;
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          word-break: break-word;
        }

        @media (max-width: 430px) {
          .detail-meta-card {
            padding: 10px 11px;
          }

          .detail-meta-row {
            grid-template-columns: 56px minmax(0, 1fr);
            gap: 8px;
            font-size: 12.5px;
          }
        }

        .yb-member-pills {
          display: flex;
          flex-wrap: wrap;
          gap: 5px;
        }

        .yb-member-pill {
          display: inline-flex;
          align-items: center;
          padding: 3px 9px;
          border: 1px solid #493236;
          border-radius: 999px;
          background: #1b1214;
          color: #f5d8dc;
          font-size: 11px;
          font-weight: 700;
        }

        .setlist-jump-card {
          margin-top: 14px;
          width: 100%;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 11px 13px;
          border: 1px solid #303030;
          border-radius: 10px;
          background: #121212;
          color: #eee;
          font-family: inherit;
          text-align: left;
          cursor: pointer;
          transition: border-color 0.15s ease, background 0.15s ease;
        }

        .setlist-jump-card:hover {
          border-color: #7b202d;
          background: #1d1416;
        }

        .setlist-jump-card strong {
          display: block;
          font-size: 13px;
          color: #fff;
          margin-bottom: 2px;
        }

        .setlist-jump-card span {
          font-size: 11px;
          color: #9e9e9e;
        }

        .setlist-jump-arrow {
          color: #e6a8b2 !important;
          font-size: 12px !important;
          font-weight: 700;
          white-space: nowrap;
        }

        .form-member-field {
          grid-column: 1 / -1;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .form-member-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }

        .form-member-head span {
          color: #777;
          font-size: 11px;
          font-weight: 650;
        }

        .form-member-all-btn {
          border: 1px solid #3a3a3a;
          border-radius: 7px;
          background: #1b1b1b;
          color: #ddd;
          padding: 4px 9px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
        }

        .form-member-all-btn:hover {
          border-color: #7b202d;
          color: #fff;
        }

        .form-member-chips {
          display: flex;
          flex-wrap: wrap;
          gap: 7px;
        }

        .form-member-chip {
          padding: 7px 12px;
          border: 1px solid #353535;
          border-radius: 999px;
          background: #161616;
          color: #bbb;
          font-family: inherit;
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
          transition: all 0.15s ease;
        }

        .form-member-chip.active {
          border-color: #7b202d;
          background: #7b202d;
          color: #fff;
        }

        .form-setlist-label,
        .schedule-form-sheet .schedule-form .form-full-row {
          grid-column: 1 / -1 !important;
        }

        .schedule-form-sheet .schedule-form label:nth-child(5),
        .schedule-form-sheet .schedule-form label:nth-child(6),
        .schedule-form-sheet .schedule-form label:nth-child(7),
        .schedule-form-sheet .schedule-form label:nth-child(8) {
          grid-column: auto;
        }

        .archive-page {
          display: flex;
          flex-direction: column;
          gap: 18px;
        }

        .archive-tabs {
          display: flex;
          gap: 8px;
          flex-wrap: wrap;
        }

        .archive-tab {
          padding: 9px 15px;
          border: 1px solid #2e2e2e;
          border-radius: 999px;
          background: #141414;
          color: #aaa;
          font-family: inherit;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
        }

        .archive-tab.active {
          border-color: #7b202d;
          background: #7b202d;
          color: #fff;
        }

        .archive-filter-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }

        .archive-year-chips {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
        }

        .archive-year-chip {
          padding: 5px 11px;
          border: 1px solid #2f2f2f;
          border-radius: 999px;
          background: #111;
          color: #aaa;
          font-family: inherit;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
        }

        .archive-year-chip.active {
          border-color: #7b202d;
          background: #2a1b20;
          color: #fff;
        }

        .recap-stats-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 12px;
        }

        .recap-stat-card {
          padding: 16px;
          border: 1px solid #2b2b2b;
          border-radius: 14px;
          background: #121212;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }

        .recap-stat-label {
          font-size: 12px;
          color: #969696;
          font-weight: 600;
        }

        .recap-stat-value {
          font-size: 24px;
          font-weight: 800;
          color: #fff;
          letter-spacing: -0.5px;
        }

        .recap-stat-sub {
          font-size: 11.5px;
          color: #888;
        }

        .recap-songs-list {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }

        .recap-song-row {
          display: grid;
          grid-template-columns: 28px minmax(0, 1fr) auto;
          align-items: center;
          gap: 10px;
          padding: 9px 11px;
          border: 1px solid #242424;
          border-radius: 10px;
          background: #0d0d0d;
        }

        .recap-song-rank {
          width: 24px;
          height: 24px;
          border-radius: 7px;
          background: #1d1d1d;
          color: #9e9e9e;
          font-size: 11px;
          font-weight: 800;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-variant-numeric: tabular-nums;
        }

        .recap-song-rank.is-top {
          background: #7b202d;
          color: #fff;
        }

        .recap-song-main {
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 5px;
        }

        .recap-song-title {
          font-size: 13px;
          font-weight: 700;
          color: #f3f3f3;
          overflow-wrap: anywhere;
          word-break: break-word;
        }

        .recap-song-bar {
          height: 4px;
          border-radius: 999px;
          background: #1f1f1f;
          overflow: hidden;
        }

        .recap-song-bar > i {
          display: block;
          height: 100%;
          border-radius: 999px;
          background: #7b202d;
        }

        .recap-song-count {
          font-size: 13px;
          font-weight: 800;
          color: #f0b5be;
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
        }

        .recap-members-card {
          padding: 16px;
          border: 1px solid #2b2b2b;
          border-radius: 14px;
          background: #121212;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }

        .recap-members-head {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
        }

        .recap-members-head strong {
          font-size: 15px;
          color: #fff;
        }

        .recap-members-head span {
          font-size: 11.5px;
          color: #888;
        }

        .recap-member-grid {
          display: grid;
          grid-template-columns: repeat(5, minmax(0, 1fr));
          gap: 10px;
        }

        .recap-member-item.is-full-band {
          border-color: #5c202a;
          background: linear-gradient(180deg, rgba(123, 32, 45, 0.16) 0%, #0d0d0d 100%);
        }

        .recap-member-item {
          padding: 12px;
          border: 1px solid #272727;
          border-radius: 11px;
          background: #0d0d0d;
          display: flex;
          flex-direction: column;
          gap: 7px;
        }

        .recap-member-top {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 6px;
        }

        .recap-member-top strong {
          font-size: 13px;
          color: #eee;
        }

        .recap-member-top span {
          font-size: 14px;
          font-weight: 800;
          color: #f0b5be;
        }

        .recap-member-bar {
          height: 5px;
          border-radius: 999px;
          background: #222;
          overflow: hidden;
        }

        .recap-member-bar > i {
          display: block;
          height: 100%;
          border-radius: 999px;
          background: #7b202d;
        }

        .archive-list {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }

        .archive-card {
          padding: 15px 16px;
          border: 1px solid #2b2b2b;
          border-radius: 13px;
          background: #131313;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }

        .archive-card.is-focused {
          border-color: #7b202d;
          box-shadow: 0 0 0 1px rgba(123, 32, 45, 0.35);
        }

        .archive-card-top {
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }

        .archive-card-meta {
          display: flex;
          align-items: center;
          gap: 7px;
          flex-wrap: wrap;
          font-size: 12px;
          color: #999;
        }

        .archive-type-tag {
          padding: 2px 7px;
          border-radius: 5px;
          color: #fff;
          font-size: 10px;
          font-weight: 700;
        }

        .archive-attended-badge {
          padding: 2px 8px;
          border-radius: 999px;
          background: #173023;
          border: 1px solid #276447;
          color: #8ee0b4;
          font-size: 10.5px;
          font-weight: 700;
        }

        .archive-card-title {
          margin: 0;
          font-size: 16px;
          font-weight: 750;
          color: #fff;
          line-height: 1.4;
          overflow-wrap: anywhere;
        }

        .archive-setlist-ol {
          margin: 0;
          padding: 10px 12px;
          list-style: none;
          border-radius: 9px;
          background: #0c0c0c;
          border: 1px solid #232323;
          display: grid;
          gap: 6px;
        }

        .archive-setlist-ol li {
          display: flex;
          align-items: baseline;
          gap: 10px;
          font-size: 13px;
          line-height: 1.45;
          color: #e4e4e4;
        }

        .archive-setlist-num {
          flex: 0 0 22px;
          font-size: 11px;
          font-weight: 700;
          color: #b46d77;
          font-variant-numeric: tabular-nums;
        }

        .archive-card-actions {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }

        .archive-card-btn {
          padding: 6px 11px;
          border: 1px solid #343434;
          border-radius: 8px;
          background: #1b1b1b;
          color: #ddd;
          font-family: inherit;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
        }

        .archive-card-btn:hover {
          border-color: #7b202d;
          color: #fff;
        }

        .archive-admin-add-box {
          padding: 14px;
          border: 1px dashed #343434;
          border-radius: 12px;
          background: #101010;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
        }

        @media (max-width: 700px) {
          .recap-stats-grid {
            grid-template-columns: 1fr;
          }

          .recap-member-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }

          .recap-member-item.is-full-band {
            grid-column: 1 / -1;
          }
        }

        @media (max-width: 430px) {
          .header .logo {
            min-width: 0;
            flex: 0 1 auto;
          }

          .header .logo-title {
            overflow: hidden;
            text-overflow: ellipsis;
          }

          .header .nav-button,
          .header .header-button {
            padding: 5px 6px;
            font-size: 11px;
            white-space: nowrap;
          }
        }

        /* =========================================================
           캘린더 상단 다음 일정 배너 & 유형 범례
           ========================================================= */
        .next-schedule-banner-wrap {
          display: flex;
          align-items: center;
          gap: 8px;
          width: 100%;
          margin-bottom: 10px;
          padding: 7px 10px 7px 12px;
          border: 1px solid #3d1f25;
          border-radius: 10px;
          background: linear-gradient(135deg, rgba(123, 32, 45, 0.16) 0%, #121212 72%);
          box-sizing: border-box;
          transition: border-color 0.15s ease;
        }

        .next-schedule-banner-wrap:hover {
          border-color: #7b202d;
        }

        .next-schedule-banner {
          flex: 1 1 auto;
          min-width: 0;
          padding: 0;
          border: 0;
          background: transparent;
          color: #fff;
          font-family: inherit;
          text-align: left;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          cursor: pointer;
        }

        .next-schedule-main {
          min-width: 0;
          flex: 1 1 auto;
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px 8px;
        }

        .next-schedule-dismiss {
          flex: 0 0 auto;
          width: 24px;
          height: 24px;
          border: 1px solid #2e2e2e;
          border-radius: 7px;
          background: #1a1a1a;
          color: #888;
          font-size: 14px;
          line-height: 1;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }

        .next-schedule-dismiss:hover {
          border-color: #4a4a4a;
          color: #fff;
        }

        .next-schedule-top {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }

        .next-schedule-dday {
          padding: 2px 7px;
          border-radius: 999px;
          background: #7b202d;
          color: #fff;
          font-size: 10.5px;
          font-weight: 800;
          letter-spacing: 0.2px;
        }

        .next-schedule-type {
          padding: 2px 7px;
          border-radius: 5px;
          color: #fff;
          font-size: 10.5px;
          font-weight: 700;
        }

        .next-schedule-title {
          font-size: 14.5px;
          font-weight: 750;
          color: #fff;
          overflow-wrap: anywhere;
        }

        .next-schedule-meta {
          font-size: 12px;
          color: #b4b4b4;
          overflow-wrap: anywhere;
        }

        .next-schedule-arrow {
          flex: 0 0 auto;
          font-size: 16px;
          color: #d99ba4;
        }

        .calendar-type-legend {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
          margin: 0 0 12px;
        }

        .calendar-legend-chip {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 4px 9px;
          border: 1px solid #292929;
          border-radius: 999px;
          background: #121212;
          color: #b8b8b8;
          font-family: inherit;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          transition: border-color 0.15s ease, background 0.15s ease, color 0.15s ease;
        }

        .calendar-legend-chip:hover {
          border-color: #444;
          color: #fff;
        }

        .calendar-legend-chip.active {
          border-color: #7b202d;
          background: #27161a;
          color: #fff;
        }

        .calendar-legend-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          flex-shrink: 0;
        }
      `}</style>
      <header className="header">
        <div
          className="logo"
          onClick={() => {
            setPage('calendar')
            setCalendarView('month')
            setCalendarCursor(new Date())
            setSelectedDate(null)
            setSelectedSchedules([])
            setSelectedSchedule(null)
            setShowMonthPicker(false)
          }}
          style={{
            cursor: 'pointer',
          }}
        >
          <span
            className="logo-mark yb-logo-mark"
            aria-label="YB 공식 로고"
          >
            <img
              className="yb-logo-image"
              src={YB_OFFICIAL_LOGO}
              alt="YB"
            />
          </span>

          <span className="logo-title">
            YB Schedule Calendar
          </span>
        </div>

        <div className="header-right">
          <nav className="admin-nav">
            <button
              type="button"
              className={
                page === 'calendar'
                  ? 'nav-button active'
                  : 'nav-button'
              }
              onClick={() =>
                setPage('calendar')
              }
            >
              달력
            </button>

            <button
              type="button"
              className={
                page === 'archive'
                  ? 'nav-button active'
                  : 'nav-button'
              }
              onClick={() => {
                setFocusedArchiveScheduleId(null)
                setPage('archive')
              }}
            >
              아카이브
            </button>

            <button
              type="button"
              className={
                page === 'info' || page === 'updates' || page === 'requests' || page === 'event-review'
                  ? 'nav-button active'
                  : 'nav-button'
              }
              onClick={() => {
                setPage('info')
                setInfoSection('home')
              }}
            >
              안내·요청{(hasUnreadUpdates || (isAdmin && allRequests.some((r) => r.status !== 'done'))) && (
                <i className="new-update-dot" aria-label="새 알림" style={{ marginLeft: 6 }} />
              )}
            </button>
          </nav>

          {isAdmin && (
            <span className="admin-badge">
              ADMIN
            </span>
          )}

          {session ? (
            <button
              className="header-button"
              onClick={handleLogout}
            >
              로그아웃
            </button>
          ) : (
            <button
              className="header-button"
              type="button"
              onClick={openAuthPrompt}
            >
              로그인
            </button>
          )}
        </div>
      </header>

      <main className="main">

        {page === 'info' ? (
          <section className="schedule-list-page info-page">
            <div className="list-page-header">
              <div>
                <p className="page-eyebrow">INFO</p>
                <h1>안내·요청</h1>
                <p className="page-description">
                  앱 이용에 필요한 안내와 업데이트, 요청사항을 확인할 수 있습니다.
                </p>
              </div>
            </div>

            {infoSection === 'home' ? (
              <div className="info-menu-grid">
                {isAdmin && (
                  <button type="button" className="info-menu-card is-admin-card" onClick={() => { setPage('event-review'); loadEventReviewQueue() }}>
                    <span className="info-menu-icon" aria-hidden="true">⚙️</span>
                    <div className="info-menu-content">
                      <strong>일정 정보 검토</strong>
                      <span className="info-menu-desc">자동 수집된 정보를 확인하고 수정·승인합니다.</span>
                    </div>
                    <span className="info-menu-arrow" aria-hidden="true">›</span>
                  </button>
                )}
                <button type="button" className="info-menu-card" onClick={() => { setInfoSection('updates'); setPage('updates'); loadUpdates().then((rows) => markUpdatesAsSeen(rows)) }}>
                  <span className="info-menu-icon" aria-hidden="true">📢</span>
                  <div className="info-menu-content">
                    <strong>공지 &amp; 업데이트{hasUnreadUpdates && <i className="new-update-dot" aria-label="새 업데이트" />}</strong>
                    <span className="info-menu-desc">중요 공지와 새로 바뀐 기능을 확인합니다.</span>
                  </div>
                  <span className="info-menu-arrow" aria-hidden="true">›</span>
                </button>

                <button type="button" className="info-menu-card" onClick={() => {
                  if (!session) { openAuthPrompt(); return }
                  setInfoSection('requests'); setPage('requests');
                  if (isAdmin) loadAllRequests(); else loadMyRequests()
                }}>
                  <span className="info-menu-icon" aria-hidden="true">✉️</span>
                  <div className="info-menu-content">
                    <strong>
                      일정 제보 · 요청사항
                      {isAdmin && (() => {
                        const pendingCount = allRequests.filter((r) => r.status !== 'done').length
                        return pendingCount > 0 ? (
                          <span
                            style={{
                              padding: '2px 7px',
                              borderRadius: 999,
                              background: '#7b202d',
                              color: '#fff',
                              fontSize: 11,
                              fontWeight: 700,
                            }}
                          >
                            미처리 {pendingCount}
                          </span>
                        ) : null
                      })()}
                    </strong>
                    <span className="info-menu-desc">{session ? '빠진 일정 추가, 시간·장소 수정을 요청합니다.' : '로그인 후 일정 제보·수정 요청을 남길 수 있습니다.'}</span>
                  </div>
                  <span className="info-menu-arrow" aria-hidden="true">›</span>
                </button>

                <button type="button" className="info-menu-card" onClick={() => setInfoSection('guide')}>
                  <span className="info-menu-icon" aria-hidden="true">📖</span>
                  <div className="info-menu-content">
                    <strong>이용 가이드</strong>
                    <span className="info-menu-desc">캘린더·아카이브 사용 방법을 이미지로 봅니다.</span>
                  </div>
                  <span className="info-menu-arrow" aria-hidden="true">›</span>
                </button>

              </div>
            ) : infoSection === 'guide' ? (
              <>
                <button type="button" className="info-back-button page-back-button" onClick={() => setInfoSection('home')}>
                  ← 안내·요청으로 돌아가기
                </button>
                <div className="guide-gallery-card">
                  {isAdmin && (
                    <div className="guide-admin-panel">
                      <strong>가이드 이미지 관리</strong>
                      <p>이미지를 여러 장 선택해 등록하고, 순서를 바꿀 수 있습니다. 한 장당 최대 10MB입니다.</p>
                      <label className="guide-upload-button">
                        {guideUploading ? '등록 중…' : '＋ 이미지 추가'}
                        <input type="file" accept="image/*" multiple disabled={guideUploading} onChange={uploadGuideImages} />
                      </label>
                      {guideMessage && <p className="guide-status-message" role="status">{guideMessage}</p>}
                    </div>
                  )}
                  {guideLoading ? <p>가이드를 불러오는 중…</p> : guideImages.length ? (
                    <div className="guide-image-list">
                      {guideImages.map((image, index) => (
                        <article className="guide-image-item" key={image.id}>
                          <div className="guide-image-link">
                            <img src={image.image_url} alt={image.title || `이용 가이드 ${index + 1}`} loading="lazy" />
                          </div>
                          {isAdmin && (
                            <div className="guide-image-controls">
                              <span>{index + 1}. {image.title || '가이드 이미지'}</span>
                              <div>
                                <button type="button" onClick={() => moveGuideImage(index, -1)} disabled={index === 0}>위로</button>
                                <button type="button" onClick={() => moveGuideImage(index, 1)} disabled={index === guideImages.length - 1}>아래로</button>
                                <button type="button" className="guide-delete-button" onClick={() => deleteGuideImage(image)}>삭제</button>
                              </div>
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  ) : (
                    <div className="guide-empty-state">
                      {isAdmin ? <p>‘이미지 추가’에서 이용 가이드 이미지를 등록해주세요.</p> : <p>등록된 이용 가이드가 없습니다.</p>}
                    </div>
                  )}
                </div>
              </>
            ) : null}
          </section>
        ) : page === 'updates' ? (
          <section className="schedule-list-page update-page">
            <button type="button" className="info-back-button page-back-button" onClick={() => { setPage('info'); setInfoSection('home') }}>
              ← 안내·요청으로 돌아가기
            </button>
            <div className="list-page-header">
              <div>
                <p className="page-eyebrow">UPDATE</p>
                <h1>공지&업데이트</h1>
                <p className="page-description">
                  중요 공지와 변경·추가된 기능을 확인할 수 있습니다.
                </p>
              </div>

              {isAdmin && !editingUpdate && (
                <button
                  className="add-schedule-button"
                  type="button"
                  onClick={openNewUpdateForm}
                >
                  + 업데이트 작성
                </button>
              )}
            </div>

        {lightboxImageUrl && (
          <div
            className="update-image-lightbox"
            role="button"
            tabIndex={0}
            aria-label="이미지 확대 닫기"
            onClick={() => { setLightboxImageUrl(''); setLightboxImageZoomed(false); setLightboxImageScale(1) }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
                setLightboxImageUrl('')
                setLightboxImageZoomed(false)
                setLightboxImageScale(1)
              }
            }}
          >
            <button
              type="button"
              className="update-image-lightbox-close"
              aria-label="이미지 확대 닫기"
              onClick={() => { setLightboxImageUrl(''); setLightboxImageZoomed(false); setLightboxImageScale(1) }}
            >×</button>
            <img
              className={lightboxImageZoomed ? 'is-zoomed' : ''}
              src={lightboxImageUrl}
              alt="확대된 업데이트 이미지. 마우스 휠로 확대·축소할 수 있습니다."
              style={{ '--image-zoom': lightboxImageScale }}
              onWheel={(event) => {
                if (window.matchMedia('(min-width: 701px)').matches) {
                  event.preventDefault()
                  event.stopPropagation()
                  setLightboxImageScale((scale) => Math.max(0.5, Math.min(5, scale + (event.deltaY < 0 ? 0.12 : -0.12))))
                  setLightboxImageZoomed(true)
                }
              }}
              onClick={(event) => event.stopPropagation()}
            />
            <div className="update-image-zoom-controls" onClick={(event) => event.stopPropagation()}>
              <button type="button" aria-label="이미지 확대" onClick={() => { setLightboxImageScale((scale) => Math.min(5, scale + 0.25)); setLightboxImageZoomed(true) }}>＋</button>
              <button type="button" aria-label="이미지 축소" onClick={() => { setLightboxImageScale((scale) => Math.max(0.5, scale - 0.25)); setLightboxImageZoomed(true) }}>−</button>
              <button type="button" aria-label="이미지 크기 초기화" onClick={() => { setLightboxImageScale(1); setLightboxImageZoomed(false) }}>↺</button>
            </div>
          </div>
        )}

            {isAdmin && showUpdateForm && (
              <div
                className="update-editor-overlay"
                onPointerDown={(e) => {
                  if (e.target === e.currentTarget) {
                    cancelUpdateForm()
                  }
                }}
              >
                <div className="update-editor" onClick={(e) => e.stopPropagation()}>
                  <div className="update-editor-header">
                    <h2>{editingUpdate ? '업데이트 수정' : '업데이트 작성'}</h2>
                    <button type="button" className="update-editor-close" onClick={cancelUpdateForm}>×</button>
                  </div>

                  <form className="update-editor-form" onSubmit={handleSaveUpdate}>
                    <input
                      type="text"
                      value={updateForm.title}
                      onChange={(e) => setUpdateForm((prev) => ({ ...prev, title: e.target.value }))}
                      placeholder="업데이트 제목"
                      autoFocus
                    />
                    <textarea
                      value={updateForm.content}
                      onChange={(e) => setUpdateForm((prev) => ({ ...prev, content: e.target.value }))}
                      placeholder="업데이트 내용을 입력해주세요."
                    />

                    <div className="update-image-field">
                      <label className="update-image-label" htmlFor="update-image-input">공지 이미지</label>
                      <input
                        id="update-image-input"
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          const file = e.target.files?.[0] || null
                          setUpdateForm((prev) => ({ ...prev, image_file: file }))
                        }}
                      />
                      {updateForm.image_url && !updateForm.image_file && (
                        <img className="update-image-preview" src={updateForm.image_url} alt="현재 공지 이미지" />
                      )}
                      {updateForm.image_file && (
                        <p className="update-image-name">선택됨: {updateForm.image_file.name}</p>
                      )}
                    </div>

                    <label className="update-important-check">
                      <input
                        type="checkbox"
                        checked={updateForm.is_important}
                        onChange={(e) => setUpdateForm((prev) => ({ ...prev, is_important: e.target.checked }))}
                      />
                      중요 업데이트
                    </label>

                    {updateError && <p className="update-editor-error">{updateError}</p>}

                    <div className="update-editor-actions">
                      <button type="button" className="update-editor-cancel" onClick={cancelUpdateForm}>취소</button>
                      <button type="submit" disabled={updateSaving} className="update-editor-submit">
                        {updateSaving ? '저장 중...' : editingUpdate ? '수정 저장' : '등록'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {updateLoading ? (
              <div className="empty-list">업데이트 현황을 불러오는 중입니다.</div>
            ) : updateError && updates.length === 0 ? (
              <div className="empty-list" style={{ whiteSpace: 'pre-line' }}>{updateError}</div>
            ) : updates.length === 0 ? (
              <div className="empty-list">아직 등록된 업데이트가 없습니다.</div>
            ) : (
              <div className="update-list">
                {[...updates].sort((a, b) => Number(Boolean(b.is_important)) - Number(Boolean(a.is_important)) || new Date(b.created_at || 0) - new Date(a.created_at || 0)).map((update) => {
                  const isExpanded = expandedUpdateId === update.id
                  return (
                    <article key={update.id} className={'update-card update-post-row' + (isExpanded ? ' is-expanded' : '')}>
                      <button type="button" className="update-post-toggle" aria-expanded={isExpanded} onClick={() => setExpandedUpdateId(isExpanded ? null : update.id)}>
                        <span className="update-post-heading">
                          {update.is_important && <span className="update-important-badge">중요 공지</span>}
                          <span className="update-post-title">{update.title}</span>
                        </span>
                        <span className="update-post-trailing">
                          <span className="update-card-date">{formatRequestDate(update.created_at)}</span>
                          <span className="update-post-chevron">{isExpanded ? '⌃' : '›'}</span>
                        </span>
                      </button>
                      {isExpanded && (
                        <div className="update-post-detail">
                          {update.image_url && <img className="update-card-image" src={update.image_url} alt="공지 이미지 (눌러서 확대)" onClick={() => { setLightboxImageZoomed(false); setLightboxImageUrl(update.image_url) }} />}
                          <p className="update-card-content">{update.content}</p>
                          {isAdmin && (
                            <div className="update-card-actions">
                              <button type="button" onClick={() => openEditUpdateForm(update)}>수정</button>
                              <button type="button" className="update-delete-button" onClick={() => handleDeleteUpdate(update)}>삭제</button>
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  )
                })}
              </div>
            )}
          </section>
        ) : page === 'event-review' && isAdmin ? (
          <section className="schedule-list-page request-page">
            <button type="button" className="info-back-button page-back-button" onClick={() => { setPage('info'); setInfoSection('home') }}>
              ← 안내·요청으로 돌아가기
            </button>
            <div className="list-page-header">
              <div>
                <p className="page-eyebrow">ADMIN</p>
                <h1>일정 정보 검토</h1>
                <p className="page-description">자동 수집된 안내(승인·대기)는 일정 상세 화면에 바로 표시되며, 제외할 항목을 숨기거나 대기 항목을 일괄 승인할 수 있습니다.</p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="save-schedule-button"
                  style={{ width: 'auto', padding: '0 14px' }}
                  onClick={() => syncAndCollectEventInfo(schedules)}
                  disabled={collectingEventInfo || eventReviewLoading}
                >
                  {collectingEventInfo ? '정보 수집 중…' : '전체 공식 링크 일괄 수집'}
                </button>
                <button type="button" className="add-schedule-button" onClick={loadEventReviewQueue} disabled={eventReviewLoading || collectingEventInfo}>새로고침</button>
              </div>
            </div>
            {eventReviewMessage && <p role="status" style={{ color: 'var(--muted-text, #999)', fontSize: 13, margin: '0 0 14px' }}>{eventReviewMessage}</p>}
            {eventReviewLoading ? <div className="empty-list">검토 항목을 불러오는 중…</div> : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                <section style={{ border: '1px solid var(--border-color, #333)', borderRadius: 12, padding: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                    <strong>기존 대기 항목</strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ color: 'var(--muted-text, #999)', fontSize: 12 }}>미검토 {eventReviewItems.length}건</span>
                      {eventReviewItems.length > 0 && (
                        <button type="button" className="save-schedule-button" style={{ width: 'auto', padding: '6px 11px', fontSize: 12 }} onClick={approveAllExistingEventInfoItems}>
                          전체 한 번에 승인
                        </button>
                      )}
                    </div>
                  </div>
                  {eventReviewItems.length === 0 ? <p className="empty-list" style={{ margin: 0 }}>기존 대기 항목이 없습니다.</p> : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      {eventReviewItems.map((item) => {
                        const draftKey = `existing-${item.id}`
                        const draft = eventReviewDrafts[draftKey] || item
                        const schedule = schedules.find((entry) => entry.id === item.schedule_id)
                        return (
                          <article key={item.id} style={{ borderTop: '1px solid var(--border-color, #333)', paddingTop: 12 }}>
                            <strong style={{ display: 'block', fontSize: 13, marginBottom: 8 }}>{schedule?.title || '일정 정보'} · {item.collected_at ? new Date(item.collected_at).toLocaleString('ko-KR') : '수집일 미상'}</strong>
                            <div style={{ display: 'grid', gap: 8 }}>
                              <select value={draft.category || '기타'} onChange={(e) => setEventReviewDrafts((prev) => ({ ...prev, [draftKey]: { ...(prev[draftKey] || item), category: e.target.value } }))} style={{ width: '100%', padding: 9, borderRadius: 7, border: '1px solid var(--border-color, #444)', background: 'var(--input-bg, #111)', color: 'inherit' }}>
                                {['예매', '주차', '교통', '셔틀', '입장', '취소/변경', '기타'].map((category) => <option key={category} value={category}>{category}</option>)}
                              </select>
                              <input value={draft.title || ''} onChange={(e) => setEventReviewDrafts((prev) => ({ ...prev, [draftKey]: { ...(prev[draftKey] || item), title: e.target.value } }))} placeholder="정보 제목" style={{ width: '100%', boxSizing: 'border-box', padding: 9, borderRadius: 7, border: '1px solid var(--border-color, #444)', background: 'var(--input-bg, #111)', color: 'inherit' }} />
                              <textarea value={draft.content || ''} onChange={(e) => setEventReviewDrafts((prev) => ({ ...prev, [draftKey]: { ...(prev[draftKey] || item), content: e.target.value } }))} rows={3} placeholder="정보 내용" style={{ width: '100%', boxSizing: 'border-box', padding: 9, borderRadius: 7, border: '1px solid var(--border-color, #444)', background: 'var(--input-bg, #111)', color: 'inherit', resize: 'vertical', fontFamily: 'inherit' }} />
                              {item.source_url && <a href={item.source_url} target="_blank" rel="noreferrer" className="reference-link" style={{ fontSize: 12 }}>원문 확인</a>}
                              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 7 }}>
                                <button type="button" className="delete-button" onClick={() => reviewExistingEventInfoItem(item, 'reject')}>제외</button>
                                <button type="button" className="save-schedule-button" onClick={() => reviewExistingEventInfoItem(item, 'approve')}>승인</button>
                              </div>
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </section>
                <section style={{ border: '1px solid var(--border-color, #333)', borderRadius: 12, padding: 14 }}>
                  <strong style={{ display: 'block', marginBottom: 12 }}>새 수집 후보</strong>
                  {eventReviewRuns.length === 0 ? <p className="empty-list" style={{ margin: 0 }}>새 수집 후보가 없습니다. 먼저 일정 정보 수집 테스트를 실행해주세요.</p> : null}
                {eventReviewRuns.map((run) => {
                  const reviewedKeys = new Set(eventReviewDecisions.filter((item) => item.run_id === run.id).map((item) => item.candidate_key))
                  const candidates = (run.candidate_previews || []).filter((item) => !reviewedKeys.has(item.candidate_key))
                  if (!candidates.length) return null
                  return (
                    <section key={run.id} style={{ border: '1px solid var(--border-color, #333)', borderRadius: 12, padding: 14 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                        <strong>수집 실행 · {run.started_at ? new Date(run.started_at).toLocaleString('ko-KR') : run.id}</strong>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ color: 'var(--muted-text, #999)', fontSize: 12 }}>{run.status} · 미검토 {candidates.length}건</span>
                          {candidates.some((c) => c.decision !== 'duplicate') && (
                            <button type="button" className="save-schedule-button" style={{ width: 'auto', padding: '6px 11px', fontSize: 12 }} onClick={() => approveAllRunCandidates(run, candidates)}>
                              중복 제외 전체 승인
                            </button>
                          )}
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        {candidates.map((candidate) => {
                          const draft = eventReviewDrafts[candidate.candidate_key] || candidate
                          const schedule = schedules.find((item) => item.id === candidate.schedule_id)
                          return (
                            <article key={candidate.candidate_key} style={{ borderTop: '1px solid var(--border-color, #333)', paddingTop: 12 }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                                <strong style={{ fontSize: 13 }}>{schedule?.title || '일정 정보'} · {candidate.source_name || '출처 미상'}</strong>
                                <span style={{ fontSize: 11, color: candidate.decision === 'duplicate' ? '#C58A48' : 'var(--muted-text, #999)' }}>{candidate.decision === 'duplicate' ? `중복 후보 · ${candidate.duplicate_reason || ''}` : candidate.category}</span>
                              </div>
                              <div style={{ display: 'grid', gap: 8 }}>
                                <select value={draft.category || '기타'} onChange={(e) => updateEventReviewDraft(candidate, 'category', e.target.value)} style={{ width: '100%', padding: 9, borderRadius: 7, border: '1px solid var(--border-color, #444)', background: 'var(--input-bg, #111)', color: 'inherit' }}>
                                  {['예매', '주차', '교통', '셔틀', '입장', '취소/변경', '기타'].map((category) => <option key={category} value={category}>{category}</option>)}
                                </select>
                                <input value={draft.title || ''} onChange={(e) => updateEventReviewDraft(candidate, 'title', e.target.value)} placeholder="정보 제목" style={{ width: '100%', boxSizing: 'border-box', padding: 9, borderRadius: 7, border: '1px solid var(--border-color, #444)', background: 'var(--input-bg, #111)', color: 'inherit' }} />
                                <textarea value={draft.content || ''} onChange={(e) => updateEventReviewDraft(candidate, 'content', e.target.value)} rows={3} placeholder="정보 내용" style={{ width: '100%', boxSizing: 'border-box', padding: 9, borderRadius: 7, border: '1px solid var(--border-color, #444)', background: 'var(--input-bg, #111)', color: 'inherit', resize: 'vertical', fontFamily: 'inherit' }} />
                                {candidate.source_url && <a href={candidate.source_url} target="_blank" rel="noreferrer" className="reference-link" style={{ fontSize: 12 }}>원문 확인</a>}
                                {candidate.matched_existing && <p style={{ margin: 0, fontSize: 12, color: 'var(--muted-text, #999)' }}>기존 유사 항목: {candidate.matched_existing.title}</p>}
                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 7 }}>
                                  <button type="button" className="delete-button" onClick={() => reviewEventInfoCandidate(run, candidate, 'reject')}>제외</button>
                                  <button type="button" className="save-schedule-button" onClick={() => reviewEventInfoCandidate(run, candidate, 'approve')} disabled={candidate.decision === 'duplicate'}>승인</button>
                                </div>
                              </div>
                            </article>
                          )
                        })}
                      </div>
                    </section>
                  )
                })}
                </section>
              </div>
            )}
          </section>
        ) : page ===
            'requests' &&
          session ? (
          <section className="schedule-list-page request-page">
            <button type="button" className="info-back-button page-back-button" onClick={() => { setPage('info'); setInfoSection('home') }}>
              ← 안내·요청으로 돌아가기
            </button>
            <div className="list-page-header">
              <div>
                <p className="page-eyebrow">
                  {isAdmin
                    ? 'ADMIN'
                    : 'MY REQUESTS'}
                </p>

                <h1>요청사항</h1>

                <p className="page-description">
                  {isAdmin
                    ? '이용자가 보낸 요청사항을 확인하고 반영 상태를 관리합니다.'
                    : '일정 추가나 수정이 필요한 경우 요청사항을 남겨주세요.'}
                </p>
              </div>

              {!isAdmin && (
                <button
                  className="add-schedule-button"
                  onClick={
                    openRequestForm
                  }
                >
                  + 요청사항
                </button>
              )}
            </div>

            {isAdmin ? (
              <>
                <div className="request-filter-bar">
                  <button
                    type="button"
                    className={
                      requestStatusFilter ===
                      'pending'
                        ? 'request-filter-button active'
                        : 'request-filter-button'
                    }
                    onClick={() =>
                      setRequestStatusFilter(
                        'pending'
                      )
                    }
                  >
                    반영 전
                  </button>

                  <button
                    type="button"
                    className={
                      requestStatusFilter ===
                      'completed'
                        ? 'request-filter-button active'
                        : 'request-filter-button'
                    }
                    onClick={() =>
                      setRequestStatusFilter(
                        'completed'
                      )
                    }
                  >
                    반영 완료
                  </button>
                </div>

                {requestLoading ? (
                  <div className="empty-list">
                    요청사항을
                    불러오는 중입니다.
                  </div>
                ) : filteredAdminRequests.length ===
                  0 ? (
                  <div className="empty-list">
                    {requestStatusFilter ===
                    'completed'
                      ? '반영 완료된 요청사항이 없습니다.'
                      : '반영 전 요청사항이 없습니다.'}
                  </div>
                ) : (
                  <div className="request-admin-list">
                    {filteredAdminRequests.map(
                      (request) => (
                        <div
                          className="request-admin-item"
                          key={request.id}
                        >
                          <div className="request-admin-top">
                            <div className="request-admin-title-area">
                              <span className="request-type-badge">
                                {request.request_type ===
                                '기타'
                                  ? '개선사항'
                                  : request.request_type}
                              </span>

                              <h3>
                                {
                                  request.title
                                }
                              </h3>
                            </div>
                          </div>

                          <p className="request-details">
                            {
                              request.details
                            }
                          </p>

                          <div className="request-meta">
                            <span>
                              {
                                request.submitter_email
                              }
                            </span>

                            <span>
                              {formatRequestDate(
                                request.created_at
                              )}
                            </span>
                          </div>

                          <div className="request-status-area">
                            <span
                              className={
                                request.status ===
                                '반영 완료'
                                  ? 'request-current-status completed'
                                  : 'request-current-status'
                              }
                            >
                              {
                                request.status
                              }
                            </span>

                            <button
                              className={
                                request.status ===
                                '반영 완료'
                                  ? 'request-status-button completed'
                                  : 'request-status-button'
                              }
                              onClick={() =>
                                handleToggleRequestStatus(
                                  request
                                )
                              }
                            >
                              {request.status ===
                              '반영 완료'
                                ? '반영 전으로 변경'
                                : '반영 완료'}
                            </button>

                            {session?.user?.email?.toLowerCase() ===
                              request.submitter_email?.toLowerCase() && (
                              <div
                                className="request-owner-actions"
                                style={{
                                  display:
                                    'flex',
                                  gap: '8px',
                                  alignItems:
                                    'center',
                                  marginTop:
                                    '8px',
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    openEditRequestForm(
                                      request
                                    )
                                  }
                                  style={{
                                    color:
                                      '#333',
                                    backgroundColor:
                                      '#fff',
                                    border:
                                      '1px solid #d5d5d5',
                                    padding:
                                      '7px 12px',
                                    borderRadius:
                                      '8px',
                                    fontWeight:
                                      600,
                                    cursor:
                                      'pointer',
                                  }}
                                >
                                  수정
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDeleteRequest(
                                      request
                                    )
                                  }
                                  style={{
                                    color:
                                      '#c0392b',
                                    backgroundColor:
                                      '#fff',
                                    border:
                                      '1px solid #e2b4ae',
                                    padding:
                                      '7px 12px',
                                    borderRadius:
                                      '8px',
                                    fontWeight:
                                      600,
                                    cursor:
                                      'pointer',
                                  }}
                                >
                                  삭제
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    )}
                  </div>
                )}
              </>
            ) : myRequests.length ===
              0 ? (
              <div className="empty-list">
                아직 등록한
                요청사항이 없습니다.
              </div>
            ) : (
              <div className="my-request-list">
                {myRequests.map(
                  (request) => (
                    <div
                      className="my-request-item"
                      key={request.id}
                    >
                      <div className="my-request-main">
                        <div className="my-request-type">
                          {request.request_type ===
                          '기타'
                            ? '개선사항'
                            : request.request_type}
                        </div>

                        <h3>
                          {
                            request.title
                          }
                        </h3>

                        <p>
                          {
                            request.details
                          }
                        </p>

                        <span>
                          {formatRequestDate(
                            request.created_at
                          )}
                        </span>
                      </div>

                      <div className="my-request-actions">
                        <div
                          className={
                            request.status ===
                            '반영 완료'
                              ? 'my-request-status completed'
                              : 'my-request-status'
                          }
                        >
                          {
                            request.status
                          }
                        </div>

                        <div
                          className="request-owner-actions"
                          style={{
                            display:
                              'flex',
                            gap: '8px',
                            alignItems:
                              'center',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              openEditRequestForm(
                                request
                              )
                            }
                            style={{
                              color:
                                '#333',
                              backgroundColor:
                                '#fff',
                              border:
                                '1px solid #d5d5d5',
                              padding:
                                '7px 12px',
                              borderRadius:
                                '8px',
                              fontWeight:
                                600,
                              cursor:
                                'pointer',
                            }}
                          >
                            수정
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              handleDeleteRequest(
                                request
                              )
                            }
                            style={{
                              color:
                                '#c0392b',
                              backgroundColor:
                                '#fff',
                              border:
                                '1px solid #e2b4ae',
                              padding:
                                '7px 12px',
                              borderRadius:
                                '8px',
                              fontWeight:
                                600,
                              cursor:
                                'pointer',
                            }}
                          >
                            삭제
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                )}
              </div>
            )}
          </section>
        ) : page === 'archive' ? (() => {
          const todayIso = getLocalTodayIso()
          const nonRecurring = schedules.filter(
            (s) =>
              isAttendanceEligibleSchedule(s) &&
              (isAdmin || !(s.event_date || '').startsWith('2026'))
          )
          const yearSet = new Set()
          const currentYearStr = String(new Date().getFullYear())
          if (isAdmin || currentYearStr !== '2026') {
            yearSet.add(currentYearStr)
          }
          nonRecurring.forEach((s) => {
            if (s.event_date) yearSet.add(s.event_date.slice(0, 4))
          })
          const availableYears = [...yearSet].sort((a, b) => b.localeCompare(a))

          const effectiveArchiveYear = !isAdmin && archiveYear === '2026' ? 'all' : archiveYear
          const matchYear = (s) =>
            effectiveArchiveYear === 'all' || (s.event_date || '').startsWith(effectiveArchiveYear)

          const attendedAll = nonRecurring
            .filter((s) => attendanceStatuses[s.id] === '참석' && matchYear(s))
            .sort((a, b) => (b.event_date || '').localeCompare(a.event_date || ''))
          const attendedPast = attendedAll.filter((s) => (s.end_date || s.event_date || '') <= todayIso)
          const attendedUpcoming = attendedAll.filter((s) => (s.end_date || s.event_date || '') > todayIso)

          const typeCounts = {}
          attendedPast.forEach((s) => {
            const t = s.schedule_type || '기타'
            typeCounts[t] = (typeCounts[t] || 0) + 1
          })
          const topTypeEntry = Object.entries(typeCounts).sort((a, b) => b[1] - a[1])[0]

          const fullBandCount = attendedPast.filter(
            (s) => Array.isArray(s.members) && YB_MEMBERS.every((member) => s.members.includes(member))
          ).length
          const memberCounts = [
            { name: 'YB 완전체', count: fullBandCount, isFullBand: true },
            ...YB_MEMBERS.map((member) => ({
              name: member,
              count: attendedPast.filter((s) => Array.isArray(s.members) && s.members.includes(member)).length,
              isFullBand: false,
            })),
          ]
          const maxMemberCount = Math.max(1, ...memberCounts.map((m) => m.count))
          const hasUnlabeledMembers = attendedPast.some((s) => !Array.isArray(s.members) || s.members.length === 0)

          const songCountMap = new Map()
          attendedPast.forEach((schedule) => {
            const songs = parseSetlistLines(schedule.setlist)
            if (!songs.length) return
            const seenInShow = new Set()
            songs.forEach((song) => {
              const key = song.replace(/\s+/g, '').toLowerCase()
              if (!key || seenInShow.has(key)) return
              seenInShow.add(key)
              const current = songCountMap.get(key)
              if (current) {
                current.count += 1
              } else {
                songCountMap.set(key, { title: song, count: 1 })
              }
            })
          })
          const topHeardSongs = [...songCountMap.values()].sort(
            (a, b) => b.count - a.count || a.title.localeCompare(b.title, 'ko')
          )
          const maxSongCount = Math.max(1, ...topHeardSongs.map((s) => s.count))
          const displayedTopSongs = showAllTopSongs ? topHeardSongs : topHeardSongs.slice(0, 10)

          const setlistQuery = archiveSearch.trim().toLowerCase()
          const setlistSchedules = nonRecurring
            .filter((s) => String(s.setlist || '').trim().length > 0 && matchYear(s))
            .filter((s) => {
              if (!setlistQuery) return true
              return (
                String(s.title || '').toLowerCase().includes(setlistQuery) ||
                String(s.place || '').toLowerCase().includes(setlistQuery) ||
                String(s.setlist || '').toLowerCase().includes(setlistQuery)
              )
            })
            .sort((a, b) => (b.event_date || '').localeCompare(a.event_date || ''))

          const schedulesWithoutSetlist = nonRecurring
            .filter((s) => !String(s.setlist || '').trim())
            .sort((a, b) => (b.event_date || '').localeCompare(a.event_date || ''))

          return (
            <section className="schedule-list-page archive-page">
              <div className="list-page-header">
                <div>
                  <p className="page-eyebrow">ARCHIVE &amp; LOG</p>
                  <h1>아카이브 · 내 관람 기록</h1>
                  <p className="page-description">
                    내가 다녀온 YB 무대 기록과 멤버별 만남, 공연 셋리스트를 한곳에 모아봅니다.
                  </p>
                </div>
              </div>

              <div className="archive-tabs" role="tablist" aria-label="아카이브 메뉴">
                <button
                  type="button"
                  role="tab"
                  aria-selected={archiveTab === 'recap'}
                  className={archiveTab === 'recap' ? 'archive-tab active' : 'archive-tab'}
                  onClick={() => setArchiveTab('recap')}
                >
                  내 관람 기록
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={archiveTab === 'setlist'}
                  className={archiveTab === 'setlist' ? 'archive-tab active' : 'archive-tab'}
                  onClick={() => setArchiveTab('setlist')}
                >
                  셋리스트 아카이브 ({nonRecurring.filter((s) => String(s.setlist || '').trim()).length})
                </button>
                {(isAdmin || ybeezPolls.some((p) => p.is_published !== false)) && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={archiveTab === 'poll'}
                    className={archiveTab === 'poll' ? 'archive-tab active' : 'archive-tab'}
                    onClick={() => setArchiveTab('poll')}
                  >
                    YBEEZ 설문 · 어워즈{ybeezPolls.filter((p) => p.is_published !== false && p.is_active).length > 0 ? ` (${ybeezPolls.filter((p) => p.is_published !== false && p.is_active).length})` : ''}
                  </button>
                )}
              </div>

              {archiveTab !== 'poll' && (
                <div className="archive-filter-row">
                  <div className="archive-year-chips" role="group" aria-label="연도 선택">
                    <button
                      type="button"
                      className={archiveYear === 'all' ? 'archive-year-chip active' : 'archive-year-chip'}
                      onClick={() => setArchiveYear('all')}
                    >
                      전체 기간
                    </button>
                    {availableYears.map((y) => (
                      <button
                        type="button"
                        key={y}
                        className={archiveYear === y ? 'archive-year-chip active' : 'archive-year-chip'}
                        onClick={() => setArchiveYear(y)}
                      >
                        {y}년
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {archiveTab === 'recap' ? (
                !session?.user ? (
                  <div className="archive-card" style={{ textAlign: 'center', padding: '28px 18px' }}>
                    <p style={{ margin: '0 0 12px', color: '#bbb', fontSize: 13 }}>
                      로그인 후 일정에서 <strong>참석</strong>을 체크하면 다녀온 공연 횟수와 멤버별 만남 기록이 자동으로 쌓입니다.
                    </p>
                    <div>
                      <button type="button" className="login-required-button" style={{ width: 'auto', padding: '10px 18px' }} onClick={openAuthPrompt}>
                        로그인하고 내 관람 기록 보기
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {(() => {
                      const now = new Date()
                      const m = now.getMonth() + 1
                      const d = now.getDate()
                      const isYearEndSeason = (m === 12 && d >= 20) || (m === 1 && d <= 10)
                      const targetRecapYear = m === 1 ? String(now.getFullYear() - 1) : String(now.getFullYear())
                      const canShowYearEndBanner =
                        (isYearEndSeason || isAdmin) && (isAdmin || targetRecapYear !== '2026')
                      if (!canShowYearEndBanner) return null
                      return (
                        <div
                          className="archive-card"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 12,
                            flexWrap: 'wrap',
                            borderColor: '#7b202d',
                            background: 'linear-gradient(135deg, rgba(123, 32, 45, 0.24) 0%, #121212 75%)',
                          }}
                        >
                          <div>
                            <strong style={{ fontSize: 14.5, color: '#fff', display: 'block', marginBottom: 3 }}>
                              🎉 {targetRecapYear} 연말 리캡이 열렸습니다!
                            </strong>
                            <span style={{ fontSize: 12.5, color: '#ccc' }}>
                              올 한 해 나의 YB 관람 결산 카드를 한눈에 확인해 보세요.
                            </span>
                          </div>
                          <button
                            type="button"
                            className="save-schedule-button"
                            style={{ width: 'auto', margin: 0, padding: '0 15px', height: 34, fontSize: 12.5 }}
                            onClick={() => {
                              setArchiveYear(targetRecapYear)
                              setShowYearRecapModal(true)
                            }}
                          >
                            {targetRecapYear} 연말 리캡 보기
                          </button>
                        </div>
                      )
                    })()}

                    <div className="recap-stats-grid">
                      <div className="recap-stat-card">
                        <span className="recap-stat-label">참석한 YB 일정</span>
                        <strong className="recap-stat-value">{attendedPast.length}회</strong>
                      </div>
                      <div className="recap-stat-card">
                        <span className="recap-stat-label">가장 많이 본 유형</span>
                        <strong className="recap-stat-value" style={{ fontSize: 20 }}>
                          {topTypeEntry ? topTypeEntry[0] : '-'}
                        </strong>
                        <span className="recap-stat-sub">
                          {topTypeEntry ? `${topTypeEntry[1]}회 참석` : '다녀온 일정이 쌓이면 표시돼요'}
                        </span>
                      </div>
                      <div className="recap-stat-card">
                        <span className="recap-stat-label">가장 많이 들은 곡</span>
                        <strong className="recap-stat-value" style={{ fontSize: 19, overflowWrap: 'anywhere' }}>
                          {topHeardSongs[0] ? topHeardSongs[0].title : '-'}
                        </strong>
                        <span className="recap-stat-sub">
                          {topHeardSongs[0]
                            ? `${topHeardSongs[0].count}회 · 총 ${topHeardSongs.length}곡 관람`
                            : '셋리스트가 등록되면 집계돼요'}
                        </span>
                      </div>
                    </div>

                    <div className="recap-members-card">
                      <div className="recap-members-head">
                        <strong>멤버별 만난 횟수</strong>
                        <span>{hasUnlabeledMembers ? '참가 멤버가 표시된 일정 기준' : '다녀온 공연 기준'}</span>
                      </div>
                      <div className="recap-member-grid">
                        {memberCounts.map((member) => (
                          <div
                            className={member.isFullBand ? 'recap-member-item is-full-band' : 'recap-member-item'}
                            key={member.name}
                          >
                            <div className="recap-member-top">
                              <strong>{member.name}</strong>
                              <span>{member.count}회</span>
                            </div>
                            <div className="recap-member-bar">
                              <i style={{ width: `${member.count ? Math.max(12, Math.round((member.count / maxMemberCount) * 100)) : 0}%` }} />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="recap-members-card">
                      <div className="recap-members-head">
                        <strong>내가 가장 많이 들은 곡 순위</strong>
                        <span>내가 참석한 공연 셋리스트 기준 · 총 {topHeardSongs.length}곡</span>
                      </div>
                      {topHeardSongs.length === 0 ? (
                        <p style={{ margin: 0, fontSize: 12.5, color: '#888', lineHeight: 1.5 }}>
                          참석한 공연에 셋리스트가 등록되면 가장 많이 들은 곡 순위가 자동으로 집계됩니다.
                        </p>
                      ) : (
                        <>
                          <div className="recap-songs-list">
                            {displayedTopSongs.map((song, idx) => (
                              <div className="recap-song-row" key={song.title}>
                                <span className={idx < 3 ? 'recap-song-rank is-top' : 'recap-song-rank'}>
                                  {idx + 1}
                                </span>
                                <div className="recap-song-main">
                                  <strong className="recap-song-title">{song.title}</strong>
                                  <div className="recap-song-bar">
                                    <i style={{ width: `${Math.max(12, Math.round((song.count / maxSongCount) * 100))}%` }} />
                                  </div>
                                </div>
                                <span className="recap-song-count">{song.count}회</span>
                              </div>
                            ))}
                          </div>
                          {topHeardSongs.length > 10 && (
                            <div style={{ display: 'flex', justifyContent: 'center' }}>
                              <button
                                type="button"
                                className="archive-card-btn"
                                onClick={() => setShowAllTopSongs((prev) => !prev)}
                              >
                                {showAllTopSongs ? '상위 10곡만 보기' : `전체 ${topHeardSongs.length}곡 모두 보기`}
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>

                    {attendedUpcoming.length > 0 && (
                      <div className="archive-list">
                        <strong style={{ fontSize: 14, color: '#ddd' }}>앞으로 갈 예정 ({attendedUpcoming.length})</strong>
                        {attendedUpcoming.map((schedule) => (
                          <article className="archive-card" key={schedule.id}>
                            <div className="archive-card-top">
                              <div className="archive-card-meta">
                                <span className="archive-type-tag" style={{ backgroundColor: TYPE_COLORS[schedule.schedule_type] || '#666' }}>
                                  {schedule.schedule_type}
                                </span>
                                <span>{formatDateText(schedule.event_date)}</span>
                                {schedule.stage_time && <span>· YB 무대 {schedule.stage_time}</span>}
                                {schedule.place && <span>· {schedule.place}</span>}
                              </div>
                              <button type="button" className="archive-card-btn" onClick={() => handleEventClick(schedule, schedule.event_date)}>
                                일정 보기
                              </button>
                            </div>
                            <h3 className="archive-card-title">{schedule.title}</h3>
                          </article>
                        ))}
                      </div>
                    )}

                    <div className="archive-list">
                      <strong style={{ fontSize: 14, color: '#ddd' }}>다녀온 공연 기록 ({attendedPast.length})</strong>
                      {attendedPast.length === 0 ? (
                        <div className="empty-list" style={{ padding: '32px 16px' }}>
                          아직 참석 완료로 기록된 지난 일정이 없습니다. 일정 상세 화면에서 <strong>참석</strong>을 눌러 기록해 보세요!
                        </div>
                      ) : (
                        attendedPast.map((schedule) => {
                          const songs = parseSetlistLines(schedule.setlist)
                          return (
                            <article className="archive-card" key={schedule.id}>
                              <div className="archive-card-top">
                                <div className="archive-card-meta">
                                  <span className="archive-type-tag" style={{ backgroundColor: TYPE_COLORS[schedule.schedule_type] || '#666' }}>
                                    {schedule.schedule_type}
                                  </span>
                                  <span>{formatDateText(schedule.event_date)}</span>
                                  {schedule.place && <span>· {schedule.place}</span>}
                                </div>
                                <span className="archive-attended-badge">✓ 참석</span>
                              </div>
                              <h3 className="archive-card-title">{schedule.title}</h3>
                              {Array.isArray(schedule.members) && schedule.members.length > 0 && (
                                <div className="yb-member-pills">
                                  {schedule.members.map((m) => (
                                    <span className="yb-member-pill" key={m}>{m}</span>
                                  ))}
                                </div>
                              )}
                              <div className="archive-card-actions">
                                <button type="button" className="archive-card-btn" onClick={() => handleEventClick(schedule, schedule.event_date)}>
                                  일정 상세
                                </button>
                                {songs.length > 0 && (
                                  <button
                                    type="button"
                                    className="archive-card-btn"
                                    onClick={() => {
                                      setFocusedArchiveScheduleId(schedule.id)
                                      setArchiveTab('setlist')
                                    }}
                                  >
                                    셋리스트 보기 ({songs.length}곡) →
                                  </button>
                                )}
                              </div>
                            </article>
                          )
                        })
                      )}
                    </div>
                  </>
                )
              ) : archiveTab === 'setlist' ? (
                <>
                  <div className="event-info-search-wrap">
                    <input
                      type="text"
                      className="event-info-search-input"
                      value={archiveSearch}
                      onChange={(e) => setArchiveSearch(e.target.value)}
                      placeholder="공연명·장소·곡명으로 셋리스트 검색"
                      aria-label="셋리스트 검색"
                    />
                    {archiveSearch && (
                      <button
                        type="button"
                        className="event-info-search-clear"
                        onClick={() => setArchiveSearch('')}
                        aria-label="검색어 지우기"
                      >
                        ×
                      </button>
                    )}
                  </div>

                  {setlistSchedules.length === 0 ? (
                    <div className="empty-list" style={{ padding: '40px 16px' }}>
                      {archiveSearch
                        ? '검색어와 일치하는 셋리스트가 없습니다.'
                        : '아직 아카이빙된 셋리스트가 없습니다.'}
                    </div>
                  ) : (
                    <div className="archive-list">
                      {setlistSchedules.map((schedule) => {
                        const songs = parseSetlistLines(schedule.setlist)
                        const isFocused = focusedArchiveScheduleId === schedule.id
                        return (
                          <article
                            key={schedule.id}
                            className={isFocused ? 'archive-card is-focused' : 'archive-card'}
                          >
                            <div className="archive-card-top">
                              <div className="archive-card-meta">
                                <span className="archive-type-tag" style={{ backgroundColor: TYPE_COLORS[schedule.schedule_type] || '#666' }}>
                                  {schedule.schedule_type}
                                </span>
                                <span>{formatDateText(schedule.event_date)}</span>
                                {schedule.place && <span>· {schedule.place}</span>}
                                <span>· {songs.length}곡</span>
                              </div>
                              {isAttendanceEligibleSchedule(schedule) && attendanceStatuses[schedule.id] === '참석' && (
                                <span className="archive-attended-badge">✓ 내가 본 공연</span>
                              )}
                            </div>

                            <h3 className="archive-card-title">{schedule.title}</h3>

                            {Array.isArray(schedule.members) && schedule.members.length > 0 && (
                              <div className="yb-member-pills">
                                {schedule.members.map((m) => (
                                  <span className="yb-member-pill" key={m}>{m}</span>
                                ))}
                              </div>
                            )}

                            <ol className="archive-setlist-ol">
                              {songs.map((song, idx) => (
                                <li key={`${schedule.id}-${idx}`}>
                                  <span className="archive-setlist-num">{String(idx + 1).padStart(2, '0')}</span>
                                  <span>{song}</span>
                                </li>
                              ))}
                            </ol>

                            <div className="archive-card-actions">
                              <button type="button" className="archive-card-btn" onClick={() => handleEventClick(schedule, schedule.event_date)}>
                                일정 상세 보기
                              </button>
                              {isAdmin && (
                                <button type="button" className="archive-card-btn" onClick={() => openSetlistEditor(schedule)}>
                                  셋리스트 수정
                                </button>
                              )}
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}

                  {isAdmin && editingSetlistSchedule && (
                    <form className="archive-card" onSubmit={handleSaveSetlistOnly} style={{ borderColor: '#7b202d' }}>
                      <div className="archive-card-top">
                        <div>
                          <strong style={{ fontSize: 14, color: '#fff' }}>셋리스트 등록 · 수정</strong>
                          <p style={{ margin: '4px 0 0', fontSize: 12, color: '#aaa' }}>
                            {formatDateText(editingSetlistSchedule.event_date)} · {editingSetlistSchedule.title}
                          </p>
                        </div>
                        <button type="button" className="archive-card-btn" onClick={() => setEditingSetlistSchedule(null)}>
                          닫기
                        </button>
                      </div>
                      <textarea
                        value={setlistDraft}
                        onChange={(e) => setSetlistDraft(e.target.value)}
                        rows={6}
                        placeholder="곡 목록 또는 인스타 공지 본문을 그대로 붙여넣어 주세요"
                        style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 9, border: '1px solid #353535', background: '#0c0c0c', color: '#fff', fontSize: 13, lineHeight: 1.55, fontFamily: 'inherit', resize: 'vertical' }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="archive-card-btn"
                          onClick={() => {
                            const extracted = extractSetlistFromPostText(setlistDraft)
                            if (extracted.length) setSetlistDraft(extracted.join('\n'))
                          }}
                        >
                          ✨ 인스타 본문에서 곡만 추출
                        </button>
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button type="button" className="archive-card-btn" onClick={() => setEditingSetlistSchedule(null)}>
                            취소
                          </button>
                          <button type="submit" className="save-schedule-button" style={{ width: 'auto', margin: 0, padding: '0 16px', height: 36 }} disabled={setlistSaving}>
                            {setlistSaving ? '저장 중…' : '셋리스트 저장'}
                          </button>
                        </div>
                      </div>
                    </form>
                  )}

                  {isAdmin && schedulesWithoutSetlist.length > 0 && !editingSetlistSchedule && (
                    <div className="archive-admin-add-box">
                      <span style={{ fontSize: 12, color: '#aaa' }}>공연 끝난 일정에 셋리스트 등록하기</span>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: '1 1 260px', justifyContent: 'flex-end' }}>
                        <select
                          value={archiveAddScheduleId}
                          onChange={(e) => setArchiveAddScheduleId(e.target.value)}
                          style={{ minWidth: 180, flex: '1 1 180px', maxWidth: 320, padding: '7px 10px', borderRadius: 8, border: '1px solid #353535', background: '#161616', color: '#fff', fontSize: 12 }}
                        >
                          <option value="">일정 선택…</option>
                          {schedulesWithoutSetlist.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.event_date} · {s.title}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="archive-card-btn"
                          disabled={!archiveAddScheduleId}
                          onClick={() => {
                            const target = schedulesWithoutSetlist.find((s) => String(s.id) === String(archiveAddScheduleId))
                            if (target) openSetlistEditor(target)
                          }}
                        >
                          셋리스트 작성
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {isAdmin && (
                    <div className="archive-admin-add-box" style={{ justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 12.5, color: '#ccc', fontWeight: 600 }}>
                        🏆 YBEEZ 설문 · 어워즈 관리
                      </span>
                      <button
                        type="button"
                        className="save-schedule-button"
                        style={{ width: 'auto', margin: 0, padding: '0 14px', height: 34, fontSize: 12 }}
                        onClick={() => setShowNewPollForm((v) => !v)}
                      >
                        {showNewPollForm ? '닫기' : '+ 새 설문 / 어워즈 만들기'}
                      </button>
                    </div>
                  )}

                  {isAdmin && showNewPollForm && (
                    <form className="archive-card" onSubmit={handleCreateYbeezPoll} style={{ borderColor: '#7b202d' }}>
                      <strong style={{ fontSize: 15, color: '#fff' }}>새 설문 · 어워즈 등록</strong>
                      <input
                        value={newPollForm.title}
                        onChange={(e) => setNewPollForm((p) => ({ ...p, title: e.target.value }))}
                        placeholder="예: 🏆 2026 YB 어워즈 — 올해 가장 좋았던 YB 라이브 곡은?"
                        style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1px solid #353535', background: '#0c0c0c', color: '#fff', fontSize: 13 }}
                      />
                      <input
                        value={newPollForm.description}
                        onChange={(e) => setNewPollForm((p) => ({ ...p, description: e.target.value }))}
                        placeholder="부가 설명 (예: 곡명과 기억에 남는 이유를 한 줄로 남겨주세요!)"
                        style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1px solid #353535', background: '#0c0c0c', color: '#fff', fontSize: 12.5 }}
                      />
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className={newPollForm.poll_type === 'free' ? 'archive-year-chip active' : 'archive-year-chip'}
                          onClick={() => setNewPollForm((p) => ({ ...p, poll_type: 'free' }))}
                        >
                          자유 답변형 (곡명/공연명 + 한마디)
                        </button>
                        <button
                          type="button"
                          className={newPollForm.poll_type === 'choice' ? 'archive-year-chip active' : 'archive-year-chip'}
                          onClick={() => setNewPollForm((p) => ({ ...p, poll_type: 'choice' }))}
                        >
                          선택지 투표형 (보기 고르기)
                        </button>
                      </div>
                      {newPollForm.poll_type === 'choice' && (
                        <textarea
                          rows={4}
                          value={newPollForm.optionsText}
                          onChange={(e) => setNewPollForm((p) => ({ ...p, optionsText: e.target.value }))}
                          placeholder="보기를 한 줄에 하나씩 입력해 주세요"
                          style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1px solid #353535', background: '#0c0c0c', color: '#fff', fontSize: 12.5, fontFamily: 'inherit', resize: 'vertical' }}
                        />
                      )}
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button type="button" className="archive-card-btn" onClick={() => setShowNewPollForm(false)}>취소</button>
                        <button type="submit" className="save-schedule-button" style={{ width: 'auto', margin: 0, padding: '0 16px', height: 34 }} disabled={pollSaving}>
                          {pollSaving ? '등록 중…' : '설문 열기'}
                        </button>
                      </div>
                    </form>
                  )}

                  {pollsLoading ? (
                    <div className="empty-list">설문을 불러오는 중…</div>
                  ) : ybeezPolls.filter((p) => isAdmin || p.is_published !== false).length === 0 ? (
                    <div className="archive-card" style={{ textAlign: 'center', padding: '32px 18px', color: '#999', fontSize: 13 }}>
                      현재 진행 중인 YBEEZ 설문 · 어워즈가 없습니다.
                    </div>
                  ) : (
                    ybeezPolls
                      .filter((p) => isAdmin || p.is_published !== false)
                      .map((poll) => {
                        const responses = ybeezPollResponses.filter((r) => r.poll_id === poll.id)
                        const myResps = session?.user?.id
                          ? responses.filter((r) => r.user_id === session.user.id)
                          : []
                        const otherResps = session?.user?.id
                          ? responses.filter((r) => r.user_id !== session.user.id)
                          : responses
                        const orderedResponses = [...myResps, ...otherResps]
                        const remainingVotes = Math.max(0, 3 - myResps.length)
                        const draft = pollDrafts[poll.id] ?? {
                          answer_text: '',
                          comment: '',
                          selectedOptions: myResps.slice(0, 3).map((r) => r.answer_text).filter(Boolean),
                        }
                        const countMap = new Map()
                        if (poll.poll_type === 'choice' && Array.isArray(poll.options)) {
                          poll.options.forEach((opt) => {
                            const key = String(opt).replace(/\s+/g, '').toLowerCase()
                            countMap.set(key, { label: String(opt), count: 0 })
                          })
                        }
                        responses.forEach((r) => {
                          const raw = String(r.answer_text || '').trim()
                          if (!raw) return
                          const key = raw.replace(/\s+/g, '').toLowerCase()
                          const cur = countMap.get(key)
                          if (cur) {
                            cur.count += 1
                          } else {
                            countMap.set(key, { label: raw, count: 1 })
                          }
                        })
                        const ranked = [...countMap.values()]
                          .filter((item) => poll.poll_type === 'choice' || item.count > 0)
                          .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'ko'))
                        const totalVotes = responses.length
                        const totalParticipants = new Set(responses.map((r) => r.user_id).filter(Boolean)).size
                        const maxVotes = Math.max(1, ...ranked.map((r) => r.count))
                        const comments = responses.filter((r) => String(r.comment || '').trim().length > 0)

                        return (
                          <article key={poll.id} className="archive-card" style={{ borderColor: poll.is_active ? '#5b222c' : '#2a2a2a' }}>
                            <div className="archive-card-top">
                              <div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
                                  <span
                                    style={{
                                      padding: '2px 8px',
                                      borderRadius: 999,
                                      fontSize: 11,
                                      fontWeight: 800,
                                      background: poll.is_active ? 'rgba(123, 32, 45, 0.35)' : '#242424',
                                      color: poll.is_active ? '#f4bcc4' : '#999',
                                      border: poll.is_active ? '1px solid #7b202d' : '1px solid #353535',
                                    }}
                                  >
                                    {poll.is_active ? '진행 중' : '마감'}
                                  </span>
                                  <span style={{ fontSize: 12, color: '#999' }}>
                                    총 {totalParticipants}명 참여 · {totalVotes}표 (부문별 최대 3표 · 중복 불가)
                                  </span>
                                </div>
                                <strong style={{ fontSize: 16, color: '#fff', display: 'block' }}>{poll.title}</strong>
                                {poll.description && (
                                  <p style={{ margin: '5px 0 0', fontSize: 12.5, color: '#aaa', lineHeight: 1.5 }}>
                                    {poll.description}
                                  </p>
                                )}
                              </div>
                              {isAdmin && (
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                  <button type="button" className="archive-card-btn" onClick={() => handleTogglePollActive(poll)}>
                                    {poll.is_active ? '마감하기' : '다시 열기'}
                                  </button>
                                  <button type="button" className="archive-card-btn" style={{ color: '#ff9aaa' }} onClick={() => handleDeleteYbeezPoll(poll)}>
                                    삭제
                                  </button>
                                </div>
                              )}
                            </div>

                            {poll.is_active && (
                              <div style={{ padding: 12, borderRadius: 10, background: '#0e0e0e', border: '1px solid #262626', display: 'flex', flexDirection: 'column', gap: 9 }}>
                                {!session?.user ? (
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 12.5, color: '#bbb' }}>로그인하면 부문별 최대 3개까지 투표할 수 있어요. (중복 불가)</span>
                                    <button type="button" className="archive-card-btn" onClick={openAuthPrompt}>
                                      로그인하고 참여하기
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    {poll.poll_type === 'choice' && Array.isArray(poll.options) ? (
                                      <>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
                                          {poll.options.map((opt) => {
                                            const selectedList = Array.isArray(draft.selectedOptions) ? draft.selectedOptions : []
                                            const selected = selectedList.includes(opt)
                                            return (
                                              <button
                                                type="button"
                                                key={opt}
                                                className={selected ? 'form-member-chip active' : 'form-member-chip'}
                                                onClick={() => {
                                                  let next = selectedList
                                                  if (selected) {
                                                    next = selectedList.filter((item) => item !== opt)
                                                  } else if (selectedList.length >= 3) {
                                                    alert('최대 3개까지 선택할 수 있습니다.')
                                                    return
                                                  } else {
                                                    next = [...selectedList, opt]
                                                  }
                                                  setPollDrafts((prev) => ({
                                                    ...prev,
                                                    [poll.id]: { ...draft, selectedOptions: next },
                                                  }))
                                                }}
                                              >
                                                {opt}
                                              </button>
                                            )
                                          })}
                                        </div>
                                        <input
                                          value={draft.comment || ''}
                                          onChange={(e) =>
                                            setPollDrafts((prev) => ({
                                              ...prev,
                                              [poll.id]: { ...draft, comment: e.target.value },
                                            }))
                                          }
                                          placeholder="이유나 한마디를 남겨보세요 (선택)"
                                          style={{ width: '100%', boxSizing: 'border-box', padding: '8px 11px', borderRadius: 8, border: '1px solid #2b2b2b', background: '#141414', color: '#ddd', fontSize: 12.5 }}
                                        />
                                      </>
                                    ) : (
                                      <>
                                        {remainingVotes > 0 ? (
                                          <>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                              <span style={{ fontSize: 12, fontWeight: 700, color: '#ea8e9c' }}>
                                                남은 투표권 {remainingVotes}표 (최대 3표 · 중복 불가)
                                              </span>
                                            </div>
                                            <input
                                              value={draft.answer_text || ''}
                                              onChange={(e) =>
                                                setPollDrafts((prev) => ({
                                                  ...prev,
                                                  [poll.id]: { ...draft, answer_text: e.target.value },
                                                }))
                                              }
                                              placeholder="곡 제목 또는 공연명을 입력해 주세요 (예: 나는 나비)"
                                              style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', borderRadius: 8, border: '1px solid #353535', background: '#141414', color: '#fff', fontSize: 13 }}
                                            />
                                            <input
                                              value={draft.comment || ''}
                                              onChange={(e) =>
                                                setPollDrafts((prev) => ({
                                                  ...prev,
                                                  [poll.id]: { ...draft, comment: e.target.value },
                                                }))
                                              }
                                              placeholder="이유나 한마디를 남겨보세요 (선택)"
                                              style={{ width: '100%', boxSizing: 'border-box', padding: '8px 11px', borderRadius: 8, border: '1px solid #2b2b2b', background: '#141414', color: '#ddd', fontSize: 12.5 }}
                                            />
                                            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                              <button
                                                type="button"
                                                className="save-schedule-button"
                                                style={{ width: 'auto', margin: 0, padding: '0 15px', height: 34, fontSize: 12.5 }}
                                                disabled={pollSubmittingId === poll.id}
                                                onClick={() => handleSubmitPollResponse(poll)}
                                              >
                                                {pollSubmittingId === poll.id ? '저장 중…' : '투표하기'}
                                              </button>
                                            </div>
                                          </>
                                        ) : (
                                          <div style={{ fontSize: 12.5, color: '#bbb', textAlign: 'center', padding: '4px 0' }}>
                                            이번 부문 3표를 모두 투표했습니다. 아래 내 투표에서 수정(✏️)하거나 삭제(×)할 수 있어요.
                                          </div>
                                        )}
                                      </>
                                    )}
                                    {poll.poll_type === 'choice' && (
                                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                        <button
                                          type="button"
                                          className="save-schedule-button"
                                          style={{ width: 'auto', margin: 0, padding: '0 15px', height: 34, fontSize: 12.5 }}
                                          disabled={pollSubmittingId === poll.id}
                                          onClick={() => handleSubmitPollResponse(poll)}
                                        >
                                          {pollSubmittingId === poll.id ? '저장 중…' : '투표 / 수정하기'}
                                        </button>
                                      </div>
                                    )}
                                  </>
                                )}
                              </div>
                            )}

                            {poll.poll_type === 'choice' && ranked.length > 0 && (
                              <div className="recap-songs-list" style={{ marginTop: 2 }}>
                                {ranked.slice(0, 10).map((entry, idx) => {
                                  const pct = totalVotes > 0 ? Math.round((entry.count / totalVotes) * 100) : 0
                                  return (
                                    <div className="recap-song-row" key={entry.label}>
                                      <span className={idx < 3 ? 'recap-song-rank is-top' : 'recap-song-rank'}>
                                        {idx === 0 && entry.count > 0 ? '🏆' : idx + 1}
                                      </span>
                                      <div className="recap-song-main">
                                        <strong className="recap-song-title">{entry.label}</strong>
                                        <div className="recap-song-bar">
                                          <i style={{ width: `${entry.count ? Math.max(8, Math.round((entry.count / maxVotes) * 100)) : 0}%` }} />
                                        </div>
                                      </div>
                                      <span className="recap-song-count">{entry.count}표 ({pct}%)</span>
                                    </div>
                                  )
                                })}
                              </div>
                            )}

                            {poll.poll_type !== 'choice' && orderedResponses.length > 0 && (
                              <div style={{ marginTop: 6, paddingTop: 10, borderTop: '1px solid #222', display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <strong style={{ fontSize: 12, color: '#aaa' }}>YBEEZ 참여 내역 ({orderedResponses.length})</strong>
                                {orderedResponses.slice(0, 40).map((c) => {
                                  const isMine = Boolean(session?.user?.id && c.user_id === session.user.id)
                                  const isEditingThis = editingPollRespId === c.id
                                  return (
                                    <div
                                      key={c.id}
                                      style={{
                                        padding: '8px 10px',
                                        borderRadius: 8,
                                        background: isMine ? 'rgba(123, 32, 45, 0.14)' : '#0e0e0e',
                                        border: isMine ? '1px solid #59232d' : '1px solid #202020',
                                        fontSize: 12.5,
                                        lineHeight: 1.5,
                                        color: '#ddd',
                                      }}
                                    >
                                      {isEditingThis ? (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                          <input
                                            value={editingPollRespDraft.answer_text}
                                            onChange={(e) =>
                                              setEditingPollRespDraft((prev) => ({ ...prev, answer_text: e.target.value }))
                                            }
                                            placeholder="곡 제목 또는 공연명"
                                            style={{ width: '100%', boxSizing: 'border-box', padding: '7px 9px', borderRadius: 6, border: '1px solid #444', background: '#151515', color: '#fff', fontSize: 12.5 }}
                                          />
                                          <input
                                            value={editingPollRespDraft.comment}
                                            onChange={(e) =>
                                              setEditingPollRespDraft((prev) => ({ ...prev, comment: e.target.value }))
                                            }
                                            placeholder="이유나 한마디 (선택)"
                                            style={{ width: '100%', boxSizing: 'border-box', padding: '7px 9px', borderRadius: 6, border: '1px solid #333', background: '#151515', color: '#ddd', fontSize: 12 }}
                                          />
                                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                                            <button
                                              type="button"
                                              className="archive-card-btn"
                                              style={{ padding: '3px 9px', fontSize: 11.5 }}
                                              onClick={() => setEditingPollRespId('')}
                                            >
                                              취소
                                            </button>
                                            <button
                                              type="button"
                                              className="save-schedule-button"
                                              style={{ width: 'auto', margin: 0, padding: '0 11px', height: 26, fontSize: 11.5 }}
                                              disabled={pollSubmittingId === c.id}
                                              onClick={() => handleUpdateSinglePollResponse(poll, c)}
                                            >
                                              {pollSubmittingId === c.id ? '저장 중…' : '저장'}
                                            </button>
                                          </div>
                                        </div>
                                      ) : (
                                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                                          <div style={{ flex: 1, minWidth: 0 }}>
                                            {isMine && (
                                              <span
                                                style={{
                                                  display: 'inline-block',
                                                  marginRight: 6,
                                                  padding: '1px 6px',
                                                  borderRadius: 999,
                                                  background: '#7b202d',
                                                  color: '#fff',
                                                  fontSize: 10,
                                                  fontWeight: 800,
                                                  verticalAlign: 'middle',
                                                }}
                                              >
                                                내 투표
                                              </span>
                                            )}
                                            <strong style={{ color: '#ea8e9c', marginRight: c.comment ? 8 : 0 }}>{c.answer_text}</strong>
                                            {c.comment && <span>{c.comment}</span>}
                                          </div>
                                          {isMine && poll.is_active && (
                                            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                                              <button
                                                type="button"
                                                aria-label="내 답변 수정"
                                                title="수정"
                                                onClick={() => {
                                                  setEditingPollRespId(c.id)
                                                  setEditingPollRespDraft({
                                                    answer_text: c.answer_text || '',
                                                    comment: c.comment || '',
                                                  })
                                                }}
                                                style={{
                                                  width: 24,
                                                  height: 24,
                                                  border: '1px solid #353535',
                                                  borderRadius: 6,
                                                  background: '#191919',
                                                  color: '#ccc',
                                                  fontSize: 11,
                                                  lineHeight: 1,
                                                  cursor: 'pointer',
                                                  display: 'inline-flex',
                                                  alignItems: 'center',
                                                  justifyContent: 'center',
                                                }}
                                              >
                                                ✏️
                                              </button>
                                              <button
                                                type="button"
                                                aria-label="내 답변 삭제"
                                                title="삭제"
                                                disabled={pollSubmittingId === c.id}
                                                onClick={() => handleDeleteSinglePollResponse(c.id)}
                                                style={{
                                                  width: 24,
                                                  height: 24,
                                                  border: '1px solid #353535',
                                                  borderRadius: 6,
                                                  background: '#191919',
                                                  color: '#ff9aaa',
                                                  fontSize: 14,
                                                  lineHeight: 1,
                                                  cursor: 'pointer',
                                                  display: 'inline-flex',
                                                  alignItems: 'center',
                                                  justifyContent: 'center',
                                                }}
                                              >
                                                ×
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  )
                                })}
                              </div>
                            )}

                            {poll.poll_type === 'choice' && comments.length > 0 && (
                              <div style={{ marginTop: 6, paddingTop: 10, borderTop: '1px solid #222', display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <strong style={{ fontSize: 12, color: '#aaa' }}>YBEEZ 한마디 ({comments.length})</strong>
                                {comments.slice(0, 12).map((c) => (
                                  <div key={c.id} style={{ padding: '8px 10px', borderRadius: 8, background: '#0e0e0e', border: '1px solid #202020', fontSize: 12.5, lineHeight: 1.5, color: '#ddd' }}>
                                    <strong style={{ color: '#ea8e9c', marginRight: 6 }}>{c.answer_text}</strong>
                                    <span>{c.comment}</span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {isAdmin && poll.poll_type !== 'choice' && ranked.length > 0 && (
                              <details style={{ marginTop: 4, fontSize: 12, color: '#888' }}>
                                <summary style={{ cursor: 'pointer', userSelect: 'none' }}>
                                  관리자용 집계 미리보기 ({ranked.length}개 항목)
                                </summary>
                                <div className="recap-songs-list" style={{ marginTop: 8 }}>
                                  {ranked.map((entry, idx) => (
                                    <div className="recap-song-row" key={entry.label}>
                                      <span className="recap-song-rank">{idx + 1}</span>
                                      <div className="recap-song-main">
                                        <strong className="recap-song-title">{entry.label}</strong>
                                      </div>
                                      <span className="recap-song-count">{entry.count}표</span>
                                    </div>
                                  ))}
                                </div>
                              </details>
                            )}
                          </article>
                        )
                      })
                  )}
                </div>
              )}
            </section>
          )
        })() : (
          <section className="calendar-section">
            <div className="calendar-header">
              <div className="calendar-title-row" style={{ position: 'relative' }}>
                <div className="calendar-navigation">
                  <button
                    type="button"
                    className="calendar-nav-button"
                    onClick={() =>
                      moveCalendar(-1)
                    }
                    aria-label="이전"
                  >
                    ‹
                  </button>

                  <button
                    type="button"
                    className="calendar-month-picker-trigger"
                    onClick={() => {
                      setMonthPickerYear(calendarCursor.getFullYear())
                      setMonthPickerMonth(calendarCursor.getMonth())
                      setShowMonthPicker((prev) => !prev)
                    }}
                    aria-expanded={showMonthPicker}
                    aria-label="연도와 월 선택"
                    style={{
                      border: 0,
                      background: 'transparent',
                      color: 'inherit',
                      font: 'inherit',
                      fontWeight: 700,
                      padding: '4px 6px',
                      borderRadius: 8,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {calendarView === 'week'
                      ? getWeekTitle(calendarCursor)
                      : getMonthTitle(calendarCursor)}
                    <span aria-hidden="true" style={{ marginLeft: 6, fontSize: '0.72em', opacity: 0.65 }}>▾</span>
                  </button>

                  <button
                    type="button"
                    className="calendar-nav-button"
                    onClick={() =>
                      moveCalendar(1)
                    }
                    aria-label="다음"
                  >
                    ›
                  </button>

                  <button
                    type="button"
                    className="calendar-today-button"
                    onClick={
                      moveToToday
                    }
                  >
                    오늘
                  </button>
                </div>

                {showMonthPicker && (
                  <>
                  <div
                    aria-hidden="true"
                    onClick={() => setShowMonthPicker(false)}
                    style={{
                      position: 'fixed',
                      inset: 0,
                      zIndex: 999,
                      background: 'transparent',
                    }}
                  />
                  <div
                    className="calendar-month-picker"
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 8px)',
                      left: 0,
                      zIndex: 1000,
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                      padding: '12px',
                      width: 'max-content',
                      maxWidth: 'min(340px, calc(100vw - 32px))',
                      boxSizing: 'border-box',
                      border: '1px solid var(--border-color, #383838)',
                      borderRadius: 12,
                      background: 'var(--panel-bg, #171717)',
                      color: 'var(--text-color, #f5f5f5)',
                      boxShadow: '0 10px 28px rgba(0,0,0,.45)',
                    }}
                  >
                    <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span>연도</span>
                      <select
                        value={monthPickerYear}
                        onChange={(e) => setMonthPickerYear(Number(e.target.value))}
                        aria-label="연도 선택"
                        style={{ background: '#242424', color: 'inherit', border: '1px solid #444', borderRadius: 7, padding: '6px 8px', fontSize: 14 }}
                      >
                        {Array.from({ length: 21 }, (_, index) => new Date().getFullYear() - 10 + index).map((year) => (
                          <option key={year} value={year}>{year}년</option>
                        ))}
                      </select>
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span>월</span>
                      <select
                        value={monthPickerMonth}
                        onChange={(e) => setMonthPickerMonth(Number(e.target.value))}
                        aria-label="월 선택"
                        style={{ background: '#242424', color: 'inherit', border: '1px solid #444', borderRadius: 7, padding: '6px 8px', fontSize: 14 }}
                      >
                        {Array.from({ length: 12 }, (_, index) => index).map((month) => (
                          <option key={month} value={month}>{month + 1}월</option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setCalendarCursor(new Date(monthPickerYear, monthPickerMonth, 1))
                        setShowMonthPicker(false)
                      }}
                      style={{ background: '#8e2337', color: '#fff', border: 0, borderRadius: 7, padding: '7px 12px', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
                    >
                      이동
                    </button>
                  </div>
                  </>
                )}

                <select
                  className="calendar-view-select"
                  value={calendarView}
                  onChange={(e) =>
                    setCalendarView(
                      e.target.value
                    )
                  }
                  aria-label="Calendar view"
                >
                  <option value="month">
                    월간
                  </option>

                  <option value="week">
                    주간
                  </option>

                  <option value="agenda">
                    목록
                  </option>
                </select>
              </div>

              {isAdmin && (
                <div className="admin-list-actions">
                  {renderAddScheduleMenu()}
                </div>
              )}
            </div>

            {scheduleLoadError && (
              <div
                className="error-message"
                style={{
                  whiteSpace: 'pre-line',
                  marginBottom: '12px',
                }}
              >
                {scheduleLoadError}
              </div>
            )}

            {(() => {
              const todayIso = getLocalTodayIso()
              const nextSchedule = calendarSchedules
                .filter((s) => s.schedule_type !== '기념일' && (s.end_date || s.event_date || '') >= todayIso)
                .sort((a, b) => (a.event_date || '').localeCompare(b.event_date || '') || (a.event_time || '99:99').localeCompare(b.event_time || '99:99'))[0]
              if (!nextSchedule || dismissedNextScheduleId === nextSchedule.id) return null
              const targetDate = new Date(`${nextSchedule.event_date}T00:00:00`)
              const baseDate = new Date(`${todayIso}T00:00:00`)
              const diffDays = Math.round((targetDate - baseDate) / 86400000)
              const ddayLabel = diffDays <= 0 ? 'D-DAY' : `D-${diffDays}`
              return (
                <div className="next-schedule-banner-wrap">
                  <button
                    type="button"
                    className="next-schedule-banner"
                    onClick={() => handleEventClick(nextSchedule, nextSchedule.event_date)}
                  >
                    <div className="next-schedule-main">
                      <span className="next-schedule-dday">{ddayLabel}</span>
                      <span
                        className="next-schedule-type"
                        style={{ backgroundColor: TYPE_COLORS[nextSchedule.schedule_type] || '#666' }}
                      >
                        {nextSchedule.schedule_type}
                      </span>
                      <strong className="next-schedule-title" style={{ fontSize: 13.5 }}>{nextSchedule.title}</strong>
                      <span className="next-schedule-meta" style={{ fontSize: 12 }}>
                        {formatDateText(nextSchedule.event_date)}
                        {nextSchedule.stage_time
                          ? ` · YB 무대 ${nextSchedule.stage_time}`
                          : nextSchedule.event_time
                            ? ` · ${nextSchedule.event_time.slice(0, 5)}`
                            : ''}
                        {nextSchedule.place ? ` · ${nextSchedule.place}` : ''}
                      </span>
                    </div>
                    <span className="next-schedule-arrow" aria-hidden="true">›</span>
                  </button>
                  <button
                    type="button"
                    className="next-schedule-dismiss"
                    aria-label="다가오는 일정 배너 닫기"
                    title="이 일정 배너 숨기기"
                    onClick={() => {
                      setDismissedNextScheduleId(nextSchedule.id)
                      try {
                        localStorage.setItem('yb_dismissed_next_schedule_id', nextSchedule.id)
                      } catch {}
                    }}
                  >
                    ×
                  </button>
                </div>
              )
            })()}

            <div className="calendar-tools">
              <div className="calendar-search">
                <span className="search-icon">
                  ⌕
                </span>

                <input
                  type="search"
                  value={searchText}
                  onChange={(e) => {
                    // 입력 중에는 결과 목록을 자동으로 열지 않고, 사용자가 목록 버튼을 눌렀을 때만 표시합니다.
                    setSearchText(e.target.value)
                    setShowSearchResults(false)
                  }}
                  placeholder="일정 검색"
                  aria-label="일정 검색"
                />

                {searchText && (
                  <button
                    type="button"
                    className="search-clear"
                    onClick={() => {
                      setSearchText('')
                      setShowSearchResults(false)
                    }}
                    aria-label="검색어 지우기"
                  >
                    ×
                  </button>
                )}
              </div>

              <div className="schedule-type-filter-wrap" style={{ position: 'relative' }}>
                <button
                  type="button"
                  className="schedule-filter"
                  aria-label="일정 유형 필터"
                  aria-expanded={showTypeFilter}
                  onClick={() => setShowTypeFilter((value) => !value)}
                >
                  {filterTypes.length ? `유형 ${filterTypes.length}개 선택 ▾` : '전체 유형 ▾'}
                </button>
                {showTypeFilter && (
                  <div className="schedule-type-filter-panel" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 30, minWidth: 190, padding: 12, border: '1px solid #444', borderRadius: 10, background: '#202020', boxShadow: '0 8px 24px rgba(0,0,0,.35)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
                      <button type="button" onClick={() => setFilterTypes([])} style={{ background: 'none', border: 0, color: '#ddd', cursor: 'pointer', padding: 0 }}>전체 해제</button>
                      <button type="button" onClick={() => setFilterTypes([...TYPE_OPTIONS])} style={{ background: 'none', border: 0, color: '#ddd', cursor: 'pointer', padding: 0 }}>전체 선택</button>
                    </div>
                    {TYPE_OPTIONS.map((type) => (
                      <label key={type} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 2px', cursor: 'pointer' }}>
                        <input type="checkbox" checked={filterTypes.includes(type)} onChange={(e) => setFilterTypes((prev) => e.target.checked ? [...prev, type] : prev.filter((item) => item !== type))} />
                        <i className="calendar-legend-dot" style={{ backgroundColor: TYPE_COLORS[type] || '#999' }} />
                        <span>{type}</span>
                      </label>
                    ))}
                    <button type="button" onClick={() => setShowTypeFilter(false)} style={{ width: '100%', marginTop: 8, padding: '7px', border: 0, borderRadius: 7, background: '#8e2337', color: '#fff', cursor: 'pointer' }}>완료</button>
                  </div>
                )}
              </div>
            </div>

            {(searchText ||
              filterTypes.length > 0) && (
              <div className="filter-result-info" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                <span>
                  {filteredSchedules.length}개 일정
                  {searchText && <> {' '}· "{searchText}"</>}
                  {filterTypes.length > 0 && <> {' '}· {filterTypes.join(', ')}</>}
                </span>
                {normalizedSearch && filteredSchedules.length > 0 && (
                  <button type="button" onClick={() => setShowSearchResults((value) => !value)} style={{ flexShrink: 0, border: '1px solid #a83a50', background: '#8e2337', color: '#fff', cursor: 'pointer', padding: '5px 9px', borderRadius: 7, fontSize: 12, fontWeight: 600, lineHeight: 1.4 }} aria-expanded={showSearchResults}>
                    {showSearchResults ? '목록 닫기 ▴' : '일정 목록 보기 ▾'}
                  </button>
                )}
              </div>
            )}

            {normalizedSearch && showSearchResults && filteredSchedules.length > 0 && (
              <div className="search-results-list" style={{ margin: '8px 0 14px', padding: 10, border: '1px solid #383838', borderRadius: 10, background: '#181818' }}>
                <div style={{ fontSize: 12, color: '#aaa', marginBottom: 6 }}>검색 결과 · {filteredSchedules.length}개 · 항목을 누르면 해당 일정으로 이동</div>
                <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                  {[...filteredSchedules].sort((a, b) => (a.event_date || '').localeCompare(b.event_date || '') || (a.event_time || '99:99').localeCompare(b.event_time || '99:99')).map((schedule, index) => (
                    <button key={`${schedule.id || schedule.recurringKey || schedule.recurring_key || schedule.title}-${schedule.event_date}-${index}`} type="button" onClick={() => {
                      const d = new Date(`${schedule.event_date}T12:00:00`)
                      if (!Number.isNaN(d.getTime())) setCalendarCursor(d)
                      setCalendarView('month')
                      handleEventClick(schedule, schedule.event_date)
                    }} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, width: '100%', padding: '9px 4px', textAlign: 'left', background: 'transparent', color: '#f5f5f5', border: 0, borderBottom: '1px solid #2d2d2d', cursor: 'pointer' }}>
                      <span style={{ minWidth: 0 }}><strong style={{ display: 'block', overflowWrap: 'anywhere' }}>{schedule.calendar_title || schedule.title}</strong><small style={{ color: '#aaa' }}>{schedule.event_date}{schedule.event_time ? ` · ${schedule.event_time.slice(0, 5)}` : ''} · {schedule.schedule_type}</small></span><span aria-hidden="true">›</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {calendarView ===
              'month' && (
              <div className="calendar-card">
                <div className="weekdays">
                  {WEEKDAYS.map(
                    (day) => (
                      <div key={day}>
                        {day.charAt(0)}
                      </div>
                    )
                  )}
                </div>

                <div className="calendar-grid">
                  {calendarDays.map(
                    (day, index) => {
                      const daySchedules =
                        getSchedulesForDate(
                          day
                        )

                      const isToday =
                        day ===
                          today.getDate() &&
                        currentMonth ===
                          today.getMonth() &&
                        currentYear ===
                          today.getFullYear()

  return (
                        <button
                          key={index}
                          className={`calendar-day ${
                            isToday
                              ? 'today'
                              : ''
                          }`}
                          onClick={() => {
                            if (!day)
                              return

                            handleDateStringClick(
                              `${currentYear}-${String(
                                currentMonth +
                                  1
                              ).padStart(
                                2,
                                '0'
                              )}-${String(
                                day
                              ).padStart(
                                2,
                                '0'
                              )}`
                            )
                          }}
                          disabled={!day}
                        >
                          {day && (
                            <>
                              <span className="date-number">
                                {day}
                              </span>

                              <div className="events">
                                {daySchedules.map(
                                  (
                                    schedule
                                  ) => (
                                    <div
                                      className="event"
                                      key={
                                        schedule.id
                                      }
                                    >
                                      <span
                                        className="event-dot"
                                        style={{
                                          backgroundColor:
                                            TYPE_COLORS[
                                              schedule
                                                .schedule_type
                                            ] ||
                                            '#999',
                                        }}
                                      />

                                      <div
                                        className={`event-title-row${isAttendanceEligibleSchedule(schedule) && attendanceStatuses[schedule.id] === '불참' ? ' is-attendance-absent' : ''}`}
                                        style={{
                                          '--event-color': TYPE_COLORS[schedule.schedule_type] || '#999',
                                          '--event-bg': `color-mix(in srgb, ${TYPE_COLORS[schedule.schedule_type] || '#999'} 24%, #202020)`,
                                          display: 'flex',
                                          alignItems: 'center',
                                          justifyContent: 'space-between',
                                        }}
                                      >
                                        <span
                                          className="event-title"
                                          style={{
                                            '--event-color':
                                              TYPE_COLORS[
                                                schedule.schedule_type
                                              ] || '#999',
                                          }}
                                        >
                                          {schedule.calendar_title || schedule.title}
                                        </span>
                                        {isAttendanceEligibleSchedule(schedule) &&
                                          attendanceStatuses[schedule.id] === '참석' && (
                                            <span
                                              className="attendance-icon attendance-참석"
                                              aria-label="참석 여부: 참석"
                                              title="참석 여부: 참석"
                                            >
                                              {getAttendanceIcon('참석')}
                                            </span>
                                          )}
                                      </div>
                                    </div>
                                  )
                                )}
                              </div>
                            </>
                          )}
                        </button>
                      )
                    }
                  )}
                </div>
              </div>
            )}

            {calendarView ===
              'week' && (
              <div className="week-timetable-card">
                {untimedWeekSchedules.length >
                  0 && (
                  <div className="untimed-section">
                    <div className="untimed-title">
                      시간 미정
                    </div>
                    <div className="untimed-list">
                      {untimedWeekSchedules.map(
                        (schedule) => (
                          <button
                            type="button"
                            className="untimed-event"
                            key={schedule.id}
                            onClick={() =>
                              handleEventClick(
                                schedule,
                                schedule.event_date
                              )
                            }
                            style={{
                              borderLeft: `3px solid ${TYPE_COLORS[schedule.schedule_type] || '#999'}`,
                              backgroundColor: `color-mix(in srgb, ${TYPE_COLORS[schedule.schedule_type] || '#999'} 24%, #181818)`,
                            }}
                          >
                            <span
                              className="week-event-dot"
                              style={{
                                backgroundColor:
                                  TYPE_COLORS[
                                    schedule.schedule_type
                                  ] || '#999',
                              }}
                            />
                            <span className="untimed-date">
                              {formatListDate(
                                schedule.event_date
                              )}
                            </span>
                            <span className="untimed-name">
                              {schedule.title}
                            </span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                )}

                <div ref={timetableScrollRef} className="timetable-scroll">
                  <div className="timetable">
                    <div className="timetable-header">
                      <div className="time-column-head" />
                      {weekDates.map((date) => {
                        const dateString =
                          toDateString(date)
                        const isToday =
                          dateString ===
                          toDateString(today)
                        return (
                          <button
                            type="button"
                            className={
                              `timetable-day-head ${
                                isToday
                                  ? 'today'
                                  : ''
                              }`
                            }
                            key={dateString}
                            onClick={() =>
                              handleDateStringClick(
                                dateString
                              )
                            }
                          >
                            <span>
                              {
                                WEEKDAYS[
                                  date.getDay()
                                ]
                              }
                            </span>
                            <strong>
                              {date.getMonth() +
                                1}
                              .
                              {date.getDate()}
                            </strong>
                          </button>
                        )
                      })}
                    </div>

                    <div className="timetable-body">
                      {weekTimeSlots.map(
                        (hour) => (
                          <div
                            className="timetable-row"
                            key={hour}
                          >
                            <div className="time-label">
                              {formatTime(
                                `${String(
                                  hour
                                ).padStart(
                                  2,
                                  '0'
                                )}:00`
                              )}
                            </div>
                            {weekDates.map(
                              (date) => {
                                const dateString =
                                  toDateString(
                                    date
                                  )
                                return (
                                  <div
                                    className="timetable-cell"
                                    key={`${dateString}-${hour}`}
                                    onClick={() =>
                                      handleWeekBlankClick(
                                        dateString
                                      )
                                    }
                                  />
                                )
                              }
                            )}
                          </div>
                        )
                      )}

                      <div className="timetable-events-layer">
                        {weekDates.map(
                          (date, dayIndex) => {
                            const dateString =
                              toDateString(date)
                            const daySchedules =
                              getTimedSchedulesForDate(
                                dateString
                              )
                            const anniversaries =
                              getAnniversariesForDate(
                                dateString
                              )

                            return (
                              <div
                                className="timetable-day-event-layer"
                                key={dateString}
                                style={{
                                  gridColumn:
                                    dayIndex + 2,
                                }}
                              >
                                {anniversaries.length > 0 && (
                                  <div
                                    className="timetable-anniversary"
                                    aria-hidden="true"
                                  />
                                )}

                                {daySchedules.map(
                                  (schedule) => {
                                    const range =
                                      getScheduleTimeRange(
                                        schedule,
                                        dateString
                                      )

                                    if (!range) {
                                      return null
                                    }

                                    const visibleStart =
                                      Math.max(
                                        range.start,
                                        weekStartMinutes
                                      )
                                    const visibleEnd =
                                      Math.min(
                                        range.end,
                                        weekEndMinutes
                                      )

                                    if (
                                      visibleEnd <=
                                      visibleStart
                                    ) {
                                      return null
                                    }

                                    const top =
                                      ((visibleStart -
                                        weekStartMinutes) /
                                        (weekEndMinutes -
                                          weekStartMinutes)) *
                                      100
                                    const height =
                                      ((visibleEnd -
                                        visibleStart) /
                                        (weekEndMinutes -
                                          weekStartMinutes)) *
                                      100
                                    const typeColor =
                                      TYPE_COLORS[
                                        schedule.schedule_type
                                      ] || '#999'

                                    return (
                                      <button
                                        type="button"
                                        className="timetable-event"
                                        key={schedule.id}
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          handleEventClick(
                                            schedule,
                                            dateString
                                          )
                                        }}
                                        style={{
                                          top: `${top}%`,
                                          height: `${height}%`,
                                          borderLeft: `4px solid ${typeColor}`,
                                          background: `color-mix(in srgb, ${typeColor} 24%, #202020)`,
                                          '--event-color': typeColor,
                                        }}
                                      >
                                        <span className="timetable-event-time">
                                          {schedule.event_time?.slice(
                                            0,
                                            5
                                          )}
                                          {schedule.end_time
                                            ? ` ~ ${schedule.end_time.slice(
                                                0,
                                                5
                                              )}`
                                            : ''}
                                        </span>
                                        <span className="timetable-event-title timetable-event-full-title">
                                          {schedule.title}
                                        </span>
                                        <span className="timetable-event-title timetable-event-summary-title">
                                          {schedule.calendar_title || schedule.title}
                                        </span>
                                      </button>
                                    )
                                  }
                                )}
                              </div>
                            )
                          }
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {timedWeekSchedules.length === 0 &&
                  untimedWeekSchedules.length === 0 &&
                  untimedAnniversarySchedules.length ===
                    0 && (
                    <div className="week-no-results">
                      이 주에는 표시할 일정이
                      없습니다.
                    </div>
                  )}
              </div>
            )}

            {calendarView ===
              'agenda' && (
              <div className="agenda-view-card">
                {agendaSchedules.length ===
                0 ? (
                  <div className="agenda-empty">
                    {searchText ||
                    filterTypes.length > 0
                      ? '검색 조건에 맞는 일정이 없습니다.'
                      : '등록된 일정이 없습니다.'}
                  </div>
                ) : (
                  agendaSchedules.map(
                    (schedule) => {
                      const scheduleTime =
                        formatScheduleTimeRange(
                          schedule
                        )

                      return (
                        <button
                          className={`agenda-item ${
                            isPastSchedule(schedule)
                              ? 'past'
                              : ''
                          }`}
                          key={schedule.id}
                          onClick={() =>
                            handleEventClick(
                              schedule,
                              schedule.event_date
                            )
                          }
                        >
                          <div className="agenda-date">
                            <strong>
                              {formatDateText(
                                schedule.event_date
                              )}
                            </strong>

                            <span>
                              {
                                WEEKDAYS[
                                  new Date(
                                    `${schedule.event_date}T00:00:00`
                                  ).getDay()
                                ]
                              }
                            </span>
                          </div>

                          <span
                            className="agenda-type-dot"
                            style={{
                              backgroundColor:
                                TYPE_COLORS[
                                  schedule
                                    .schedule_type
                                ] ||
                                '#999',
                            }}
                          />

                          <div className="agenda-main">
                            <strong>
                              {
                                schedule.title
                              }
                            </strong>

                            <span>
                              {scheduleTime}

                              {schedule.end_date &&
                                schedule.end_date !==
                                  schedule.event_date &&
                                ` · ${formatDateText(
                                  schedule.end_date
                                )}까지`}

                              {schedule.place
                                ? ` · ${schedule.place}`
                                : ''}
                            </span>
                          </div>

                          <span className="agenda-arrow">
                            ›
                          </span>
                        </button>
                      )
                    }
                  )
                )}
              </div>
            )}
          </section>
        )}
      </main>

      {/* =========================
          날짜별 일정 목록 / 일정 상세
         ========================= */}
      {selectedDate && (
        <div
          className="overlay"
          onClick={() => {
            closeScheduleOverlay()
          }}
        >
          <div
            ref={detailSheetRef}
            className={`bottom-sheet schedule-view-sheet ${selectedSchedule ? 'schedule-detail-sheet' : 'schedule-selection-sheet'}`}
            onClick={(e) =>
              e.stopPropagation()
            }
          >
            <div className="sheet-handle" />

            <div className="sheet-header">
              <div className="sheet-header-title-wrap">
                {selectedSchedule && (
                  <button
                    type="button"
                    className="close-button"
                    onClick={
                      backToScheduleList
                    }
                    aria-label="목록으로"
                    style={{
                      fontSize: '22px',
                    }}
                  >
                    ‹
                  </button>
                )}

                {selectedSchedule ? (
                  <span
                    className="detail-type"
                    style={{
                      marginBottom: 0,
                      backgroundColor:
                        TYPE_COLORS[selectedSchedule.schedule_type] || '#999',
                    }}
                  >
                    {selectedSchedule.schedule_type}
                  </span>
                ) : (
                  <h2>{formatDateText(selectedDate)}</h2>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                {!selectedSchedule && isAdmin && (
                  <button
                    type="button"
                    className="add-schedule-button"
                    style={{ width: 'auto', whiteSpace: 'nowrap', padding: '8px 11px', fontSize: 13 }}
                    onClick={() => {
                      const dateToAdd = selectedDate
                      closeScheduleOverlay()
                      openNewScheduleForm(dateToAdd)
                    }}
                  >
                    + 일정 추가
                  </button>
                )}
                <button
                  className="close-button"
                  onClick={closeScheduleOverlay}
                  aria-label="닫기"
                >
                  ×
                </button>
              </div>
            </div>

            <div className="schedule-detail">
              {!selectedSchedule ? (
                selectedSchedules.length ===
                0 ? (
                  <p>
                    등록된 일정이
                    없습니다.
                  </p>
                ) : (
                  <div className="schedule-selection-list">
                    {selectedSchedules.map(
                      (schedule) => (
                        <button
                          type="button"
                          className="schedule-selection-item"
                          key={schedule.id}
                          onClick={() =>
                            handleEventClick(
                              schedule,
                              schedule.event_date
                            )
                          }
                        >
                          <span
                            className="selection-type-dot"
                            style={{
                              backgroundColor:
                                TYPE_COLORS[
                                  schedule
                                    .schedule_type
                                ] ||
                                '#999',
                            }}
                          />

                          <div className="selection-main">
                            <span className="selection-type">
                              {
                                schedule.schedule_type
                              }
                            </span>

                            <strong>
                              {
                                schedule.title
                              }
                            </strong>

                            <span className="selection-time">
                              {formatScheduleTimeRange(
                                schedule
                              )}
                            </span>
                          </div>

                          <span className="selection-arrow">
                            ›
                          </span>
                        </button>
                      )
                    )}
                  </div>
                )
              ) : (
                <div
                  className="schedule-item"
                  key={
                    selectedSchedule.id
                  }
                >
                  <h3 style={{ marginBottom: visibleDetailTabs.length > 1 ? 0 : 14 }}>
                    {selectedSchedule.title}
                  </h3>

                  {visibleDetailTabs.length > 1 && (
                    <div className="detail-tabs" role="tablist" aria-label="일정 상세 정보 탭">
                      {visibleDetailTabs.map((tab) => {
                        const isActive = activeDetailTab === tab.key
                        const count = tab.key === 'basic' ? 0 : (groupedEventInfo[tab.key] || []).length
                        return (
                          <button
                            type="button"
                            role="tab"
                            key={tab.key}
                            aria-selected={isActive}
                            className={isActive ? 'detail-tab active' : 'detail-tab'}
                            onClick={() => handleDetailTabChange(tab.key)}
                          >
                            <span>{tab.label}</span>
                            {tab.key !== 'basic' && (
                              <span className="detail-tab-count">{count}</span>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  )}

                  {activeDetailTab === 'basic' ? (
                    <div className="detail-tab-panel detail-tab-panel-basic" role="tabpanel">
                      <div className="detail-meta-card">
                        <div className="detail-meta-row">
                          <strong className="detail-meta-label">일시</strong>
                          <span className="detail-meta-value">
                            {formatScheduleDateTime(selectedSchedule)}
                          </span>
                        </div>

                        {selectedSchedule.place && (
                          <div className="detail-meta-row">
                            <strong className="detail-meta-label">
                              {isBroadcastChannelSchedule(selectedSchedule) ? '채널 / 방송사' : '장소'}
                            </strong>
                            <span className="detail-meta-value">
                              {isBroadcastChannelSchedule(selectedSchedule) ? (
                                selectedSchedule.place
                              ) : (
                                <a
                                  className="place-link"
                                  href={getAddressHref(selectedSchedule.address || selectedSchedule.place)}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {selectedSchedule.place} ↗
                                </a>
                              )}
                            </span>
                          </div>
                        )}

                        {selectedSchedule.stage_time && (
                          <div className="detail-meta-row">
                            <strong className="detail-meta-label">YB 무대</strong>
                            <span className="detail-meta-value">
                              <span className="yb-stage-highlight">{selectedSchedule.stage_time}</span>
                            </span>
                          </div>
                        )}

                        {selectedSchedule.rehearsal_time && (
                          <div className="detail-meta-row">
                            <strong className="detail-meta-label">리허설</strong>
                            <span className="detail-meta-value">{selectedSchedule.rehearsal_time}</span>
                          </div>
                        )}

                        {Array.isArray(selectedSchedule.members) && selectedSchedule.members.length > 0 && (
                          <div className="detail-meta-row">
                            <strong className="detail-meta-label">참가 멤버</strong>
                            <div className="detail-meta-value">
                              <div className="yb-member-pills">
                                {selectedSchedule.members.map((member) => (
                                  <span className="yb-member-pill" key={member}>{member}</span>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}

                        {(() => {
                          const autoOfficialUrl = !selectedSchedule.related_link
                            ? (eventInfoItems.find((item) => item.source_url)?.source_url || '')
                            : ''
                          const linkHref = selectedSchedule.related_link || autoOfficialUrl
                          if (!linkHref) return null
                          const linkText = selectedSchedule.related_link
                            ? (selectedSchedule.related_link_text || '링크 열기')
                            : '공식 안내 페이지'
                          return (
                            <div className="detail-meta-row">
                              <strong className="detail-meta-label">참고 링크</strong>
                              <span className="detail-meta-value">
                                <a
                                  className="reference-link"
                                  href={linkHref}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  {linkText} ↗
                                </a>
                              </span>
                            </div>
                          )
                        })()}

                        {selectedSchedule.details && (
                          <div className="detail-meta-row">
                            <strong className="detail-meta-label">참고 사항</strong>
                            <div className="detail-meta-value">
                              <p>{selectedSchedule.details}</p>
                            </div>
                          </div>
                        )}
                      </div>

                      {eventInfoLoading && (
                        <p className="event-info-loading">상세 안내 탭을 불러오는 중…</p>
                      )}

                      {!selectedSchedule.isRecurringVirtual && !selectedSchedule.isRecurringInstance && (
                        <section className="personal-notes-section" style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border-color, #303030)' }}>
                          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
                            <strong style={{ fontSize: 15 }}>내 기록</strong>
                            <span style={{ fontSize: 11, color: 'var(--muted-text, #929292)' }}>
                              {isAttendanceEligibleSchedule(selectedSchedule)
                                ? '참석 여부와 메모는 나만 볼 수 있어요.'
                                : '메모는 나만 볼 수 있어요.'}
                            </span>
                          </div>

                          {session?.user ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                              {isAttendanceEligibleSchedule(selectedSchedule) && (
                                <div className="attendance-buttons" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                  {['참석', '불참'].map((status) => (
                                    <button
                                      type="button"
                                      key={status}
                                      className={attendanceStatuses[selectedSchedule.id] === status ? 'attendance-button active' : 'attendance-button'}
                                      onClick={() => handleAttendanceChange(selectedSchedule.id, status)}
                                    >
                                      {getAttendanceIcon(status)} {status}
                                    </button>
                                  ))}
                                  {attendanceStatuses[selectedSchedule.id] && (
                                    <button type="button" className="attendance-reset-button" onClick={() => handleAttendanceChange(selectedSchedule.id, null)}>
                                      선택 해제
                                    </button>
                                  )}
                                </div>
                              )}

                              <div className="memo-section" style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 5 }}>
                                <span aria-hidden="true" style={{ fontSize: 12, color: 'var(--muted-text, #929292)', flexShrink: 0 }}>메모</span>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <textarea
                                    value={memoText[selectedSchedule.id] ?? memos[selectedSchedule.id]?.content ?? ''}
                                    onFocus={(e) => {
                                      if (editingMemoId !== selectedSchedule.id) {
                                        setEditingMemoId(selectedSchedule.id)
                                        setMemoText((prev) => ({ ...prev, [selectedSchedule.id]: prev[selectedSchedule.id] ?? memos[selectedSchedule.id]?.content ?? '' }))
                                      }
                                      e.target.style.height = 'auto'
                                      e.target.style.height = `${Math.max(22, e.target.scrollHeight)}px`
                                    }}
                                    onChange={(e) => {
                                      setEditingMemoId(selectedSchedule.id)
                                      setMemoText((prev) => ({ ...prev, [selectedSchedule.id]: e.target.value }))
                                      e.target.style.height = 'auto'
                                      e.target.style.height = `${Math.max(22, e.target.scrollHeight)}px`
                                    }}
                                    placeholder="간단한 메모를 남겨 보세요"
                                    rows={1}
                                    aria-label="개인 메모"
                                    style={{ display: 'block', width: '100%', boxSizing: 'border-box', resize: 'none', overflow: 'hidden', minHeight: 36, padding: '8px 10px', border: '1px solid var(--border-color, #303030)', borderRadius: 8, outline: 'none', background: 'var(--input-bg, #111111)', color: 'inherit', fontSize: 12, lineHeight: 1.45, fontFamily: 'inherit' }}
                                  />
                                  {(editingMemoId === selectedSchedule.id || !memos[selectedSchedule.id]) && (
                                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 7, marginTop: 4 }}>
                                      {memos[selectedSchedule.id] && (
                                        <button type="button" onClick={() => handleDeleteMemo(selectedSchedule.id)} style={{ border: 0, background: 'transparent', color: 'var(--muted-text, #929292)', fontSize: 11, padding: '3px 5px', cursor: 'pointer' }}>삭제</button>
                                      )}
                                      <button type="button" className="memo-save-button" onClick={() => handleSaveMemo(selectedSchedule.id)} disabled={memoSaving === selectedSchedule.id || !(memoText[selectedSchedule.id] || '').trim()} style={{ fontSize: 11, padding: '4px 9px' }}>
                                        {memoSaving === selectedSchedule.id ? '저장 중…' : '저장'}
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          ) : (
                            <button className="login-required-button" onClick={openAuthPrompt}>로그인하면 참석 여부와 개인 메모를 기록할 수 있어요</button>
                          )}
                        </section>
                      )}

                      {isAdmin && (
                        <div className="admin-actions detail-admin-actions">
                          {selectedSchedule.isRecurringVirtual || selectedSchedule.isRecurringInstance ? (
                            <button type="button" onClick={() => openEditForm(selectedSchedule)}>
                              수정
                            </button>
                          ) : (
                            <>
                              <button type="button" onClick={() => openEditForm(selectedSchedule)}>
                                수정
                              </button>
                              <button type="button" className="delete-button" onClick={() => handleDeleteSchedule(selectedSchedule)}>
                                삭제
                              </button>
                            </>
                          )}
                          {isCollectibleOfficialUrl(selectedSchedule.related_link) && (
                            <button
                              type="button"
                              className="review-open-button"
                              disabled={collectingEventInfo}
                              onClick={() =>
                                syncAndCollectEventInfo([selectedSchedule], {
                                  singleScheduleId: selectedSchedule.id,
                                })
                              }
                            >
                              {collectingEventInfo ? '수집 중…' : '공식 링크 정보 수집'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="review-open-button"
                            onClick={() => openManualInfoModal(selectedSchedule)}
                          >
                            공지 텍스트·이미지 안내 추가
                          </button>
                          {!NON_PERFORMANCE_TYPES.includes(normalizeScheduleType(selectedSchedule.schedule_type)) &&
                            !selectedSchedule.isRecurringVirtual &&
                            !selectedSchedule.isRecurringInstance && (
                              <button
                                type="button"
                                className="review-open-button"
                                onClick={() => openSetlistEditor(selectedSchedule)}
                              >
                                {selectedSchedule.setlist ? '셋리스트 수정' : '셋리스트 등록'}
                              </button>
                            )}
                          <button
                            type="button"
                            className="review-open-button"
                            onClick={() => {
                              closeScheduleOverlay()
                              setPage('event-review')
                              loadEventReviewQueue()
                            }}
                          >
                            관리자 정보 검토 열기
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="detail-tab-panel" role="tabpanel">
                      {renderEventInfoPanel(groupedEventInfo[activeDetailTab] || [], activeTabConfig, {
                        showTabHint: true,
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showAutoImport &&
        isAdmin && (
          <div
            className="overlay"
            onClick={closeAutoImport}
          >
            <div
              className="bottom-sheet auto-import-sheet"
              onClick={(e) =>
                e.stopPropagation()
              }
            >
              <div className="sheet-handle" />

              <div className="sheet-header">
                <h2>
                  ✨ 스케줄표 자동 등록
                </h2>

                <button
                  type="button"
                  className="close-button"
                  onClick={closeAutoImport}
                  disabled={
                    autoImportLoading ||
                    autoImportSaving
                  }
                >
                  ×
                </button>
              </div>

              {autoImportStage === 'input' ? (
                <>
                  <p className="auto-import-intro">
                    스케줄표 이미지를 올리거나
                    카페 글 내용을 붙여넣으면 AI가
                    일정을 읽어냅니다. 바로 저장하지
                    않고 먼저 검토할 수 있어요.
                  </p>

                  <div className="auto-import-source-tabs">
                    <button
                      type="button"
                      className={
                        autoImportMode === 'image'
                          ? 'auto-import-source-tab active'
                          : 'auto-import-source-tab'
                      }
                      onClick={() =>
                        setAutoImportMode('image')
                      }
                    >
                      🖼 이미지
                    </button>

                    <button
                      type="button"
                      className={
                        autoImportMode === 'text'
                          ? 'auto-import-source-tab active'
                          : 'auto-import-source-tab'
                      }
                      onClick={() =>
                        setAutoImportMode('text')
                      }
                    >
                      📝 카페 글
                    </button>
                  </div>

                  <div className="auto-import-context">
                    <label>
                      기준 연도
                      <input
                        type="number"
                        min="2020"
                        max="2100"
                        value={
                          autoImportYear
                        }
                        onChange={(e) =>
                          setAutoImportYear(
                            e.target.value
                          )
                        }
                      />
                    </label>

                    <label>
                      기준 월
                      <select
                        value={
                          autoImportMonth
                        }
                        onChange={(e) =>
                          setAutoImportMonth(
                            Number(
                              e.target.value
                            )
                          )
                        }
                      >
                        {Array.from(
                          { length: 12 },
                          (_, index) =>
                            index + 1
                        ).map((month) => (
                          <option
                            key={month}
                            value={month}
                          >
                            {month}월
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {autoImportMode ===
                  'image' ? (
                    <div className="auto-import-image-picker">
                      <input
                        ref={
                          autoImportFileRef
                        }
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={
                          handleAutoImportImageChange
                        }
                        style={{
                          display: 'none',
                        }}
                      />

                      <button
                        type="button"
                        className="auto-import-secondary-button"
                        onClick={() =>
                          autoImportFileRef.current?.click()
                        }
                      >
                        {autoImportImageName
                          ? '이미지 다시 선택'
                          : '스케줄표 이미지 선택'}
                      </button>

                      {autoImportImageName && (
                        <span className="auto-import-image-name">
                          {autoImportImageName}
                        </span>
                      )}
                    </div>
                  ) : (
                    <textarea
                      className="auto-import-textarea"
                      value={autoImportText}
                      onChange={(e) =>
                        setAutoImportText(
                          e.target.value
                        )
                      }
                      placeholder={`카페 글 내용을 그대로 붙여넣어주세요.

예:
9월 3일 천안 K-컬처박람회
8:20PM
천안 독립기념관 야외특설무대

9월 5일 사운드플래닛페스티벌
7:00PM
인천 파라다이스시티`}
                    />
                  )}

                  {autoImportError && (
                    <p className="error-message">
                      {autoImportError}
                    </p>
                  )}

                  <div className="auto-import-footer">
                    <span className="auto-import-confidence">
                      원문에 없는 정보는 비워두도록
                      설정되어 있어요.
                    </span>

                    <button
                      type="button"
                      className="auto-import-primary-button"
                      onClick={
                        handleAnalyzeAutoImport
                      }
                      disabled={
                        autoImportLoading
                      }
                    >
                      {autoImportLoading
                        ? '분석 중...'
                        : '✨ 일정 분석하기'}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="auto-import-intro">
                    찾은 일정은 저장 전에 직접
                    수정할 수 있습니다. 중복으로
                    보이는 일정은 자동으로 선택 해제했어요.
                  </p>

                  <div className="auto-import-review-toolbar">
                    <span>
                      {autoImportCandidates.length}
                      개 일정 ·{' '}
                      {
                        autoImportCandidates.filter(
                          (candidate) =>
                            candidate.selected
                        ).length
                      }
                      개 선택
                    </span>

                    <button
                      type="button"
                      className="auto-import-secondary-button"
                      onClick={
                        toggleAllAutoImportCandidates
                      }
                    >
                      선택 전체 전환
                    </button>
                  </div>

                  <div className="auto-import-candidate-list">
                    {autoImportCandidates.map(
                      (candidate, index) => (
                        <div
                          className={
                            candidate.duplicate
                              ? 'auto-import-candidate duplicate'
                              : 'auto-import-candidate'
                          }
                          key={candidate.id}
                        >
                          <div className="auto-import-candidate-head">
                            <input
                              type="checkbox"
                              checked={
                                candidate.selected
                              }
                              onChange={() =>
                                toggleAutoImportCandidate(
                                  candidate.id
                                )
                              }
                            />

                            <span className="auto-import-candidate-number">
                              #{index + 1}
                            </span>

                            {candidate.duplicate && (
                              <span className="auto-import-duplicate-label">
                                기존 일정과 중복 가능
                              </span>
                            )}
                          </div>

                          <div className="auto-import-fields">
                            <label className="auto-import-field full">
                              <span>
                                전체 제목 *
                              </span>
                              <input
                                value={
                                  candidate.title
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'title',
                                    e.target.value
                                  )
                                }
                              />
                            </label>

                            <label className="auto-import-field full">
                              <span>
                                달력에 표시할 일정명
                              </span>
                              <input
                                value={candidate.calendar_title || ''}
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'calendar_title',
                                    e.target.value
                                  )
                                }
                                placeholder="비워두면 전체 제목 표시"
                              />
                            </label>

                            <label className="auto-import-field">
                              <span>
                                유형 *
                              </span>
                              <select
                                value={
                                  candidate.schedule_type
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'schedule_type',
                                    e.target.value
                                  )
                                }
                              >
                                {TYPE_OPTIONS.map(
                                  (type) => (
                                    <option
                                      key={type}
                                      value={type}
                                    >
                                      {type}
                                    </option>
                                  )
                                )}
                              </select>
                            </label>

                            <label className="auto-import-field">
                              <span>
                                시작 날짜 *
                              </span>
                              <input
                                type="date"
                                value={
                                  candidate.event_date
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'event_date',
                                    e.target.value
                                  )
                                }
                              />
                            </label>

                            <label className="auto-import-field">
                              <span>
                                시작 시간
                              </span>
                              <input
                                type="time"
                                value={
                                  candidate.event_time
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'event_time',
                                    e.target.value
                                  )
                                }
                              />
                            </label>

                            <label className="auto-import-field">
                              <span>
                                종료 날짜
                              </span>
                              <input
                                type="date"
                                min={
                                  candidate.event_date ||
                                  undefined
                                }
                                value={
                                  candidate.end_date
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'end_date',
                                    e.target.value
                                  )
                                }
                              />
                            </label>

                            <label className="auto-import-field">
                              <span>
                                종료 시간
                              </span>
                              <input
                                type="time"
                                value={
                                  candidate.end_time
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'end_time',
                                    e.target.value
                                  )
                                }
                              />
                            </label>

                            <label className="auto-import-field">
                              <span>
                                장소
                              </span>
                              <input
                                value={
                                  candidate.place
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'place',
                                    e.target.value
                                  )
                                }
                              />
                            </label>

                            {candidate.schedule_type !== '기념일' &&
                              candidate.schedule_type !== '예매일정' && (
                                <div className="auto-import-field full form-member-field">
                                  <div className="form-member-head">
                                    <span>참가 멤버</span>
                                    <button
                                      type="button"
                                      className="form-member-all-btn"
                                      onClick={() => {
                                        const current = Array.isArray(candidate.members)
                                          ? candidate.members
                                          : []
                                        updateAutoImportCandidate(
                                          candidate.id,
                                          'members',
                                          current.length === YB_MEMBERS.length
                                            ? []
                                            : [...YB_MEMBERS]
                                        )
                                      }}
                                    >
                                      {Array.isArray(candidate.members) &&
                                      candidate.members.length === YB_MEMBERS.length
                                        ? '전체 해제'
                                        : '완전체 선택'}
                                    </button>
                                  </div>
                                  <div className="form-member-chips">
                                    {YB_MEMBERS.map((member) => {
                                      const selectedMember =
                                        Array.isArray(candidate.members) &&
                                        candidate.members.includes(member)
                                      return (
                                        <button
                                          type="button"
                                          key={member}
                                          className={
                                            selectedMember
                                              ? 'form-member-chip active'
                                              : 'form-member-chip'
                                          }
                                          onClick={() => {
                                            const current = Array.isArray(candidate.members)
                                              ? candidate.members
                                              : []
                                            const next = current.includes(member)
                                              ? current.filter((m) => m !== member)
                                              : [...current, member]
                                            updateAutoImportCandidate(
                                              candidate.id,
                                              'members',
                                              next
                                            )
                                          }}
                                        >
                                          {member}
                                        </button>
                                      )
                                    })}
                                  </div>
                                </div>
                              )}

                            <label className="auto-import-field full">
                              <span>
                                참고 사항
                              </span>
                              <textarea
                                value={
                                  candidate.details
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'details',
                                    e.target.value
                                  )
                                }
                              />
                            </label>

                            <label className="auto-import-field">
                              <span>
                                참고 링크 주소
                              </span>
                              <input
                                value={
                                  candidate.related_link
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'related_link',
                                    e.target.value
                                  )
                                }
                              />
                            </label>

                            <label className="auto-import-field">
                              <span>
                                링크 표시 문구
                              </span>
                              <input
                                value={
                                  candidate.related_link_text
                                }
                                onChange={(e) =>
                                  updateAutoImportCandidate(
                                    candidate.id,
                                    'related_link_text',
                                    e.target.value
                                  )
                                }
                              />
                            </label>
                          </div>

                          {(candidate.warning ||
                            candidate.confidence) && (
                            <p className="auto-import-warning">
                              {candidate.warning ||
                                'AI 분석 결과를 검토해주세요.'}
                              {candidate.confidence && (
                                <span className="auto-import-confidence">
                                  {' '}
                                  · 확신도:{' '}
                                  {candidate.confidence}
                                </span>
                              )}
                            </p>
                          )}
                        </div>
                      )
                    )}
                  </div>

                  {autoImportError && (
                    <p className="error-message">
                      {autoImportError}
                    </p>
                  )}

                  <div className="auto-import-footer">
                    <button
                      type="button"
                      className="auto-import-secondary-button"
                      onClick={() =>
                        setAutoImportStage('input')
                      }
                      disabled={
                        autoImportSaving
                      }
                    >
                      ← 다시 분석
                    </button>

                    <div className="auto-import-footer-actions">
                      <button
                        type="button"
                        className="auto-import-secondary-button"
                        onClick={closeAutoImport}
                        disabled={
                          autoImportSaving
                        }
                      >
                        취소
                      </button>

                      <button
                        type="button"
                        className="auto-import-primary-button"
                        onClick={
                          handleSaveAutoImport
                        }
                        disabled={
                          autoImportSaving
                        }
                      >
                        {autoImportSaving
                          ? '등록 중...'
                          : '선택한 일정 등록'}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

      {showAuthPrompt && (
        <div
          className="overlay"
          onClick={closeAuthPrompt}
        >
          <div
            className="bottom-sheet auth-sheet"
            onClick={(e) =>
              e.stopPropagation()
            }
          >
            <div className="sheet-handle" />
            <div className="sheet-header">
              <h2>
                {isSignupMode
                  ? '회원가입'
                  : '로그인'}
              </h2>
              <button
                type="button"
                className="close-button"
                onClick={closeAuthPrompt}
              >
                ×
              </button>
            </div>
            <p className="auth-prompt-text">
              일정은 로그인 없이 자유롭게 볼 수 있어요.<br />
              개인 메모나 요청사항을 이용하려면 로그인해주세요.
            </p>
            <form
              className="auth-form"
              onSubmit={
                isSignupMode
                  ? handleSignup
                  : handleLogin
              }
            >
              <input
                type="email"
                placeholder="이메일"
                value={email}
                onChange={(e) =>
                  setEmail(e.target.value)
                }
              />
              <input
                type="password"
                placeholder="비밀번호"
                value={password}
                onChange={(e) =>
                  setPassword(e.target.value)
                }
              />
              <button type="submit">
                {isSignupMode
                  ? '회원가입'
                  : '로그인'}
              </button>
              {loginError && (
                <p className="error-message">
                  {loginError}
                </p>
              )}
              {signupMessage && (
                <p className="success-message">
                  {signupMessage}
                </p>
              )}
              <button
                type="button"
                className="auth-switch-button"
                onClick={() => {
                  setIsSignupMode(
                    (prev) => !prev
                  )
                  setLoginError('')
                  setSignupMessage('')
                }}
              >
                {isSignupMode
                  ? '이미 계정이 있어요 → 로그인'
                  : '처음 오셨나요? → 회원가입'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* =========================
          일정 추가 / 수정
         ========================= */}
      {showForm &&
        isAdmin && (
          <div
            className="overlay"
            onClick={closeForm}
          >
            <div
              className="bottom-sheet schedule-form-sheet"
              onClick={(e) =>
                e.stopPropagation()
              }
            >
              <div className="sheet-handle" />

              <div className="sheet-header">
                <h2>
                  {editingSchedule || editingRecurringSchedule
                    ? '일정 수정'
                    : '일정 추가'}
                </h2>

                <button
                  className="close-button"
                  onClick={closeForm}
                >
                  ×
                </button>
              </div>

              <form
                className="schedule-form"
                onSubmit={
                  handleSaveSchedule
                }
              >
                {editingRecurringSchedule ? (
                  <>
                    <label>
                      정식 일정명 *
                      <input
                        name="title"
                        value={form.title}
                        onChange={handleFormChange}
                        placeholder="상세 화면에 표시할 일정명"
                        required
                      />
                    </label>
                    <label>
                      캘린더 노출명
                      <input
                        name="calendar_title"
                        value={form.calendar_title}
                        onChange={handleFormChange}
                        placeholder="비우면 정식 일정명이 표시됩니다"
                      />
                    </label>
                    <label>
                      참고 사항
                      <textarea
                        name="details"
                        value={form.details}
                        onChange={handleFormChange}
                        placeholder="참고 사항"
                        rows="3"
                      />
                    </label>
                  </>
                ) : (
                  <>
                <label>
                  제목 *
                  <input
                    name="title"
                    value={form.title}
                    onChange={
                      handleFormChange
                    }
                    placeholder="예: 중앙대학교 축제"
                  />
                </label>

                <label>
                  달력에 표시할 일정명
                  <input
                    name="calendar_title"
                    value={form.calendar_title}
                    onChange={handleFormChange}
                    placeholder="예: 중대 축제"
                  />
                  <small className="form-help">
                    비워두면 전체 제목이 달력에 표시됩니다. Agenda에서는 항상 전체 제목이 표시됩니다.
                  </small>
                </label>

                <label>
                  유형 *
                  <select
                    name="schedule_type"
                    value={
                      form.schedule_type
                    }
                    onChange={
                      handleFormChange
                    }
                  >
                    {TYPE_OPTIONS.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  시작 날짜 *
                  <input
                    type="date"
                    name="event_date"
                    value={
                      form.event_date
                    }
                    onChange={
                      handleFormChange
                    }
                  />
                </label>

                {form.schedule_type === '기념일' && (
                  <div className="recurrence-settings">
                    <label>
                      반복
                      <select name="recurrence_type" value={form.recurrence_type} onChange={handleFormChange}>
                        <option value="none">반복 안 함</option>
                        <option value="yearly">매년 반복</option>
                      </select>
                    </label>
                    {form.recurrence_type === 'yearly' && (
                      <>
                        <label>
                          달력 기준
                          <select name="recurrence_calendar" value={form.recurrence_calendar} onChange={handleFormChange}>
                            <option value="solar">양력</option>
                            <option value="lunar">음력</option>
                          </select>
                        </label>
                        <div className="recurrence-date-fields">
                          <label>
                            반복 월
                            <input type="number" name="recurrence_month" min="1" max="12" value={form.recurrence_month} onChange={handleFormChange} placeholder="월" required />
                          </label>
                          <label>
                            반복 일
                            <input type="number" name="recurrence_day" min="1" max={form.recurrence_calendar === 'lunar' ? '30' : '31'} value={form.recurrence_day} onChange={handleFormChange} placeholder="일" required />
                          </label>
                        </div>
                        <small className="form-help">반복 날짜는 위 시작 날짜와 별도로 설정돼. 음력 기념일은 음력 월·일을 입력해줘.</small>
                      </>
                    )}
                  </div>
                )}

                <label>
                  시작 시간
                  <input
                    type="time"
                    name="event_time"
                    value={
                      form.event_time
                    }
                    onChange={
                      handleFormChange
                    }
                  />
                </label>

                <label>
                  종료 날짜
                  <input
                    type="date"
                    name="end_date"
                    value={
                      form.end_date
                    }
                    min={
                      form.event_date ||
                      undefined
                    }
                    onChange={
                      handleFormChange
                    }
                  />
                </label>

                <label>
                  종료 시간
                  <input
                    type="time"
                    name="end_time"
                    value={
                      form.end_time
                    }
                    onChange={
                      handleFormChange
                    }
                  />
                </label>

                {!NON_PERFORMANCE_TYPES.includes(form.schedule_type) && (
                  <>
                    <label>
                      YB 무대 시간
                      <input
                        name="stage_time"
                        value={form.stage_time}
                        onChange={handleFormChange}
                        placeholder="예: 20:30 또는 20:30~21:20"
                      />
                    </label>

                    <label>
                      리허설 시간
                      <input
                        name="rehearsal_time"
                        value={form.rehearsal_time}
                        onChange={handleFormChange}
                        placeholder="예: 15:00"
                      />
                    </label>
                  </>
                )}

                {form.schedule_type !== '기념일' && form.schedule_type !== '예매일정' && (
                  <div className="form-member-field">
                      <div className="form-member-head">
                        <span>참가 멤버 (관람 기록 집계용)</span>
                        <button
                          type="button"
                          className="form-member-all-btn"
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              members:
                                Array.isArray(prev.members) && prev.members.length === YB_MEMBERS.length
                                  ? []
                                  : [...YB_MEMBERS],
                            }))
                          }
                        >
                          {Array.isArray(form.members) && form.members.length === YB_MEMBERS.length
                            ? '전체 해제'
                            : '완전체 선택'}
                        </button>
                      </div>
                      <div className="form-member-chips">
                        {YB_MEMBERS.map((member) => {
                          const selected = Array.isArray(form.members) && form.members.includes(member)
                          return (
                            <button
                              type="button"
                              key={member}
                              className={selected ? 'form-member-chip active' : 'form-member-chip'}
                              onClick={() =>
                                setForm((prev) => {
                                  const current = Array.isArray(prev.members) ? prev.members : []
                                  const next = current.includes(member)
                                    ? current.filter((m) => m !== member)
                                    : [...current, member]
                                  return { ...prev, members: next }
                                })
                              }
                            >
                              {member}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                )}

                <label className="form-full-row">
                  {normalizeScheduleType(form.schedule_type) === '방송/녹화'
                    ? '채널 / 방송사 (녹화·방청 시 장소)'
                    : '장소'}
                  <input
                    name="place"
                    value={form.place}
                    onChange={
                      handleFormChange
                    }
                    placeholder={
                      normalizeScheduleType(form.schedule_type) === '방송/녹화'
                        ? '예: SBS, MBC, KBS2 또는 녹화 장소'
                        : '장소'
                    }
                  />
                </label>

                <label className="form-full-row">
                  주소 / 지도 (선택)
                  <input
                    name="address"
                    value={form.address}
                    onChange={
                      handleFormChange
                    }
                    placeholder="비워두면 장소 이름으로 네이버 지도가 자동 연결됩니다"
                  />
                </label>

                <label className="form-full-row">
                  참고 사항
                  <textarea
                    name="details"
                    value={form.details}
                    onChange={
                      handleFormChange
                    }
                    placeholder="참고 사항"
                    rows="3"
                  />
                </label>

                <label className="form-full-row">
                  참고 링크 주소
                  <input
                    name="related_link"
                    value={
                      form.related_link
                    }
                    onChange={
                      handleFormChange
                    }
                    placeholder="https://www.instagram.com/..."
                  />
                </label>

                <label className="form-full-row">
                  링크 표시 문구
                  <input
                    name="related_link_text"
                    value={
                      form.related_link_text
                    }
                    onChange={
                      handleFormChange
                    }
                    placeholder="예: YB 공식 인스타그램"
                  />
                </label>

                  </>
                )}

                {formError && (
                  <p className="error-message">
                    {formError}
                  </p>
                )}

                <button
                  className="save-schedule-button"
                  type="submit"
                  disabled={saving}
                >
                  {saving
                    ? '저장 중...'
                    : editingSchedule || editingRecurringSchedule
                      ? '수정 저장'
                      : '일정 저장'}
                </button>
              </form>
            </div>
          </div>
        )}

      {/* =========================
          요청사항 작성 / 수정
         ========================= */}
      {showRequestForm &&
        session && (
          <div
            className="overlay"
            onClick={
              closeRequestForm
            }
          >
            <div
              className="bottom-sheet request-form-sheet"
              onClick={(e) =>
                e.stopPropagation()
              }
            >
              <div className="sheet-handle" />

              <div className="sheet-header">
                <h2>
                  {editingRequest
                    ? '요청사항 수정'
                    : '요청사항'}
                </h2>

                <button
                  className="close-button"
                  onClick={
                    closeRequestForm
                  }
                >
                  ×
                </button>
              </div>

              <form
                className="schedule-form"
                onSubmit={
                  handleSubmitRequest
                }
              >
                <label>
                  요청 유형 *
                  <select
                    name="request_type"
                    value={
                      requestForm.request_type
                    }
                    onChange={
                      handleRequestFormChange
                    }
                  >
                    <option value="일정 추가">
                      일정 추가
                    </option>

                    <option value="일정 수정">
                      일정 수정
                    </option>

                    <option value="개선사항">
                      개선사항
                    </option>
                  </select>
                </label>

                <label>
                  제목 *
                  <input
                    name="title"
                    value={
                      requestForm.title
                    }
                    onChange={
                      handleRequestFormChange
                    }
                    placeholder="예: 10월 일정 추가 요청"
                  />
                </label>

                <label>
                  요청 내용 *
                  <textarea
                    name="details"
                    value={
                      requestForm.details
                    }
                    onChange={
                      handleRequestFormChange
                    }
                    placeholder="추가하거나 수정했으면 하는 내용을 적어주세요."
                    rows="5"
                  />
                </label>

                <p className="request-user-info">
                  요청자:{' '}
                  {session.user.email}
                </p>

                {requestError && (
                  <p className="error-message">
                    {requestError}
                  </p>
                )}

                <button
                  className="save-schedule-button"
                  type="submit"
                  disabled={
                    requestSaving
                  }
                >
                  {requestSaving
                    ? '저장 중...'
                    : editingRequest
                      ? '수정 저장'
                      : '요청사항 등록'}
                </button>
              </form>
            </div>
          </div>
        )}

        {showManualInfoModal && selectedSchedule && (
          <div className="overlay" style={{ zIndex: 1300 }} onClick={closeManualInfoModal}>
            <div className="sheet auto-import-sheet" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
              <div className="sheet-header">
                <div>
                  <span className="sheet-eyebrow">INSTAGRAM / NOTICE IMPORT</span>
                  <h2>공지 텍스트·이미지 안내 추가</h2>
                </div>
                <button type="button" className="close-button" onClick={closeManualInfoModal} aria-label="닫기">×</button>
              </div>
              <p className="auto-import-intro">
                인스타그램 공지 본문을 붙여넣거나 카드뉴스 이미지를 올리면 카테고리별로 자동 정리해 <strong>{selectedSchedule.title}</strong> 상세 탭에 등록합니다.
              </p>

              <div className="auto-import-mode-tabs" style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <button
                  type="button"
                  className={manualInfoMode === 'text' ? 'archive-tab active' : 'archive-tab'}
                  onClick={() => { setManualInfoMode('text'); setManualInfoError('') }}
                >
                  공지 텍스트 붙여넣기
                </button>
                <button
                  type="button"
                  className={manualInfoMode === 'image' ? 'archive-tab active' : 'archive-tab'}
                  onClick={() => { setManualInfoMode('image'); setManualInfoError('') }}
                >
                  카드뉴스 이미지 업로드
                </button>
              </div>

              <label style={{ display: 'block', marginBottom: 10, fontSize: 12, color: '#bbb' }}>
                원문/인스타 링크 (선택)
                <input
                  type="url"
                  value={manualInfoSourceUrl}
                  onChange={(e) => setManualInfoSourceUrl(e.target.value)}
                  placeholder="https://www.instagram.com/p/..."
                  style={{ width: '100%', marginTop: 5, boxSizing: 'border-box', padding: '8px 10px', borderRadius: 8, border: '1px solid #353535', background: '#111', color: '#fff' }}
                />
              </label>

              {manualInfoMode === 'text' ? (
                <textarea
                  className="auto-import-textarea"
                  rows={7}
                  value={manualInfoText}
                  onChange={(e) => setManualInfoText(e.target.value)}
                  placeholder={`인스타그램 공지 본문이나 안내 문구를 그대로 붙여넣어 주세요.\n\n예:\n[예매 안내]\n예매 오픈: 10월 1일 14:00\n...\n\n[셔틀/주차 안내]\n...`}
                />
              ) : (
                <div style={{ marginBottom: 12 }}>
                  <input
                    ref={manualInfoFileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    style={{ display: 'none' }}
                    onChange={handleManualInfoImageChange}
                  />
                  <button
                    type="button"
                    className="auto-import-secondary-button"
                    onClick={() => manualInfoFileRef.current?.click()}
                  >
                    공지 이미지 선택 (최대 6장)
                  </button>
                  {manualInfoImages.length > 0 && (
                    <p style={{ margin: '8px 0 0', fontSize: 12, color: '#ccc' }}>
                      선택된 이미지 {manualInfoImages.length}장: {manualInfoImages.map((img) => img.name).join(', ')}
                    </p>
                  )}
                </div>
              )}

              {manualInfoError && (
                <p className="error-message" style={{ marginTop: 8 }}>{manualInfoError}</p>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
                <button
                  type="button"
                  className="auto-import-primary-button"
                  onClick={handleExtractManualInfo}
                  disabled={manualInfoLoading}
                >
                  {manualInfoLoading ? '분석 중…' : '카테고리별 추출 미리보기'}
                </button>
              </div>

              {manualInfoCandidates.length > 0 && (
                <div style={{ marginTop: 16, borderTop: '1px solid #2b2b2b', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <strong style={{ fontSize: 13 }}>추출된 안내 항목 ({manualInfoCandidates.length}건)</strong>
                  {manualInfoCandidates.map((item) => (
                    <div key={item.id} style={{ border: '1px solid #303030', borderRadius: 10, padding: 10, background: '#141414', display: 'grid', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <input
                          type="checkbox"
                          checked={item.checked}
                          onChange={(e) =>
                            setManualInfoCandidates((prev) =>
                              prev.map((c) => (c.id === item.id ? { ...c, checked: e.target.checked } : c))
                            )
                          }
                        />
                        <select
                          value={item.category}
                          onChange={(e) =>
                            setManualInfoCandidates((prev) =>
                              prev.map((c) => (c.id === item.id ? { ...c, category: e.target.value } : c))
                            )
                          }
                          style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid #444', background: '#1b1b1b', color: '#fff', fontSize: 12 }}
                        >
                          {['예매', '주차', '교통', '셔틀', '입장', '취소/변경', '기타'].map((cat) => (
                            <option key={cat} value={cat}>{cat}</option>
                          ))}
                        </select>
                        <input
                          value={item.title}
                          onChange={(e) =>
                            setManualInfoCandidates((prev) =>
                              prev.map((c) => (c.id === item.id ? { ...c, title: e.target.value } : c))
                            )
                          }
                          style={{ flex: 1, padding: '5px 8px', borderRadius: 6, border: '1px solid #444', background: '#1b1b1b', color: '#fff', fontSize: 12 }}
                        />
                      </div>
                      <textarea
                        rows={3}
                        value={item.content}
                        onChange={(e) =>
                          setManualInfoCandidates((prev) =>
                            prev.map((c) => (c.id === item.id ? { ...c, content: e.target.value } : c))
                          )
                        }
                        style={{ width: '100%', boxSizing: 'border-box', padding: '7px 9px', borderRadius: 6, border: '1px solid #383838', background: '#101010', color: '#ddd', fontSize: 12, fontFamily: 'inherit', resize: 'vertical' }}
                      />
                    </div>
                  ))}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
                    <button type="button" className="cancel-button" onClick={closeManualInfoModal}>취소</button>
                    <button
                      type="button"
                      className="save-schedule-button"
                      style={{ width: 'auto', padding: '0 16px' }}
                      disabled={manualInfoSaving}
                      onClick={handleSaveManualInfo}
                    >
                      {manualInfoSaving ? '등록 중…' : '선택 항목 바로 등록'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {isAdmin && editingSetlistSchedule && page !== 'archive' && (
          <div className="overlay" style={{ zIndex: 1300 }} onClick={() => setEditingSetlistSchedule(null)}>
            <div className="sheet auto-import-sheet" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
              <div className="sheet-header">
                <div>
                  <span className="sheet-eyebrow">SETLIST</span>
                  <h2>셋리스트 등록 · 수정</h2>
                </div>
                <button type="button" className="close-button" onClick={() => setEditingSetlistSchedule(null)} aria-label="닫기">×</button>
              </div>
              <p style={{ margin: '0 0 12px', fontSize: 13, color: '#bbb' }}>
                {formatDateText(editingSetlistSchedule.event_date)} · {editingSetlistSchedule.title}
              </p>
              <form onSubmit={handleSaveSetlistOnly} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <textarea
                  value={setlistDraft}
                  onChange={(e) => setSetlistDraft(e.target.value)}
                  rows={8}
                  placeholder="곡 목록 또는 인스타 공지 본문을 그대로 붙여넣어 주세요"
                  style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 9, border: '1px solid #353535', background: '#0c0c0c', color: '#fff', fontSize: 13, lineHeight: 1.55, fontFamily: 'inherit', resize: 'vertical' }}
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="archive-card-btn"
                    onClick={() => {
                      const extracted = extractSetlistFromPostText(setlistDraft)
                      if (extracted.length) setSetlistDraft(extracted.join('\n'))
                    }}
                  >
                    ✨ 인스타 본문에서 곡만 추출
                  </button>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="cancel-button" onClick={() => setEditingSetlistSchedule(null)}>
                      취소
                    </button>
                    <button type="submit" className="save-schedule-button" style={{ width: 'auto', margin: 0, padding: '0 16px' }} disabled={setlistSaving}>
                      {setlistSaving ? '저장 중…' : '셋리스트 저장'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        )}

        {showYearRecapModal && session?.user && (() => {
          const now = new Date()
          const m = now.getMonth() + 1
          const targetRecapYear = m === 1 ? String(now.getFullYear() - 1) : String(now.getFullYear())
          const todayIso = getLocalTodayIso()
          const yearAttended = schedules.filter(
            (s) =>
              isAttendanceEligibleSchedule(s) &&
              attendanceStatuses[s.id] === '참석' &&
              (s.event_date || '').startsWith(targetRecapYear) &&
              (s.end_date || s.event_date || '') <= todayIso
          )
          const fullBand = yearAttended.filter(
            (s) => Array.isArray(s.members) && YB_MEMBERS.every((mem) => s.members.includes(mem))
          ).length
          const typeMap = {}
          yearAttended.forEach((s) => {
            const t = s.schedule_type || '기타'
            typeMap[t] = (typeMap[t] || 0) + 1
          })
          const topType = Object.entries(typeMap).sort((a, b) => b[1] - a[1])[0]
          const songMap = new Map()
          yearAttended.forEach((s) => {
            const songs = parseSetlistLines(s.setlist)
            const seen = new Set()
            songs.forEach((song) => {
              const key = song.replace(/\s+/g, '').toLowerCase()
              if (!key || seen.has(key)) return
              seen.add(key)
              const cur = songMap.get(key)
              if (cur) cur.count += 1
              else songMap.set(key, { title: song, count: 1 })
            })
          })
          const topSongs = [...songMap.values()]
            .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title, 'ko'))
            .slice(0, 3)

          return (
            <div className="overlay" style={{ zIndex: 1300, padding: 16 }} onClick={() => setShowYearRecapModal(false)}>
              <div
                className="bottom-sheet"
                style={{
                  width: 'min(440px, 100%)',
                  maxWidth: 440,
                  maxHeight: '88dvh',
                  overflowY: 'auto',
                  boxSizing: 'border-box',
                  padding: '24px 22px 20px',
                  borderRadius: 18,
                  background: 'radial-gradient(circle at 80% 10%, rgba(123, 32, 45, 0.35) 0%, rgba(123, 32, 45, 0) 55%), #121212',
                  border: '1px solid #5c202a',
                  boxShadow: '0 22px 54px rgba(0, 0, 0, 0.55)',
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="sheet-header" style={{ marginBottom: 16 }}>
                  <div>
                    <span className="sheet-eyebrow" style={{ display: 'block', fontSize: 11, fontWeight: 800, color: '#ea8e9c', letterSpacing: '0.6px', marginBottom: 4 }}>YB YEAR-END RECAP</span>
                    <h2 style={{ margin: 0, fontSize: 20, color: '#fff' }}>{targetRecapYear} 나의 YB 연말 리캡</h2>
                  </div>
                  <button type="button" className="close-button" onClick={() => setShowYearRecapModal(false)} aria-label="닫기">×</button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 6 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div style={{ padding: 14, borderRadius: 12, background: '#151515', border: '1px solid #2b2b2b' }}>
                      <div style={{ fontSize: 11.5, color: '#999', marginBottom: 4 }}>참석한 YB 일정</div>
                      <strong style={{ fontSize: 26, color: '#fff' }}>{yearAttended.length}회</strong>
                    </div>
                    <div style={{ padding: 14, borderRadius: 12, background: 'rgba(123, 32, 45, 0.16)', border: '1px solid #5c202a' }}>
                      <div style={{ fontSize: 11.5, color: '#ea8e9c', marginBottom: 4 }}>YB 완전체 만남</div>
                      <strong style={{ fontSize: 26, color: '#fff' }}>{fullBand}회</strong>
                    </div>
                  </div>

                  <div style={{ padding: 14, borderRadius: 12, background: '#151515', border: '1px solid #2b2b2b' }}>
                    <div style={{ fontSize: 11.5, color: '#999', marginBottom: 4 }}>가장 많이 함께한 유형</div>
                    <strong style={{ fontSize: 17, color: '#fff' }}>
                      {topType ? `${topType[0]} (${topType[1]}회)` : '기록 없음'}
                    </strong>
                  </div>

                  <div style={{ padding: 14, borderRadius: 12, background: '#151515', border: '1px solid #2b2b2b' }}>
                    <div style={{ fontSize: 11.5, color: '#999', marginBottom: 8 }}>올해 가장 많이 들은 곡 TOP 3</div>
                    {topSongs.length === 0 ? (
                      <div style={{ fontSize: 12.5, color: '#888' }}>참석한 공연에 셋리스트가 등록되면 집계됩니다.</div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {topSongs.map((song, idx) => (
                          <div key={song.title} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5, color: '#eee' }}>
                            <span><strong style={{ color: '#ea8e9c', marginRight: 6 }}>{idx + 1}위</strong> {song.title}</span>
                            <strong style={{ color: '#fff' }}>{song.count}회</strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  className="important-notice-confirm"
                  style={{ marginTop: 16 }}
                  onClick={() => setShowYearRecapModal(false)}
                >
                  닫기
                </button>
              </div>
            </div>
          )
        })()}

        {showImportantNotice && importantNotice && (
          <div className="important-notice-overlay" onClick={closeImportantNotice}>
            <div
              className="important-notice-modal"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="important-notice-header">
                <div className="important-notice-label">중요 공지</div>
                <button
                  type="button"
                  className="important-notice-close"
                  onClick={closeImportantNotice}
                  aria-label="공지 닫기"
                >
                  ×
                </button>
              </div>
              <div className="important-notice-body">
                <h2>{importantNotice.title}</h2>
                {importantNotice.image_url && (
                  <img className="important-notice-image" src={importantNotice.image_url} alt="공지 이미지" />
                )}
                <p>{importantNotice.content}</p>
              </div>
              {(() => {
                const isPollNotice = /(?:어워즈|YBEEZ\s*설문|투표\s*기간)/i.test(
                  `${importantNotice.title || ''} ${importantNotice.content || ''}`
                )
                return (
                  <div className="important-notice-actions">
                    {isPollNotice && (
                      <button
                        type="button"
                        className="important-notice-confirm"
                        style={{ flex: '1.6 1 0' }}
                        onClick={() => {
                          closeImportantNotice()
                          setFocusedArchiveScheduleId(null)
                          setPage('archive')
                          setArchiveTab('poll')
                        }}
                      >
                        🏆 투표하러 가기
                      </button>
                    )}
                    <button
                      type="button"
                      className={isPollNotice ? 'important-notice-confirm secondary' : 'important-notice-confirm'}
                      onClick={closeImportantNotice}
                    >
                      {isPollNotice ? '닫기' : '확인'}
                    </button>
                  </div>
                )
              })()}
            </div>
          </div>
        )}

        <Analytics />
    </div>
  )
}

export default App
