'use strict';
// 2단계 권한 시험(어드바이저 T02 C-T02-7): 과제(subs/{sid}), 투표(polls), 퀴즈(quizzes, runs, students, quiz/live)의
// Firestore 규칙 읽기 차단을 **로컬 Firestore 에뮬레이터**로 검증한다. 운영 프로젝트나 운영 Rules API 에는 붙지 않는다.
//
// - 규칙: rules/firestore.class.rules(class_ 블록)를 그대로 읽어 standalone 규칙 파일로 감싼다. 규칙 파일은 고치지 않는다.
// - 프로젝트 id 는 demo-zzoom-class(데모 id 라 에뮬레이터가 실제 프로젝트에 닿지 않는다).
// - 자료 넣기: 에뮬레이터 관리자 토큰(Bearer owner)으로 REST 쓰기. 학생과 교사: 서명 없는(alg none) 맞춤 토큰 모양 JWT.
// - firebase-tools 또는 Java 가 없거나 에뮬레이터가 뜨지 않으면 시험 전체를 건너뛴다(까닭 출력).
//   직접 실행: node --test tests/phase2-rules.test.js   (firebase-tools 14 이상, Java 21 필요)
//   건너뛰기 강제: SKIP_EMULATOR=1
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn, execSync } = require('child_process');

const PROJECT = 'demo-zzoom-class';
const RULES_SRC = path.join(__dirname, '..', 'rules', 'firestore.class.rules');

function which(cmd) {
    try { execSync(process.platform === 'win32' ? `where ${cmd}` : `command -v ${cmd}`, { stdio: 'ignore' }); return true; }
    catch { return false; }
}
function freePort() {
    return new Promise((res, rej) => {
        const s = net.createServer();
        s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
        s.on('error', rej);
    });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

let skipReason = '';
if (process.env.SKIP_EMULATOR === '1') skipReason = 'SKIP_EMULATOR=1';
else if (!which('firebase')) skipReason = 'firebase-tools 가 없음(npm i -g firebase-tools)';
else if (!which('java')) skipReason = 'Java 가 없음(Firestore 에뮬레이터에 필요)';

// ---------- 에뮬레이터 띄우기 ----------
let emu = null, port = 0, workDir = '';
async function startEmulator() {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'class-rules-'));
    const block = fs.readFileSync(RULES_SRC, 'utf8');
    const rules = `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n${block}\n  }\n}\n`;
    fs.writeFileSync(path.join(workDir, 'firestore.rules'), rules);
    port = await freePort();
    const ui = await freePort(), hub = await freePort(), logging = await freePort();
    fs.writeFileSync(path.join(workDir, 'firebase.json'), JSON.stringify({
        firestore: { rules: 'firestore.rules' },
        emulators: { firestore: { host: '127.0.0.1', port }, ui: { enabled: false }, hub: { port: hub }, logging: { port: logging }, singleProjectMode: true }
    }));
    void ui;
    emu = spawn('firebase', ['emulators:start', '--only', 'firestore', '--project', PROJECT], { cwd: workDir, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    emu.stdout.on('data', d => { out += d; });
    emu.stderr.on('data', d => { out += d; });
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) {
        if (emu.exitCode !== null) throw new Error('에뮬레이터가 바로 끝남:\n' + out.slice(-1500));
        try { const r = await fetch(`http://127.0.0.1:${port}/`); if (r.ok || r.status) { if (/All emulators ready|Firestore Emulator/.test(out) || r.ok) return; } }
        catch { /* 아직 */ }
        await sleep(500);
    }
    throw new Error('에뮬레이터가 90초 안에 뜨지 않음:\n' + out.slice(-1500));
}
function stopEmulator() {
    if (!emu) return;
    try {
        if (process.platform === 'win32') execSync(`taskkill /pid ${emu.pid} /t /f`, { stdio: 'ignore' });
        else emu.kill('SIGINT');
    } catch { /* 이미 끝남 */ }
    // 에뮬레이터(Java)가 파일을 잠깐 쥐고 있을 수 있어 몇 번 다시 시도한다
    try { fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* 임시 폴더라 남아도 무해 */ }
}

// ---------- REST 도우미 ----------
const base = () => `http://127.0.0.1:${port}/v1/projects/${PROJECT}/databases/(default)/documents`;
function enc(v) {
    if (v === null) return { nullValue: null };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (typeof v === 'string') return { stringValue: v };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
    return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
}
async function adminSet(docPath, data) {
    const r = await fetch(`${base()}/${docPath}`, {
        method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, enc(v)])) })
    });
    if (!r.ok) throw new Error(`관리자 쓰기 실패 ${docPath} ${r.status} ${await r.text()}`);
}
async function resetDb() {
    await fetch(`http://127.0.0.1:${port}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
}
const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
function token(claims, uid = 'cl_test') {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
        iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid, iat: now, exp: now + 3600, auth_time: now,
        firebase: { sign_in_provider: 'custom', identities: {} }, ...claims
    };
    return `${b64u({ alg: 'none', typ: 'JWT' })}.${b64u(payload)}.`;
}
// 읽기(문서 get 또는 모음 list). true = 허용, false = 거절(403). 그 밖의 응답은 시험 실패
async function canRead(tok, p, { list = false } = {}) {
    const r = await fetch(`${base()}/${p}`, { headers: { Authorization: `Bearer ${tok}` } });
    if (r.status === 200) return true;
    if (r.status === 403) return false;
    if (r.status === 404 && !list) return true;   // 규칙은 통과했고 문서만 없음
    throw new Error(`예상 밖 응답 ${r.status} ${p}: ${(await r.text()).slice(0, 200)}`);
}

// 클라이언트 쓰기(만들기와 고치기 PATCH, 지우기 DELETE). 막혔으면 true. 허용되면 false
async function writeDenied(tok, p) {
    const headers = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' };
    const res = [
        await fetch(`${base()}/${p}`, { method: 'PATCH', headers, body: JSON.stringify({ fields: { x: enc(1) } }) }),
        await fetch(`${base()}/${p}`, { method: 'DELETE', headers })
    ];
    for (const r of res) if (![200, 403].includes(r.status)) throw new Error(`예상 밖 쓰기 응답 ${r.status} ${p}: ${(await r.text()).slice(0, 200)}`);
    return res.every(r => r.status === 403);
}

// ---------- 시험 자료 ----------
const HOUR = 3600 * 1000;
const until = () => Date.now() + HOUR;
const R1 = 'rroomaaaaaaaa', R2 = 'rroombbbbbbbb', L1 = 'llessonaaaaaa', L2 = 'llessonbbbbbb';
const SA = 'saaaaaaaaaaaa', SB = 'sbbbbbbbbbbbb', SC = 'scccccccccccc';
const teacherRoom = rid => token({ cl: 1, role: 'teacher', rid, until: until() }, 'cl_t_' + rid);
const teacherLesson = (rid, lid) => token({ cl: 1, role: 'teacher', rid, lid, until: until() }, 'cl_tl_' + rid);
const studentRoom = (rid, no, sid, ver) => token({ cl: 1, role: 'student', rid, no, sid, ver, until: until() }, 'cl_' + sid);
const studentLesson = (rid, lid, no, sid, ver, u = until()) => token({ cl: 1, role: 'student', rid, lid, no, sid, ver, until: u }, 'cl_l_' + sid);

async function seed({ seats = { 3: { ver: 1, sid: SA }, 4: { ver: 1, sid: SB } }, liveLid = L1 } = {}) {
    await resetDb();
    await adminSet(`class_rooms/${R1}`, { name: '시험 반', owner: 'uid_t1', seats: 30 });
    await adminSet(`class_rooms/${R1}/access/now`, { liveLid, seats });
    await adminSet(`class_rooms/${R1}/tasks/t1`, { title: '과제' });
    await adminSet(`class_rooms/${R1}/tasks/t1/subs/${SA}`, { text: 'A 제출' });
    await adminSet(`class_rooms/${R1}/tasks/t1/subs/${SB}`, { text: 'B 제출' });
    await adminSet(`class_rooms/${R1}/quizzes/q1`, { title: '퀴즈 원본(정답 포함)' });
    await adminSet(`class_rooms/${R1}/quizzes/q1/runs/run1`, { status: 'open' });
    await adminSet(`class_rooms/${R1}/quizzes/q1/runs/run1/students/${SA}`, { score: 1 });
    await adminSet(`class_rooms/${R1}/quizzes/q1/runs/run1/students/${SB}`, { score: 2 });
    await adminSet(`class_lessons/${L1}`, { rid: R1, status: 'live' });
    await adminSet(`class_lessons/${L1}/polls/p1`, { q: '질문', status: 'open' });
    await adminSet(`class_lessons/${L1}/quiz/live`, { idx: 0 });
    // 초기 앱: 수업 순서, 자료 쪽 목록, 준비한 질문(교사만)
    await adminSet(`class_lessons/${L1}/plan/main`, { items: [{ id: 'pa', kind: 'question', qid: 'qa' }], ver: 1, nextPageNo: 1 });
    await adminSet(`class_lessons/${L1}/assets/a1`, { name: '자료', pages: 3, status: 'ready' });
    await adminSet(`class_lessons/${L1}/drafts/qa`, { kind: 'ox', text: '아직 안 띄운 질문' });
    // 다음 수업 준비함(U-D3-2): 반 아래, 선생님만
    await adminSet(`class_rooms/${R1}/prep/main`, { items: [{ id: 'pb', kind: 'question', qid: 'qb' }], ver: 1, nextPageNo: 2 });
    await adminSet(`class_rooms/${R1}/prep/main/assets/a2`, { name: '준비 자료', pages: 2, status: 'ready' });
    await adminSet(`class_rooms/${R1}/prep/main/drafts/qb`, { kind: 'ox', question: '수업 전 질문' });
    // 다른 반
    await adminSet(`class_rooms/${R2}`, { name: '다른 반', owner: 'uid_t2', seats: 30 });
    await adminSet(`class_rooms/${R2}/access/now`, { liveLid: L2, seats: { 3: { ver: 1, sid: SC } } });
    await adminSet(`class_lessons/${L2}`, { rid: R2, status: 'live' });
    await adminSet(`class_lessons/${L2}/polls/p2`, { q: '다른 반 질문' });
}
async function setAccess(data) { await adminSet(`class_rooms/${R1}/access/now`, data); }

const P = {
    subA: `class_rooms/${R1}/tasks/t1/subs/${SA}`,
    subB: `class_rooms/${R1}/tasks/t1/subs/${SB}`,
    task: `class_rooms/${R1}/tasks/t1`,
    quiz: `class_rooms/${R1}/quizzes/q1`,
    run: `class_rooms/${R1}/quizzes/q1/runs/run1`,
    stuA: `class_rooms/${R1}/quizzes/q1/runs/run1/students/${SA}`,
    stuB: `class_rooms/${R1}/quizzes/q1/runs/run1/students/${SB}`,
    poll: `class_lessons/${L1}/polls/p1`,
    polls: `class_lessons/${L1}/polls`,
    live: `class_lessons/${L1}/quiz/live`
};

// ---------- 시험 ----------
test('2단계 권한 시험(에뮬레이터)', { skip: skipReason || false, timeout: 240000 }, async t => {
    await startEmulator();
    try {
        await t.test('교사: 과제, 제출, 퀴즈 원본, 회차, 학생 결과, 투표, 실시간을 모두 읽는다', async () => {
            await seed();
            const tr = teacherRoom(R1), tl = teacherLesson(R1, L1);
            for (const p of [P.task, P.subA, P.subB, P.quiz, P.run, P.stuA, P.stuB]) assert.equal(await canRead(tr, p), true, p);
            for (const p of [P.poll, P.live]) assert.equal(await canRead(tl, p), true, p);
            assert.equal(await canRead(tl, P.polls, { list: true }), true, '투표 목록');
        });

        await t.test('학생: 자기 제출과 자기 결과만, 남의 것과 퀴즈 원본은 막힘', async () => {
            await seed();
            const a = studentRoom(R1, 3, SA, 1);
            assert.equal(await canRead(a, P.task), true, '과제 본문');
            assert.equal(await canRead(a, P.subA), true, '내 제출');
            assert.equal(await canRead(a, P.subB), false, '남의 제출');
            assert.equal(await canRead(a, P.quiz), false, '퀴즈 원본(정답 포함)은 교사만');
            assert.equal(await canRead(a, P.run), true, '배포 회차(문제와 보기)');
            assert.equal(await canRead(a, P.stuA), true, '내 결과');
            assert.equal(await canRead(a, P.stuB), false, '남의 결과');
            const al = studentLesson(R1, L1, 3, SA, 1);
            assert.equal(await canRead(al, P.poll), true, '투표 문항');
            assert.equal(await canRead(al, P.polls, { list: true }), true, '투표 목록');
            assert.equal(await canRead(al, P.live), true, '실시간 진행 문서');
        });

        await t.test('다른 반: 다른 반 학생과 교사 토큰은 이 반 자료를 못 읽는다', async () => {
            await seed();
            const c = studentRoom(R2, 3, SC, 1);
            for (const p of [P.task, P.subA, P.run, P.stuA]) assert.equal(await canRead(c, p), false, '다른 반 학생 ' + p);
            const t2 = teacherRoom(R2);
            for (const p of [P.task, P.subA, P.quiz, P.run]) assert.equal(await canRead(t2, p), false, '다른 반 교사 ' + p);
            // 다른 반 학생이 이 수업 lid 를 넣은 수업 토큰을 들고 와도(rid 는 자기 반) 막힌다
            const cl = studentLesson(R2, L1, 3, SC, 1);
            assert.equal(await canRead(cl, P.poll), false, '다른 반 학생의 투표 읽기');
            assert.equal(await canRead(cl, P.live), false, '다른 반 학생의 실시간 읽기');
            assert.equal(await canRead(cl, `class_lessons/${L1}`), false, '다른 반 수업 문서');
        });

        await t.test('퇴장(ver 올림): 옛 토큰으로 과제, 제출, 회차, 결과, 투표, 실시간 모두 막힘', async () => {
            await seed();
            await setAccess({ liveLid: L1, seats: { 3: { ver: 2, sid: SA }, 4: { ver: 1, sid: SB } } });
            const old = studentRoom(R1, 3, SA, 1), oldL = studentLesson(R1, L1, 3, SA, 1);
            for (const p of [P.task, P.subA, P.run, P.stuA]) assert.equal(await canRead(old, p), false, '퇴장 뒤 ' + p);
            for (const p of [P.poll, P.live]) assert.equal(await canRead(oldL, p), false, '퇴장 뒤 ' + p);
            assert.equal(await canRead(oldL, P.polls, { list: true }), false, '퇴장 뒤 투표 목록');
        });

        await t.test('코드 재발급(ver 올림, sid 그대로): 옛 토큰은 막히고 새 ver 토큰은 자기 기록을 이어 읽음', async () => {
            await seed();
            await setAccess({ liveLid: L1, seats: { 3: { ver: 5, sid: SA }, 4: { ver: 1, sid: SB } } });
            assert.equal(await canRead(studentRoom(R1, 3, SA, 4), P.subA), false, '옛 ver');
            const fresh = studentRoom(R1, 3, SA, 5);
            assert.equal(await canRead(fresh, P.subA), true, '새 ver 로 내 제출');
            assert.equal(await canRead(fresh, P.stuA), true, '새 ver 로 내 결과');
            assert.equal(await canRead(studentLesson(R1, L1, 3, SA, 5), P.poll), true, '새 ver 로 투표');
        });

        await t.test('번호 양도(sid 바뀜): 앞 학생도 새 학생도 앞 학생 기록을 못 읽음', async () => {
            await seed();
            await setAccess({ liveLid: L1, seats: { 3: { ver: 2, sid: SC }, 4: { ver: 1, sid: SB } } });
            // 앞 학생(옛 sid, 옛 ver)
            assert.equal(await canRead(studentRoom(R1, 3, SA, 1), P.subA), false, '앞 학생 옛 토큰');
            // 앞 학생이 ver 만 맞춘 위조 토큰(sid 는 옛것)
            assert.equal(await canRead(studentRoom(R1, 3, SA, 2), P.subA), false, '앞 학생 sid 불일치');
            // 새 학생(새 sid, 새 ver)
            const n = studentRoom(R1, 3, SC, 2);
            assert.equal(await canRead(n, P.subA), false, '새 학생이 앞 학생 제출');
            assert.equal(await canRead(n, P.stuA), false, '새 학생이 앞 학생 결과');
            assert.equal(await canRead(n, `class_rooms/${R1}/tasks/t1/subs/${SC}`), true, '새 학생 자기 경로(문서 없음 = 규칙 통과)');
        });

        await t.test('수업 종료(liveLid 비움): 학생 수업 토큰은 투표와 실시간을 못 읽고, 교사는 돌아볼 수 있음', async () => {
            await seed();
            await setAccess({ liveLid: '', seats: { 3: { ver: 1, sid: SA }, 4: { ver: 1, sid: SB } } });
            const al = studentLesson(R1, L1, 3, SA, 1);
            assert.equal(await canRead(al, P.poll), false, '닫힌 수업 투표');
            assert.equal(await canRead(al, P.polls, { list: true }), false, '닫힌 수업 투표 목록');
            assert.equal(await canRead(al, P.live), false, '닫힌 수업 실시간');
            assert.equal(await canRead(al, `class_lessons/${L1}`), false, '닫힌 수업 문서');
            assert.equal(await canRead(teacherLesson(R1, L1), P.poll), true, '교사 돌아보기');
            // 반 자료(과제, 각자 풀기 결과)는 수업 종료와 무관하게 유지(설계 T02 D-T02-3)
            const a = studentRoom(R1, 3, SA, 1);
            assert.equal(await canRead(a, P.subA), true, '닫힌 뒤에도 내 과제 제출');
            assert.equal(await canRead(a, P.stuA), true, '닫힌 뒤에도 내 각자 풀기 결과');
        });

        await t.test('다른 수업으로 바뀜(liveLid 가 새 수업): 옛 수업 토큰은 막힘', async () => {
            await seed();
            await setAccess({ liveLid: 'lnewlessonxxx', seats: { 3: { ver: 1, sid: SA }, 4: { ver: 1, sid: SB } } });
            assert.equal(await canRead(studentLesson(R1, L1, 3, SA, 1), P.poll), false, '옛 수업 투표');
        });

        await t.test('토큰 만료(until 지남): 반 토큰과 수업 토큰 모두 막힘', async () => {
            await seed();
            const expiredRoom = token({ cl: 1, role: 'student', rid: R1, no: 3, sid: SA, ver: 1, until: Date.now() - 1000 }, 'cl_exp');
            assert.equal(await canRead(expiredRoom, P.subA), false, '만료 반 토큰');
            assert.equal(await canRead(studentLesson(R1, L1, 3, SA, 1, Date.now() - 1000), P.poll), false, '만료 수업 토큰');
        });

        await t.test('쭘 토큰(zz)과 클레임 없는 토큰은 class_ 를 못 읽음', async () => {
            await seed();
            const zz = token({ zz: 1, mid: 'mxxxxxxxxxxxx', role: 'viewer', until: until() }, 'zz_x');
            for (const p of [P.task, P.subA, P.run, P.poll]) assert.equal(await canRead(zz, p), false, 'zz ' + p);
            const bare = token({}, 'nobody');
            for (const p of [P.task, P.poll]) assert.equal(await canRead(bare, p), false, '맨 토큰 ' + p);
        });

        const PREP = ['plan/main', 'assets/a1', 'drafts/qa'].map(x => `class_lessons/${L1}/${x}`);
        const PREP_LISTS = ['plan', 'assets', 'drafts'].map(x => `class_lessons/${L1}/${x}`);
        await t.test('수업 준비(plan, assets, drafts): 교사만 읽고 학생, 다른 반 교사, 반 토큰, 만료 토큰은 문서도 목록도 막힘', async () => {
            await seed();
            const tl = teacherLesson(R1, L1);
            for (const p of PREP) assert.equal(await canRead(tl, p), true, '교사 ' + p);
            for (const p of PREP_LISTS) assert.equal(await canRead(tl, p, { list: true }), true, '교사 목록 ' + p);
            const denied = {
                '진행 중 수업의 학생': studentLesson(R1, L1, 3, SA, 1),
                '학생 반 토큰': studentRoom(R1, 3, SA, 1),
                '다른 반 교사(자기 수업)': teacherLesson(R2, L2),
                '다른 반 교사(반 토큰)': teacherRoom(R2),
                '같은 반 교사의 반 토큰(lid 없음)': teacherRoom(R1),
                '다른 반 학생': studentLesson(R2, L2, 3, SC, 1),
                '만료된 교사 토큰': token({ cl: 1, role: 'teacher', rid: R1, lid: L1, until: Date.now() - 1000 }, 'cl_tl_old'),
                '클레임 없는 토큰': token({}, 'nobody')
            };
            for (const [who, tok] of Object.entries(denied)) {
                for (const p of PREP) assert.equal(await canRead(tok, p), false, `${who} ${p}`);
                for (const p of PREP_LISTS) assert.equal(await canRead(tok, p, { list: true }), false, `${who} 목록 ${p}`);
            }
            // 같은 학생 토큰으로 수업 문서(step, revealed)와 출제된 투표는 읽힌다: 위 거절이 토큰 잘못이 아님을 확인
            assert.equal(await canRead(denied['진행 중 수업의 학생'], `class_lessons/${L1}`), true);
        });

        const ROOM_PREP = ['prep/main', 'prep/main/assets/a2', 'prep/main/drafts/qb'].map(x => `class_rooms/${R1}/${x}`);
        const ROOM_PREP_LISTS = ['prep', 'prep/main/assets', 'prep/main/drafts'].map(x => `class_rooms/${R1}/${x}`);
        await t.test('다음 수업 준비함(prep/main, assets, drafts): 그 반 선생님만 읽고 학생과 다른 반은 문서도 목록도 막힘, 쓰기는 모두 막힘', async () => {
            await seed();
            for (const [who, tok] of [['교사 반 토큰', teacherRoom(R1)], ['교사 수업 토큰', teacherLesson(R1, L1)]]) {
                for (const p of ROOM_PREP) assert.equal(await canRead(tok, p), true, `${who} ${p}`);
                for (const p of ROOM_PREP_LISTS) assert.equal(await canRead(tok, p, { list: true }), true, `${who} 목록 ${p}`);
            }
            const denied = {
                '학생 반 토큰': studentRoom(R1, 3, SA, 1),
                '진행 중 수업의 학생': studentLesson(R1, L1, 3, SA, 1),
                '다른 반 교사': teacherRoom(R2),
                '다른 반 학생': studentRoom(R2, 3, SC, 1),
                '만료된 교사 토큰': token({ cl: 1, role: 'teacher', rid: R1, until: Date.now() - 1000 }, 'cl_t_old'),
                '클레임 없는 토큰': token({}, 'nobody')
            };
            for (const [who, tok] of Object.entries(denied)) {
                for (const p of ROOM_PREP) assert.equal(await canRead(tok, p), false, `${who} ${p}`);
                for (const p of ROOM_PREP_LISTS) assert.equal(await canRead(tok, p, { list: true }), false, `${who} 목록 ${p}`);
            }
            // 같은 학생 토큰으로 반 문서는 읽힌다: 위 거절이 토큰 잘못이 아님을 확인
            assert.equal(await canRead(denied['학생 반 토큰'], `class_rooms/${R1}`), true);
            for (const [who, tok] of [['교사 반 토큰', teacherRoom(R1)], ['교사 수업 토큰', teacherLesson(R1, L1)], ['학생 반 토큰', studentRoom(R1, 3, SA, 1)]]) {
                for (const p of [...ROOM_PREP, ...ROOM_PREP_LISTS.map(x => x + '/znew')]) assert.equal(await writeDenied(tok, p), true, `${who} 쓰기 ${p}`);
            }
        });

        await t.test('클라이언트 쓰기는 교사와 학생 모두 막힘(만들기, 고치기, 지우기)', async () => {
            await seed();
            const L = `class_lessons/${L1}`;
            const paths = [L, ...PREP, ...PREP_LISTS.map(p => p + '/znew'), P.poll, P.live,
                ...['strokes/k1', 'shown/k1', 'chat/c1', 'pages/p1', 'people/3', `hands/${SA}`, `mine/${SA}`, `mine/${SA}/strokes/k1`, `mine/${SA}/pages/p1`, 'other/x'].map(x => `${L}/${x}`)];
            const roomPaths = [`class_rooms/${R1}`, `class_rooms/${R1}/access/now`, `class_rooms/${R1}/seats/3`, `class_rooms/${R1}/notices/n1`, `class_rooms/${R1}/notices/n1/reads/${SA}`,
                P.task, P.subA, `class_rooms/${R1}/dm/${SA}`, `class_rooms/${R1}/dm/${SA}/msgs/m1`, P.quiz, P.run, P.stuA, 'class_teachers/uid_t1'];
            for (const [who, tok] of [['교사 수업 토큰', teacherLesson(R1, L1)], ['학생 수업 토큰', studentLesson(R1, L1, 3, SA, 1)]]) {
                for (const p of [...paths, ...roomPaths]) assert.equal(await writeDenied(tok, p), true, `${who} 쓰기 ${p}`);
            }
            for (const [who, tok] of [['교사 반 토큰', teacherRoom(R1)], ['학생 반 토큰', studentRoom(R1, 3, SA, 1)]]) {
                for (const p of roomPaths) assert.equal(await writeDenied(tok, p), true, `${who} 쓰기 ${p}`);
            }
            // 구글로 로그인한 교사 본인도 자기 기록을 직접 못 고친다
            const g = token({ firebase: { sign_in_provider: 'google.com', identities: {} } }, 'uid_t1');
            assert.equal(await writeDenied(g, 'class_teachers/uid_t1'), true, '구글 교사 본인');
        });

        await t.test('권한 문서는 학생이 직접 읽지 못함', async () => {
            await seed();
            assert.equal(await canRead(studentRoom(R1, 3, SA, 1), `class_rooms/${R1}/access/now`), false);
        });
    } finally {
        stopEmulator();
    }
});

if (skipReason) console.log(`[phase2-rules] 건너뜀: ${skipReason}`);
