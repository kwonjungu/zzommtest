'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const publicDir = path.join(__dirname, '..', 'public');

function fakeFirebaseSdk() {
    const loaded = [];
    const apps = [];
    const appModule = {
        getApps: () => apps,
        initializeApp: (options, name) => {
            const app = { name: name || '[DEFAULT]', options };
            apps.push(app);
            return app;
        }
    };
    const firebaseUser = { uid: 'firebase-user', getIdToken: async () => 'fake-test-id-token' };
    const authState = { currentUser: firebaseUser };
    const authModule = {
        inMemoryPersistence: {},
        getAuth: app => app.auth || (app.auth = authState),
        initializeAuth: (app, options) => app.auth || (app.auth = { ...authState, options }),
        onAuthStateChanged: (auth, callback) => { callback(auth.currentUser); return () => {}; }
    };
    const firestoreModule = { getFirestore: (app, database) => ({ app, database }) };
    return {
        loaded,
        setUser(user) { authState.currentUser = user; },
        load: async name => {
            loaded.push(name);
            return ({ app: appModule, auth: authModule, firestore: firestoreModule })[name];
        }
    };
}

function loadApi(fetchImpl, sdk = fakeFirebaseSdk()) {
    let source = fs.readFileSync(path.join(publicDir, 'api.js'), 'utf8')
        .replace(/import\(FB\('([^']+)'\)\)/g, "loadSdk('$1')")
        .replace(/^export /gm, '');
    source += '\nglobalThis.__api = { ApiError, runtimeConfig, createRoom, join, studentCall, firebaseAuth, firebase, googleUser, teacherSession, teacherConsent, teacherLeave, teacherGet, setExpectedTeacherUid, googleSignOut };';
    const context = vm.createContext({
        fetch: fetchImpl,
        loadSdk: sdk.load,
        AbortController,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        Math,
        encodeURIComponent,
        console
    });
    vm.runInContext(source, context, { filename: 'public/api.js' });
    return { ...context.__api, sdk };
}

function response(json, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: () => null },
        json: async () => json
    };
}

function element(tag, attrs = {}, ...children) {
    const listeners = {};
    return {
        tag, attrs, children: children.flat().filter(child => child != null),
        value: attrs.value || '', disabled: false, textContent: '',
        addEventListener(name, fn) { listeners[name] = fn; },
        setAttribute(name, value) { this.attrs[name] = String(value); },
        classList: { toggle(name, enabled) { this.className = enabled ? name : ''; } },
        async trigger(name, event = {}) { return listeners[name]?.(event); },
        focusCount: 0,
        focus() { this.focusCount++; },
        querySelector(selector) {
            if (selector === 'label.check span') {
                if (this.versionLabel) return this.versionLabel;
                const label = findElement(this, 'label');
                return label?.attrs.class === 'check' ? findElement(label, 'span') : null;
            }
            if (selector === 'input') return null;
            return null;
        }
    };
}

function loadConsentView() {
    let source = fs.readFileSync(path.join(publicDir, 'consent.js'), 'utf8')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export /gm, '');
    source += '\nglobalThis.__consentView = consentView;';
    const context = vm.createContext({ h: element });
    vm.runInContext(source, context, { filename: 'public/consent.js' });
    return context.__consentView;
}

function loadTeacher({ config, storedConsent = null, currentUser = { uid: 'teacher' }, signInUser = null, session = { consented: true, consentVer: 1, name: '선생님', rooms: [] }, consentError = null, googleUserError = null, switchAtGoogleUserCall = 0, switchToUser = null, consentViewImpl = null }) {
    let source = fs.readFileSync(path.join(publicDir, 'teacher.js'), 'utf8')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export /gm, '');
    source += '\nglobalThis.__teacher = { startTeacher };';

    const shown = [];
    const storage = new Map();
    if (storedConsent) storage.set('class_consent_version', JSON.stringify(storedConsent));
    const calls = [];
    const serverRequests = [];
    let signedInUser = currentUser;
    let expectedUid = '';
    let googleUserCalls = 0;
    function checkedServerRequest(action, result) {
        if (!expectedUid || !signedInUser?.uid || String(signedInUser.uid) !== expectedUid) {
            throw Object.assign(new Error('로그인 계정이 바뀌었어요.'), { code: 'account_changed' });
        }
        serverRequests.push({ action, uid: expectedUid });
        return result;
    }
    const api = {
        setConsentHandler() {},
        setExpectedTeacherUid: uid => { expectedUid = uid ? String(uid) : ''; calls.push({ setExpectedTeacherUid: expectedUid }); },
        runtimeConfig: async options => { calls.push({ runtimeConfigRefresh: !!options?.refresh }); return config; },
        googleUser: async () => {
            googleUserCalls++;
            calls.push('googleUser');
            if (googleUserError) throw googleUserError;
            if (switchAtGoogleUserCall === googleUserCalls) signedInUser = switchToUser;
            return signedInUser;
        },
        googleSignIn: async () => { calls.push('googleSignIn'); signedInUser = signInUser || signedInUser; },
        googleSignOut: async () => { calls.push('googleSignOut'); expectedUid = ''; },
        teacherSession: async () => { calls.push('teacherSession'); return checkedServerRequest('teacherSession', session); },
        teacherConsent: async (version, name) => {
            calls.push('teacherConsent');
            calls.push({ savedConsentDuringRequest: storage.get('class_consent_version') });
            checkedServerRequest('teacherConsent');
            if (consentError) throw consentError;
            return { ok: true, consentVer: version, name };
        },
        teacherLeave: async () => { calls.push('teacherLeave'); checkedServerRequest('teacherLeave'); },
        classSignOut: async () => {}
    };
    const context = vm.createContext({
        api,
        h: element,
        show: (node, opts) => { shown.push({ node, opts }); return node; },
        toast() {}, topRight() {}, kstText() {}, errText: e => e?.message || '',
        fieldError() {}, clearFieldError() {}, focusView() {},
        consentView: consentViewImpl || (({ onAgree, busy }) => {
            const view = element('consent', { busy, onAgree });
            view.versionLabel = { textContent: '' };
            return view;
        }),
        qrSvg() {}, joinUrl() {}, mountLesson() {},
        history: { replaceState() {} },
        localStorage: {
            getItem: key => storage.get(key) || null,
            setItem: (key, value) => storage.set(key, value),
            removeItem: key => storage.delete(key)
        },
        sessionStorage: { removeItem() {} },
        location: { href: '/', host: 'example.test' },
        window: { confirm: message => { calls.push({ confirmation: message }); return true; }, print() {} },
        confirm: () => true
    });
    vm.runInContext(source, context, { filename: 'public/teacher.js' });
    return { teacher: context.__teacher, shown, storage, calls, serverRequests, setUser: user => { signedInUser = user; }, get googleUserCalls() { return googleUserCalls; } };
}

function textOf(node) {
    if (node == null) return '';
    if (typeof node === 'string') return node;
    return [node.textContent || '', ...(node.children || []).map(textOf)].join(' ');
}

function findElement(node, tag) {
    if (!node || typeof node !== 'object') return null;
    if (node.tag === tag) return node;
    for (const child of node.children || []) {
        const match = findElement(child, tag);
        if (match) return match;
    }
    return null;
}

function findByAttribute(node, attribute, value) {
    if (!node || typeof node !== 'object') return null;
    if (node.attrs?.[attribute] === value) return node;
    for (const child of node.children || []) {
        const match = findByAttribute(child, attribute, value);
        if (match) return match;
    }
    return null;
}

test('runtimeConfig는 phase와 consentVersion을 정규화하고 한 번만 불러온다', async () => {
    let count = 0;
    let fetchOptions;
    const api = loadApi(async (_url, options) => {
        count++;
        fetchOptions = options;
        return response({ apiKey: 'public-key', phase: '2', consentVersion: '3' });
    });
    const [a, b] = await Promise.all([api.runtimeConfig(), api.runtimeConfig()]);
    assert.equal(a.phase, 2);
    assert.equal(a.consentVersion, 3);
    assert.equal(a, b);
    assert.equal(count, 1);
    assert.equal(fetchOptions.cache, 'no-store');
});

test('runtimeConfig는 서버 동의판이 바뀌었을 때 새 설정을 다시 읽는다', async () => {
    let count = 0;
    const api = loadApi(async () => response({ phase: 0, consentVersion: ++count }));
    assert.equal((await api.runtimeConfig()).consentVersion, 1);
    assert.equal((await api.runtimeConfig({ refresh: true })).consentVersion, 2);
    assert.equal(count, 2);
});

test('phase 0에서는 반 생성과 학생 입장 요청을 API에 보내지 않는다', async () => {
    const requests = [];
    const api = loadApi(async (_url, options) => {
        requests.push(options?.method || 'GET');
        return response({ phase: 0, consentVersion: 1 });
    });
    await assert.rejects(api.createRoom('우리 반', 20), error => error.code === 'phase_not_ready');
    await assert.rejects(api.join('ABCD-EFGH', '별명'), error => error.code === 'phase_not_ready');
    await assert.rejects(api.studentCall('POST', '/join', { code: 'ABCD-EFGH' }), error => error.code === 'phase_not_ready');
    assert.deepEqual(requests, ['GET']);
});

test('최신 동의판이 브라우저 확인판과 다르면 Google 로그인보다 먼저 동의 화면을 띄운다', async () => {
    const h = loadTeacher({ config: { phase: 0, consentVersion: 2 }, storedConsent: { uid: 'teacher', version: 1 } });
    await h.teacher.startTeacher();
    assert.equal(h.calls.includes('googleSignIn'), false);
    assert.equal(h.calls.includes('teacherSession'), false);
    assert.equal(h.shown.at(-1).node.tag, 'consent');
    assert.match(h.shown.at(-1).node.versionLabel.textContent, /2판/);
});

test('apiKey 없는 로컬 미리보기는 Auth 초기화 없이 상세 동의 안내와 체크 흐름을 보여준다', async () => {
    const actualConsentView = loadConsentView();
    let agreed = 0;
    const h = loadTeacher({
        config: { apiKey: '', phase: 0, consentVersion: 2 },
        consentViewImpl: ({ busy }) => actualConsentView({ busy, onAgree: () => { agreed++; } })
    });
    await h.teacher.startTeacher();

    const view = h.shown.at(-1).node;
    assert.equal(view.tag, 'section');
    assert.equal(h.googleUserCalls, 0);
    assert.equal(h.calls.includes('teacherSession'), false);
    assert.equal(findElement(view, 'details') != null, true);
    const details = [];
    const collectDetails = node => {
        if (node?.tag === 'details') details.push(node);
        for (const child of node?.children || []) collectDetails(child);
    };
    collectDetails(view);
    assert.ok(details.length >= 5, '로그인 전에 펼쳐 볼 동의 상세 항목이 있어야 합니다.');
    details[0].open = true;
    assert.equal(details[0].open, true);
    assert.match(textOf(details[0]), /Firebase의 기본 인증 앱/);

    const checkbox = findElement(view, 'input');
    const button = findElement(view, 'button');
    const note = findByAttribute(view, 'id', 'consent-note');
    assert.equal(button.attrs['aria-disabled'], 'true');
    await button.trigger('click');
    assert.equal(agreed, 0);
    assert.match(note.textContent, /동의 표시가 필요/);
    checkbox.checked = true;
    await checkbox.trigger('change');
    assert.equal(button.attrs['aria-disabled'], 'false');
    await button.trigger('click');
    assert.equal(agreed, 1);
});

test('Firebase Auth의 일반 오류는 동의 화면으로 바꾸지 않고 기존 오류 안내를 유지한다', async () => {
    const h = loadTeacher({
        config: { apiKey: 'test-key', phase: 0, consentVersion: 2 },
        googleUserError: new Error('일반 인증 오류 안내')
    });
    await h.teacher.startTeacher();
    assert.match(textOf(h.shown.at(-1).node), /일반 인증 오류 안내/);
    assert.notEqual(h.shown.at(-1).node.tag, 'consent');
});

test('저장된 동의 uid와 현재 Google uid가 다르면 서버 세션 요청 전에 동의를 요구한다', async () => {
    const h = loadTeacher({
        config: { apiKey: 'test-key', phase: 1, consentVersion: 1 },
        storedConsent: { uid: 'account-a', version: 1 },
        currentUser: { uid: 'account-b' },
        signInUser: { uid: 'account-b' },
        session: { consented: true, consentVer: 1, name: '기존 이름', rooms: [] }
    });
    await h.teacher.startTeacher();
    assert.equal(h.calls.includes('teacherSession'), false);
    assert.equal(h.storage.get('class_consent_version'), JSON.stringify({ uid: 'account-a', version: 1 }));
    assert.equal(h.shown.at(-1).node.tag, 'consent');

    await h.shown.at(-1).node.attrs.onAgree();
    assert.ok(h.calls.includes('teacherSession'));
    const nameScreen = h.shown.at(-1).node;
    assert.equal(nameScreen.tag, 'section');
    findElement(nameScreen, 'input').value = '계정 B 선생님';
    await findElement(nameScreen, 'button').trigger('click');
    assert.equal(h.calls.find(item => item?.savedConsentDuringRequest)?.savedConsentDuringRequest, JSON.stringify({ uid: 'account-a', version: 1 }));
    assert.equal(h.storage.get('class_consent_version'), JSON.stringify({ uid: 'account-b', version: 1 }));
});

test('동의 후 로그인한 계정이 session 직전에 바뀌면 서버 요청을 하지 않는다', async () => {
    const h = loadTeacher({
        config: { apiKey: 'test-key', phase: 0, consentVersion: 1 },
        currentUser: null,
        signInUser: { uid: 'account-b' },
        switchAtGoogleUserCall: 3,
        switchToUser: { uid: 'account-c' }
    });
    await h.teacher.startTeacher();
    await h.shown.at(-1).node.attrs.onAgree();
    assert.deepEqual(h.serverRequests, []);
    assert.equal(h.calls.includes('teacherSession'), false);
    assert.equal(h.calls.at(-1).setExpectedTeacherUid, '');
    assert.equal(h.shown.at(-1).node.tag, 'consent');
});

test('consent_outdated 응답은 최신 판을 다시 읽고 같은 uid의 재동의 화면으로 보낸다', async () => {
    const h = loadTeacher({
        config: { apiKey: 'test-key', phase: 1, consentVersion: 2 },
        storedConsent: { uid: 'teacher', version: 1 },
        session: { consented: false, consentVer: 1, name: '', rooms: [] },
        consentError: Object.assign(new Error('동의 판이 바뀌었어요.'), { code: 'consent_outdated' })
    });
    await h.teacher.startTeacher();
    await h.shown.at(-1).node.attrs.onAgree();
    const nameScreen = h.shown.at(-1).node;
    findElement(nameScreen, 'input').value = '선생님';
    await findElement(nameScreen, 'button').trigger('click');
    assert.ok(h.calls.some(call => call?.runtimeConfigRefresh));
    assert.equal(h.shown.at(-1).node.tag, 'consent');
    assert.match(h.shown.at(-1).node.versionLabel.textContent, /2판/);
    assert.equal(h.storage.get('class_consent_version'), JSON.stringify({ uid: 'teacher', version: 1 }));
});

test('저장된 동의 표식이 없거나 로그인 계정이 없으면 교사 서버 API를 호출하지 않는다', async () => {
    for (const options of [
        { currentUser: { uid: 'account-a' }, storedConsent: null },
        { currentUser: null, storedConsent: { uid: 'account-a', version: 1 } }
    ]) {
        const h = loadTeacher({ config: { apiKey: 'test-key', phase: 1, consentVersion: 1 }, ...options });
        await h.teacher.startTeacher();
        assert.equal(h.calls.includes('teacherSession'), false);
        assert.equal(h.shown.at(-1).node.tag, 'consent');
    }
});

test('phase 0 교사 화면에는 빈 반 안내만 표시하고 반 만들기를 숨긴다', async () => {
    const h = loadTeacher({ config: { apiKey: 'test-key', phase: 0, consentVersion: 1 }, storedConsent: { uid: 'teacher', version: 1 } });
    await h.teacher.startTeacher();
    const screen = textOf(h.shown.at(-1).node);
    assert.match(screen, /이용할 수 있는 반이 없어요/);
    assert.doesNotMatch(screen, /반 만들기|학생 코드 관리/);
    assert.match(screen, /로그아웃/);
    assert.match(screen, /탈퇴 요청/);
    const buttons = [];
    const collect = node => {
        if (node?.tag === 'button') buttons.push(node);
        for (const child of node?.children || []) collect(child);
    };
    collect(h.shown.at(-1).node);
    const withdrawal = buttons.find(button => textOf(button).includes('탈퇴 요청'));
    await withdrawal.attrs.onclick();
    const confirmation = h.calls.find(item => item?.confirmation)?.confirmation;
    assert.match(confirmation, /반·수업 하위 자료는 대기열과 정리 작업을 거쳐 삭제되므로 바로 끝나지 않을 수 있습니다/);
    assert.match(confirmation, /공유 Firebase Authentication 사용자는 이 앱에서 삭제되지 않고 남습니다/);
    assert.ok(h.calls.includes('teacherLeave'));
    const success = textOf(h.shown.at(-1).node);
    assert.match(success, /탈퇴 요청을 접수했습니다/);
    assert.match(success, /즉시 완료되지 않을 수 있습니다/);
    assert.match(success, /Firebase Authentication 사용자는 이 앱에서 삭제되지 않고 남습니다/);
    assert.equal(h.storage.has('class_consent_version'), false);
});

test('동의판 브라우저 저장은 서버 동의와 화면 이름 저장 성공 뒤에만 한다', async () => {
    const h = loadTeacher({ config: { apiKey: 'test-key', phase: 1, consentVersion: 2 }, storedConsent: { uid: 'teacher', version: 1 }, session: { consented: false, consentVer: 1, name: '', rooms: [] } });
    await h.teacher.startTeacher();
    const consent = h.shown.at(-1).node;
    await consent.attrs.onAgree();
    const nameScreen = h.shown.at(-1).node;
    assert.equal(nameScreen.tag, 'section');
    assert.equal(h.storage.get('class_consent_version'), JSON.stringify({ uid: 'teacher', version: 1 }));

    const input = findElement(nameScreen, 'input');
    assert.ok(input, '화면 이름 입력칸이 있어야 합니다.');
    const label = findElement(nameScreen, 'label');
    assert.equal(label.attrs.for, input.attrs.id);
    assert.equal(h.shown.at(-1).opts.focus, false);
    assert.equal(input.focusCount, 1);
    input.value = '수학 선생님';
    const saveButton = findElement(nameScreen, 'button');
    assert.ok(saveButton, '저장 단추가 있어야 합니다.');
    await saveButton.trigger('click');

    assert.ok(h.calls.includes('teacherConsent'));
    assert.equal(h.calls.find(item => item && item.savedConsentDuringRequest)?.savedConsentDuringRequest, JSON.stringify({ uid: 'teacher', version: 1 }));
    assert.equal(h.storage.get('class_consent_version'), JSON.stringify({ uid: 'teacher', version: 2 }));
});

test('교사 Firebase Auth 진입은 Firestore를 불러오지 않고, DB 사용 때만 지연 로드한다', async () => {
    const sdk = fakeFirebaseSdk();
    const api = loadApi(async () => response({ apiKey: 'public-web-key', phase: 0, consentVersion: 1 }), sdk);
    const user = await api.googleUser();
    assert.equal(user.uid, 'firebase-user');
    assert.deepEqual(sdk.loaded, ['app', 'auth']);

    const connected = await api.firebase();
    assert.ok(connected.db);
    assert.deepEqual(sdk.loaded, ['app', 'auth', 'firestore']);
});

test('모든 교사 API 호출은 공통 uid를 검사하고 계정 불일치 시 네트워크 요청이 없다', async () => {
    const requests = [];
    const api = loadApi(async (url, options) => {
        requests.push({ url, options });
        return response(url === '/api/config' ? { apiKey: 'public-web-key', phase: 0, consentVersion: 1 } : {});
    });
    const userA = { uid: 'account-a', getIdToken: async () => 'account-a-token' };
    api.sdk.setUser(userA);
    await api.googleUser();
    api.setExpectedTeacherUid('account-a');
    api.sdk.setUser({ uid: 'account-b', getIdToken: async () => 'account-b-token' });

    const requestsBeforeMismatch = requests.length;
    for (const call of [
        () => api.teacherSession(),
        () => api.teacherConsent(2, '이름'),
        () => api.teacherLeave(),
        () => api.teacherGet('/rooms')
    ]) {
        await assert.rejects(call(), error => error.code === 'account_changed');
    }
    assert.equal(requests.length, requestsBeforeMismatch, 'uid가 다르면 fetch가 전혀 없어야 합니다.');

    api.sdk.setUser(userA);
    await api.teacherSession();
    assert.equal(requests.at(-1).url, '/api/teacher/session');
    assert.equal(requests.at(-1).options.headers.Authorization, 'Bearer account-a-token');
});

test('ID 토큰 발급 도중 계정이 교체되어도 서버로 보내지 않는다', async () => {
    const requests = [];
    const sdk = fakeFirebaseSdk();
    const api = loadApi(async (url, options) => {
        requests.push({ url, options });
        return response(url === '/api/config' ? { apiKey: 'public-web-key', phase: 0, consentVersion: 1 } : {});
    }, sdk);
    const userB = { uid: 'account-b', getIdToken: async () => 'account-b-token' };
    sdk.setUser({ uid: 'account-a', getIdToken: async () => { sdk.setUser(userB); return 'account-a-token'; } });
    await api.googleUser();
    api.setExpectedTeacherUid('account-a');
    const requestsBefore = requests.length;
    await assert.rejects(api.teacherConsent(2, '선생님'), error => error.code === 'account_changed');
    assert.equal(requests.length, requestsBefore);
});
