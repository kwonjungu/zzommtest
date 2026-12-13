// 학생: 지금 선생님이 띄운 질문에 그 자리에서 답하기(초기 앱, MVP-CONTRACT E 줄). 문항 그리기와 답 보내기는 polls.js 를 쓴다.
//   mountQuestion(el, { lid, pid, api }) → { destroy() }
// 문항 문서는 낸 뒤에만 학생이 읽을 수 있는 polls/{pid} 에 생긴다. 공개 전에는 집계가 없다.
import { mountStudentPoll } from './polls.js';

export function mountQuestion(el, { lid, pid, api }) {
  let part = null, off = null, gone = false;
  const wait = document.createElement('p');
  wait.className = 'muted'; wait.textContent = '질문을 불러오는 중…';
  el.replaceChildren(wait);
  const ctx = { lid, call: api.studentCall };
  api.watchDoc(`class_lessons/${lid}/polls/${pid}`, d => {
    if (gone || !d) return;
    if (!part) {
      el.replaceChildren(); part = mountStudentPoll(el, ctx, pid, d);
      const title = el.querySelector('.poll-q');
      if (title) { title.setAttribute('tabindex', '-1'); title.focus({ preventScroll: true }); }
    } else part.update(d);
  }, () => { if (!gone && !part) wait.textContent = '질문을 불러오지 못했어요. 선생님 화면을 봐 주세요.'; })
    .then(f => { if (gone) f?.(); else off = f; })
    .catch(() => { if (!gone) wait.textContent = '질문을 불러오지 못했어요. 선생님 화면을 봐 주세요.'; });
  return { destroy() { gone = true; try { off?.(); } catch { /* 무시 */ } part?.destroy?.(); el.replaceChildren(); } };
}
