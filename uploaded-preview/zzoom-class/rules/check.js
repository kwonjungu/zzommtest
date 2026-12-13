'use strict';
// 합본 규칙을 Firebase Rules API 의 test 로 컴파일하고 시험한다. **게시하지 않는다**(projects.test 는 규칙을 바꾸지 않음).
// 사용: node rules/merge.js && node rules/check.js   (gcloud auth print-access-token 이 되는 PC)
// 시험 내용은 tests/rules.test.md 의 표와 같다(R-번호).
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const PROJECT = 'airoom-ebce3';
const DB = '/databases/zzoom/documents';
const RID = 'rabcdefabcdef', RID2 = 'rotherotherot', LID = 'labcdefabcdef', LID_OLD = 'loldoldoldold';
const S3 = 'sthreethreeth', S5 = 'sfivefivefive', S_OLD = 'soldoldoldold';
const NOW = Date.parse('2026-12-12T03:00:00Z');
const TIME = new Date(NOW).toISOString();

const access = (over = {}) => ({ liveLid: LID, seats: { 3: { ver: 2, sid: S3 }, 5: { ver: 1, sid: S5 } }, ...over });
const st = (no, sid, ver, extra = {}) => ({ uid: 'cl_x' + no, token: { cl: 1, role: 'student', rid: RID, no, sid, ver, until: NOW + 3600000, ...extra } });
const tc = (extra = {}) => ({ uid: 'cl_t', token: { cl: 1, role: 'teacher', rid: RID, until: NOW + 3600000, ...extra } });
const accMock = (rid, data) => ({ function: 'get', args: [{ exactValue: `${DB}/class_rooms/${rid}/access/now` }], result: { value: { data } } });

// [번호, 설명, 기대, auth, 경로, 자원 data(get 대상 문서), 권한 문서]
const CASES = [
    ['R01', '학생: 자기 반 문서 읽기', 'ALLOW', st(3, S3, 2), `class_rooms/${RID}`, {}, access()],
    ['R02', '학생: 다른 반 문서', 'DENY', st(3, S3, 2), `class_rooms/${RID2}`, {}, access()],
    ['R03', '퇴장(ver 올림) 뒤 옛 토큰으로 반 문서', 'DENY', st(3, S3, 2), `class_rooms/${RID}`, {}, access({ seats: { 3: { ver: 3, sid: S3 } } })],
    ['R04', '번호 넘김(sid 바뀜) 뒤 옛 토큰', 'DENY', st(3, S_OLD, 2), `class_rooms/${RID}`, {}, access()],
    ['R05', '학생: 권한 문서 직접 읽기', 'DENY', st(3, S3, 2), `class_rooms/${RID}/access/now`, access(), access()],
    ['R06', '교사: 권한 문서 직접 읽기', 'DENY', tc(), `class_rooms/${RID}/access/now`, access(), access()],
    ['R07', '학생: 자기 좌석', 'ALLOW', st(3, S3, 2), `class_rooms/${RID}/seats/3`, {}, access()],
    ['R08', '학생: 남의 좌석', 'DENY', st(3, S3, 2), `class_rooms/${RID}/seats/5`, {}, access()],
    ['R09', '학생: 자기 제출(sid 경로)', 'ALLOW', st(3, S3, 2), `class_rooms/${RID}/tasks/t1aaaaaaa/subs/${S3}`, {}, access()],
    ['R10', '학생: 남의 제출', 'DENY', st(3, S3, 2), `class_rooms/${RID}/tasks/t1aaaaaaa/subs/${S5}`, {}, access()],
    ['R11', '새 학생: 앞 학생(옛 sid) 1:1', 'DENY', st(3, S3, 2), `class_rooms/${RID}/dm/${S_OLD}/msgs/m1aaaaaaa`, {}, access()],
    ['R12', '학생: 자기 1:1', 'ALLOW', st(3, S3, 2), `class_rooms/${RID}/dm/${S3}/msgs/m1aaaaaaa`, {}, access()],
    ['R13', '학생: 읽음 표시', 'DENY', st(3, S3, 2), `class_rooms/${RID}/notices/n1aaaaaaa/reads/${S3}`, {}, access()],
    ['R14', '학생: 퀴즈 원본', 'DENY', st(3, S3, 2), `class_rooms/${RID}/quizzes/q1aaaaaaa`, {}, access()],
    ['R15', '학생: 퀴즈 회차', 'ALLOW', st(3, S3, 2), `class_rooms/${RID}/quizzes/q1aaaaaaa/runs/u1aaaaaaa`, {}, access()],
    ['R16', '학생: 남의 퀴즈 결과', 'DENY', st(3, S3, 2), `class_rooms/${RID}/quizzes/q1aaaaaaa/runs/u1aaaaaaa/students/${S5}`, {}, access()],
    ['R17', '교사: 반 문서와 남의 제출', 'ALLOW', tc(), `class_rooms/${RID}/tasks/t1aaaaaaa/subs/${S5}`, {}, access()],
    ['R18', '교사 토큰 만료', 'DENY', tc({ until: NOW - 1 }), `class_rooms/${RID}`, {}, access()],
    ['R19', '쭘 토큰(zz)으로 수업 반 문서', 'DENY', { uid: 'zz_x', token: { zz: 1, mid: 'mabcdefabcdef', role: 'host', until: NOW + 3600000 } }, `class_rooms/${RID}`, {}, access()],
    ['R20', '수업 토큰(cl)으로 쭘 회의', 'DENY', st(3, S3, 2, { lid: LID }), 'zzoom_meetings/mabcdefabcdef', {}, access()],
    ['R21', '학생: 진행 중 수업 문서', 'ALLOW', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}`, { rid: RID }, access()],
    ['R22', '손으로 닫음(liveLid 비움) 뒤 수업 문서', 'DENY', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}`, { rid: RID }, access({ liveLid: '' })],
    ['R23', '닫음 뒤 함께 판서', 'DENY', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/strokes/k1aaaaaaa`, {}, access({ liveLid: '' })],
    ['R24', '학생: 진행 중 함께 판서', 'ALLOW', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/strokes/k1aaaaaaa`, {}, access()],
    ['R25', '퇴장 뒤 공개 판서(D-02-1)', 'DENY', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/strokes/k1aaaaaaa`, {}, access({ seats: { 3: { ver: 3, sid: S3 } } })],
    ['R26', '퇴장 뒤 채팅', 'DENY', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/chat/c1aaaaaaa`, {}, access({ seats: { 3: { ver: 3, sid: S3 } } })],
    ['R27', '자동 닫기(until 지남)', 'DENY', st(3, S3, 2, { lid: LID, until: NOW - 1 }), `class_lessons/${LID}/strokes/k1aaaaaaa`, {}, access()],
    ['R28', '반 토큰(lid 없음)으로 수업 판서', 'DENY', st(3, S3, 2), `class_lessons/${LID}/strokes/k1aaaaaaa`, {}, access()],
    ['R29', '다른 수업 토큰으로 이 수업', 'DENY', st(3, S3, 2, { lid: LID_OLD }), `class_lessons/${LID}/strokes/k1aaaaaaa`, {}, access()],
    ['R30', '학생: 자기 각자 그리기', 'ALLOW', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/mine/${S3}/strokes/k1aaaaaaa`, {}, access()],
    ['R31', '학생: 남의 각자 그리기', 'DENY', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/mine/${S5}/strokes/k1aaaaaaa`, {}, access()],
    ['R32', '학생: 띄운 사본(shown)', 'ALLOW', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/shown/h1aaaaaaa`, {}, access()],
    ['R33', '학생: people', 'DENY', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/people/5`, {}, access()],
    ['R34', '교사: people', 'ALLOW', tc({ lid: LID }), `class_lessons/${LID}/people/5`, {}, access()],
    ['R35', '학생: 남의 손들기', 'DENY', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/hands/${S5}`, {}, access()],
    ['R36', '학생: 자기 손들기', 'ALLOW', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/hands/${S3}`, {}, access()],
    ['R37', '교사: 끝난 수업 돌아보기', 'ALLOW', tc({ lid: LID }), `class_lessons/${LID}/strokes/k1aaaaaaa`, {}, access({ liveLid: '' })],
    ['R38', '학생: 실시간 퀴즈 진행', 'ALLOW', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}/quiz/live`, {}, access()],
    ['R39', '수업 문서 rid 가 토큰 rid 와 다름', 'DENY', st(3, S3, 2, { lid: LID }), `class_lessons/${LID}`, { rid: RID2 }, access()],
    ['R40', '교사 기록: 구글 세션 본인', 'ALLOW', { uid: 'g123', token: { firebase: { sign_in_provider: 'google.com' } } }, 'class_teachers/g123', {}, access()],
    ['R41', '교사 기록: 맞춤 토큰', 'DENY', { uid: 'g123', token: { cl: 1, role: 'teacher', firebase: { sign_in_provider: 'custom' } } }, 'class_teachers/g123', {}, access()],
    ['R42', '로그인 없음', 'DENY', null, `class_rooms/${RID}`, {}, access()],
    ['R43', '쭘 회귀: 쭘 토큰으로 자기 회의(합본 뒤에도 그대로)', 'ALLOW', { uid: 'zz_x', token: { zz: 1, mid: 'mabcdefabcdef', role: 'viewer', until: NOW + 3600000 } }, 'zzoom_meetings/mabcdefabcdef', {}, access()],
    ['R44', '쭘 회귀: 쭘 참석자가 판서 하위 모음', 'ALLOW', { uid: 'zz_x', token: { zz: 1, mid: 'mabcdefabcdef', role: 'viewer', until: NOW + 3600000 } }, 'zzoom_meetings/mabcdefabcdef/strokes/s1', {}, access()],
];

function main() {
    const merged = path.join(__dirname, 'out', 'firestore.zzoom.merged.rules');
    const content = fs.readFileSync(merged, 'utf8');
    const token = execSync('gcloud auth print-access-token', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const testCases = CASES.map(([, , expectation, auth, p, data, acc]) => ({
        expectation,
        request: { ...(auth ? { auth } : {}), path: `${DB}/${p}`, method: 'get', time: TIME },
        resource: { data },
        functionMocks: [accMock(RID, acc), accMock(RID2, acc)]
    }));
    return fetch(`https://firebaserules.googleapis.com/v1/projects/${PROJECT}:test`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'x-goog-user-project': PROJECT },
        body: JSON.stringify({ source: { files: [{ name: 'firestore.rules', content }] }, testSuite: { testCases } })
    }).then(r => r.json()).then(j => {
        if (j.error) { console.error('API 오류:', j.error.message); process.exit(1); }
        if (j.issues?.length) for (const i of j.issues) console.log(`[${i.severity}] ${i.description} (줄 ${i.sourcePosition?.line})`);
        const res = j.testResults || [];
        let fail = 0;
        res.forEach((r, i) => {
            const ok = r.state === 'SUCCESS';
            if (!ok) fail++;
            console.log(`${ok ? 'PASS' : 'FAIL'} ${CASES[i][0]} ${CASES[i][1]} (기대 ${CASES[i][2]})${ok ? '' : ' ' + (r.debugMessages || []).join(' | ')}`);
        });
        console.log(`\n${res.length}개 가운데 실패 ${fail}`);
        if (!res.length || fail || j.issues?.some(i => i.severity === 'ERROR')) process.exit(1);
    });
}
main();
