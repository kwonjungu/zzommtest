'use strict';
// 가짜 Upstage(Solar 와 Document OCR). 흉내 서버를 UPSTAGE_BASE_URL=http://127.0.0.1:<포트> 로 띄우면
// 서버 코드(개인정보 가리기, 문제 검사, 다시 풀기, 횟수 상한)를 진짜 길 그대로 지나며 시험할 수 있다. 외부로 나가지 않는다.
// 받은 요청은 모두 기록한다: GET /log (시험이 무엇이 나갔는지 확인), POST /log/clear
// 사용: node scripts/fake-solar.js 3499
const http = require('node:http');
const port = Number(process.argv[2] || 3499);
const log = [];
const OCR_TEXT = '식물의 한살이\n씨가 싹 트려면 물과 알맞은 온도가 필요합니다.\n싹이 튼 뒤 잘 자라려면 햇빛도 필요합니다.\n강낭콩은 한 해 안에 한살이를 마치는 한해살이 식물입니다.';

const sentences = text => String(text).split(/(?<=[.!?。])\s+|\n+/).map(s => s.trim()).filter(s => s.replace(/\s/g, '').length >= 10).slice(0, 15);
const sourceOf = messages => { const m = messages.find(x => x.role === 'user' && x.content.startsWith('수업 자료:')); return m ? m.content.replace(/^수업 자료:\n"""\n/, '').replace(/\n"""$/, '') : ''; };
function items(text, kinds) {
    return sentences(text).map((s, i) => {
        const kind = kinds[i % kinds.length] || 'ox';
        const base = { question: '', choices: null, answer: null, pairs: null, explain: '자료에 이렇게 나와요.', evidence: s, level: i < 3 ? '쉬움' : '보통', everyday: false };
        if (kind === 'mc4') return { ...base, kind, question: `다음 가운데 자료에 나온 말은 무엇일까요? (${i + 1})`, choices: [s.slice(0, 18), '바람', '구름', '모래'], answer: s.slice(0, 18) };
        if (kind === 'short') return { ...base, kind, question: `빈칸에 알맞은 말은? ${s.slice(0, 20)}…`, answer: s.split(/\s+/)[0] };
        if (kind === 'pair') return { ...base, kind, question: '낱말과 뜻', pairs: [{ term: '가', meaning: s.slice(0, 20) }, { term: '나', meaning: '둘째 뜻' }, { term: '다', meaning: '셋째 뜻' }] };
        return { ...base, kind: 'ox', question: s, answer: 'O' };
    });
}
function reply(body) {
    const name = body.response_format?.json_schema?.name, msgs = body.messages || [], text = sourceOf(msgs);
    if (name === 'quiz_ask') {
        const turns = msgs.filter(m => m.role === 'user').reduce((n, m) => n + (m.content.match(/선생님 답:/g) || []).length, 0);   // 나눈 말은 user 메시지 하나에 모여 온다(R4-07)
        return turns ? { say: '좋아요, 이제 만들어 볼게요.', chips: [], ready: true, count: 5, kinds: ['mc4', 'ox'], level: '고르게' }
            : { say: `${sentences(text)[0]?.slice(0, 12) || '이'} 자료네요! 언제 쓸 퀴즈인가요?`, chips: ['수업 마무리', '단원 평가'], ready: false, count: 10, kinds: ['mc4', 'ox', 'short'], level: '고르게' };
    }
    if (name === 'quiz_check') {
        const q = msgs.at(-1).content.split('\n'), out = [];
        for (let i = 0; i < q.length; i++) {
            const m = /^(\d+)\. \[(.+?)\]/.exec(q[i]); if (!m) continue;
            const ans = m[2] === 'O 또는 X' ? 'O' : m[2] === '보기 고르기' ? (q[i + 1] || '').replace(/^\s*-\s*/, '') : q[i].split('? ')[1]?.split(/\s+/)[0] || '';
            out.push({ no: Number(m[1]), answer: ans, sure: true });
        }
        return { answers: out };
    }
    if (name === 'quiz_revise') { const s = sentences(text)[0] || ''; return { say: '1번을 바꿨어요.', remove: [], change: s ? [{ no: 1, item: { kind: 'ox', question: s + '(고침)', choices: null, answer: 'O', pairs: null, explain: '고쳤어요.', evidence: s, level: '쉬움', everyday: false } }] : [], add: [] }; }
    const kinds = (/쓸 종류: (.+)/.exec(msgs[0]?.content || '')?.[1] || '').split(', ').map(k => ({ 사지선다: 'mc4', OX: 'ox', '짧은 답': 'short' })[k] || (k.startsWith('낱말') ? 'pair' : '')).filter(Boolean);
    return { items: items(text, kinds.length ? kinds : ['ox']) };
}
http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
        const buf = Buffer.concat(chunks);
        const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
        if (req.url === '/log') return send(200, log);
        if (req.url === '/log/clear') { log.length = 0; return send(200, {}); }
        if (req.url.endsWith('/document-digitization')) {
            const blank = buf.length < 60000;   // 흰 쪽은 아주 작게 눌린다: 진짜 OCR 처럼 빈 글을 준다
            log.push({ kind: 'ocr', blank, bytes: buf.length, auth: !!req.headers.authorization, image: /image\/(jpeg|png|webp)/.test(buf.toString('latin1', 0, 2000)) });
            return send(200, { apiVersion: '1.1', confidence: blank ? 0 : 0.97, pages: [{ text: blank ? '' : OCR_TEXT }], text: blank ? '' : OCR_TEXT, stored: false });
        }
        if (req.url.endsWith('/chat/completions')) {
            const body = JSON.parse(buf.toString() || '{}');
            log.push({ kind: 'chat', name: body.response_format?.json_schema?.name, sent: JSON.stringify(body.messages) });
            return send(200, { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(body)) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
        }
        send(404, { error: { code: 'not_found' } });
    });
}).listen(port, '127.0.0.1', () => console.log('가짜 Upstage', port));
