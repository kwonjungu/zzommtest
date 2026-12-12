// 좌석표(교사 화면)와 접속 신호(학생 화면) — 설계서 7-4, 11-1.
// 좌석표 상태는 색 하나에 기대지 않는다: 접속 중은 그대로, 잠시 끊김은 옅게와 점선, 나감은 회색 바탕에 번호만.
// 살필 학생(화면 이탈, 다른 쪽, 손들기)만 붉은 점(#E5484D) 하나와 짧은 글. 그림자 없음.

export const HEARTBEAT_MS = 60000;   // 60초 주기(쭘과 같음)
export const STALE_MS = 90000;       // 90초 넘게 소식 없으면 끊김
export const VIS_BATCH_MS = 5000;    // 이탈과 복귀는 5초 묶어 마지막 상태만
export const MIN_GAP_MS = 10000;     // 서버 분당 6번 상한을 넘지 않게 보내기 사이 최소 간격

// ---- 순수 계산: 구독 결과 → 칸마다 상태 ----
// seats: 학생 칸 수, people: {no: doc}, hands: [{no, at}], nicks: {no: 별명}, teacherPage: 교사가 보는 쪽(없으면 null)
export function seatStates({ seats, people = {}, hands = [], nicks = {}, teacherPage = null, now = Date.now() }) {
  const handOrder = [...hands].sort((a, b) => a.at - b.at).map(h => h.no);
  const out = [];
  for (let no = 1; no <= seats; no++) {
    const p = people[no] || people[String(no)] || null;
    let conn = 'never';
    if (p) {
      if (p.left) conn = 'left';
      else if (now - (p.seenAt || 0) <= STALE_MS) conn = 'online';
      else conn = 'stale';
    }
    const alerts = [];
    if (conn === 'online' && p.hidden) alerts.push('이탈');
    if (conn === 'online' && teacherPage !== null && Number.isInteger(p.page) && p.page !== teacherPage) alerts.push('다른 쪽');
    const handIdx = handOrder.indexOf(no);
    if (handIdx >= 0) alerts.push(`손 ${handIdx + 1}`);
    out.push({ no, nick: nicks[no] || nicks[String(no)] || '', conn, alerts, hand: handIdx >= 0 ? handIdx + 1 : 0 });
  }
  return out;
}

// 화면 위 요약(접속자 수는 화면이 센다, 설계 8장)
export function seatSummary(states) {
  const c = { online: 0, stale: 0, left: 0, never: 0, alerts: 0, hands: 0 };
  for (const s of states) { c[s.conn]++; if (s.alerts.length) c.alerts++; if (s.hand) c.hands++; }
  c.absent = states.filter(s => s.conn === 'never' || s.conn === 'left').map(s => s.no);
  return c;
}

// ---- 그리기: 순수 문자열(시험 가능) + DOM 붙이기 ----
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const CONN_LABEL = { online: '접속', stale: '잠시 끊김', left: '나감', never: '안 들어옴' };

export function seatsHtml(states) {
  const cells = states.map(s => {
    const alert = s.alerts.length ? `<span class="seat-dot" aria-hidden="true"></span><span class="seat-alert">${esc(s.alerts.join(', '))}</span>` : '';
    const label = `${s.no}번 ${s.nick ? esc(s.nick) + ' ' : ''}${CONN_LABEL[s.conn]}${s.alerts.length ? ', ' + esc(s.alerts.join(', ')) : ''}`;
    return `<button type="button" class="seat seat--${s.conn}${s.alerts.length ? ' seat--alert' : ''}" data-no="${s.no}" aria-label="${label}">`
      + `<span class="seat-no">${s.no}</span>`
      + (s.conn === 'left' || s.conn === 'never' ? '' : `<span class="seat-nick">${esc(s.nick)}</span>`)
      + alert + `</button>`;
  }).join('');
  return `<div class="seats" role="list">${cells}</div>`;
}

export const SEATS_CSS = `
.seats{display:grid;grid-template-columns:repeat(auto-fill,minmax(76px,1fr));gap:8px}
.seat{position:relative;min-height:64px;padding:8px;border:1px solid #e0e0e0;border-radius:18px;background:#fff;color:#1d1d1f;
  font:400 14px/1.3 Pretendard,system-ui,sans-serif;text-align:left;display:flex;flex-direction:column;gap:2px;box-shadow:none;cursor:pointer}
.seat:active{transform:scale(.95)}
.seat-no{font-weight:600;font-size:17px}
.seat-nick{color:#333;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seat--stale{opacity:.55;border-style:dashed}
.seat--left,.seat--never{background:#f5f5f7;color:#7a7a7a;border-color:#f0f0f0}
.seat-dot{position:absolute;top:8px;right:8px;width:10px;height:10px;border-radius:50%;background:#E5484D}
.seat-alert{font-size:12px;color:#1d1d1f;font-weight:600}
`;

export function renderSeats(container, input) {
  const states = seatStates(input);
  container.innerHTML = seatsHtml(states);
  return { states, summary: seatSummary(states) };
}

// ---- 학생 화면: 접속 신호 ----
// send(body) → Promise (헤더 붙여 POST), beaconUrl: heartbeat 주소, pass: 출입증(sendBeacon 은 헤더가 없어 본문에 싣는다)
// getPage() → 지금 쪽 번호
export function startHeartbeat({ send, beaconUrl, pass, getPage = () => null, doc = globalThis.document, win = globalThis.window,
  nav = globalThis.navigator, setT = setTimeout, clearT = clearTimeout, setI = setInterval, clearI = clearInterval, now = Date.now }) {
  let last = -Infinity, inFlight = false, visTimer = 0, stopped = false;
  const hidden = () => doc?.visibilityState === 'hidden';
  const beat = async () => {
    if (stopped || inFlight) return;
    if (now() - last < MIN_GAP_MS) {               // 너무 잦으면 다음 틈에 한 번만
      if (!visTimer) visTimer = setT(() => { visTimer = 0; beat(); }, MIN_GAP_MS - (now() - last));
      return;
    }
    inFlight = true; last = now();
    try { await send({ page: getPage(), hidden: hidden() }); } catch { /* 다음 주기에 다시 */ } finally { inFlight = false; }
  };
  const onVis = () => {                            // 이탈과 복귀를 5초 묶어 마지막 상태만
    if (visTimer) clearT(visTimer);
    visTimer = setT(() => { visTimer = 0; beat(); }, VIS_BATCH_MS);
  };
  const onHide = () => leave();
  function leave() {
    try {
      const body = JSON.stringify({ pass, leaving: true });
      if (nav?.sendBeacon) nav.sendBeacon(beaconUrl, new Blob([body], { type: 'application/json' }));
    } catch { /* 최선 노력 */ }
  }
  doc?.addEventListener?.('visibilitychange', onVis);
  win?.addEventListener?.('pagehide', onHide);
  const iv = setI(beat, HEARTBEAT_MS);
  beat();
  return {
    beat, leave,
    stop() {
      stopped = true; clearI(iv); if (visTimer) clearT(visTimer);
      doc?.removeEventListener?.('visibilitychange', onVis); win?.removeEventListener?.('pagehide', onHide);
    }
  };
}
