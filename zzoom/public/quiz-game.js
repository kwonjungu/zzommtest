// 퀴즈 미니 게임 다리(설계서 7-6 5항, D-Q01-5). 게임은 격리 iframe(sandbox="allow-scripts", 출처 없음)에서 돌고,
// 수업 앱은 postMessage 로 진행 신호 세 가지(step, pause, resume)만 준다. 문제와 정답은 게임에 주지 않는다.
//
// 쓰는 법:
//   import { mountGame } from './quiz-game.js';
//   const game = mountGame(el, { onMoves: n => ..., onLevel: n => ... });
//   game.stepFor(result);   // 서버 채점 결과로만 움직임을 준다(아래 규칙)
//   game.pause(); game.resume(); game.destroy();
//
// 정오가 새지 않게(T02 D-T02-5): 실시간 퀴즈는 마감 전 응답에 정오가 없다. 그래서 게임 움직임도
//   각자 풀기: 답 응답 {correct:true} 일 때만, 실시간: 문항 마감 뒤 공개된 내 결과({revealed:true, ok:true})일 때만 준다.
//   그 밖의 값(마감 전 실시간 접수 {accepted:true})으로는 절대 움직이지 않는다.

const GAMES = { astray: '/games/astray/index.html' };
const ALLOWED_OUT = new Set(['ready', 'moves', 'level']);

export function mountGame(el, { name = 'astray', onReady, onMoves, onLevel } = {}) {
    const src = GAMES[name];
    if (!src) throw new Error('없는 게임: ' + name);
    const frame = document.createElement('iframe');
    // allow-same-origin 은 주지 않는다: 같은 출처가 되면 게임 안 스크립트가 수업 앱 저장소와 출입증에 닿을 수 있다
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('title', '3D 미로 게임');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.style.cssText = 'width:100%;height:100%;border:0;display:block;border-radius:18px;';
    frame.src = `${src}?host=${encodeURIComponent(location.origin)}`;
    el.appendChild(frame);

    let ready = false;
    const queue = [];
    const send = msg => {
        if (!frame.contentWindow) return;
        if (!ready) { queue.push(msg); return; }
        // 게임 문서는 출처가 없어(opaque) 정확한 targetOrigin 을 줄 수 없다. 보내는 값은 진행 신호뿐이라 비밀이 없다
        frame.contentWindow.postMessage(msg, '*');
    };
    const onMessage = ev => {
        // 우리 iframe 창에서, 출처 없는('null') 문서가 보낸 것만 받는다
        if (ev.source !== frame.contentWindow || ev.origin !== 'null') return;
        const d = ev.data;
        if (!d || typeof d !== 'object' || !ALLOWED_OUT.has(d.type)) return;
        if (d.type === 'ready') {
            ready = true;
            while (queue.length) frame.contentWindow.postMessage(queue.shift(), '*');
            onReady && onReady();
        } else if (d.type === 'moves' && Number.isFinite(d.left)) onMoves && onMoves(d.left);
        else if (d.type === 'level' && Number.isFinite(d.level)) onLevel && onLevel(d.level);
    };
    window.addEventListener('message', onMessage);

    const stepFor = result => {
        if (!result || typeof result !== 'object') return false;
        const selfGraded = result.correct === true && !('revealed' in result);
        const liveRevealed = result.revealed === true && result.ok === true;
        if (!selfGraded && !liveRevealed) return false;
        send({ type: 'step' });
        return true;
    };
    return {
        stepFor,
        pause: () => send({ type: 'pause' }),
        resume: () => send({ type: 'resume' }),
        destroy: () => { window.removeEventListener('message', onMessage); frame.remove(); }
    };
}
