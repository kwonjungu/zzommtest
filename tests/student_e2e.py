# 학생 화면 시험(갈래 A): 누름 칸 56px, 글씨 20px, 끊김과 다시 들어오기 안내.
# 사용: node scripts/dev-fake.js 3411 을 띄운 뒤  python tests/student_e2e.py http://localhost:3411 [사진 폴더]
import os, re, sys, time
from playwright.sync_api import sync_playwright, expect

BASE = sys.argv[1]
OUT = sys.argv[2] if len(sys.argv) > 2 else ''
VIEWS = {'phone': (390, 844), 'tablet': (820, 1180), 'laptop': (1366, 768)}
# app-eval 과 같은 기준에 더해 main 밖(맨 위 막대, 알림)의 글씨도 본다
PROBE = """() => {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !e.closest('[hidden]'); };
  const name = e => (e.getAttribute('aria-label') || e.textContent || e.className).trim().slice(0, 24);
  const taps = [...document.querySelectorAll('button, a[href], input')].filter(vis).filter(e => { const r = e.getBoundingClientRect(); return Math.min(r.width, r.height) < 55.5; }).map(name);
  const texts = [...document.querySelectorAll('body *')].filter(vis).filter(e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(e).fontSize) < 19.9).map(name);
  return { taps, texts, over: Math.max(0, document.documentElement.scrollWidth - innerWidth) };
}"""
bad, done = [], 0



def ok(m):
    global done
    done += 1
    print('OK ', m)


def sizes(pg, name):
    for v, (w, h) in VIEWS.items():
        pg.set_viewport_size({'width': w, 'height': h})
        pg.wait_for_timeout(200)
        r = pg.evaluate(PROBE)
        if OUT:
            pg.screenshot(path=os.path.join(OUT, f'{name}-{v}.png'))
        if r['taps'] or r['texts'] or r['over']:
            bad.append(f'{name}@{v} {r}')
    pg.set_viewport_size({'width': 390, 'height': 844})


def student(b, code='', nick=''):
    pg = b.new_context(viewport={'width': 390, 'height': 844}).new_page()
    pg.set_default_timeout(15000)
    pg.on('pageerror', lambda e: bad.append(f'화면 오류 {e}'))
    pg.on('dialog', lambda d: d.accept())
    if code:
        pg.goto(BASE + '/#code=' + code.replace('-', ''))
        pg.get_by_label('별명').fill(nick)
        pg.get_by_role('button', name='들어가기').click()
    return pg


with sync_playwright() as pw:
    b = pw.chromium.launch()
    expect.set_options(timeout=15000)
    T = b.new_context(viewport={'width': 1366, 'height': 768}).new_page()
    T.set_default_timeout(15000)
    T.on('dialog', lambda d: d.accept())
    T.goto(f'{BASE}/?dev=st{int(time.time())}#teacher')
    T.get_by_role('checkbox').check()
    T.get_by_role('button', name='Google 계정으로 로그인').click()
    T.get_by_label('화면 이름').fill('시험')
    T.get_by_role('button', name=re.compile('저장')).click()
    T.get_by_label('반 이름').first.fill('학생시험반')
    T.get_by_label('학생 수').first.fill('3')
    T.get_by_role('button', name='반 만들기', exact=True).click()
    codes = T.locator('.code-card .code').all_inner_texts()
    T.get_by_role('button', name=re.compile('인쇄했어요')).click()

    # ---- 크기: 수업 앞 ----
    S = student(b)
    S.goto(BASE + '/')
    S.get_by_role('button', name=re.compile('^학생')).click()
    S.locator('#code-input').wait_for()
    sizes(S, '코드')
    S.locator('#code-input').fill(codes[0])
    S.get_by_role('button', name='들어가기').click()
    S.get_by_label('별명').wait_for()
    sizes(S, '별명')
    S.get_by_label('별명').fill('별빛')
    S.get_by_role('button', name='들어가기').click()
    expect(S.get_by_role('heading', name=re.compile('어서 와요'))).to_be_visible()
    sizes(S, '기다림')

    # ---- 크기: 수업 중 ----
    T.get_by_role('button', name='수업 열기').first.click()
    T.locator('.board-canvas').wait_for()
    S.reload()
    S.locator('.hand-btn').first.wait_for()
    S.get_by_role('button', name='도형').click()
    S.get_by_role('button', name='되돌리기').click()   # 알림 글도 20px
    expect(S.locator('#toast')).to_be_visible()
    sizes(S, '수업')
    assert not bad, '\n'.join(bad)
    ok('학생 화면 누름 칸 56px, 글씨 20px, 넘침 0(세 크기, 맨 위 막대와 알림까지)')

    # ---- 끊김: 수업 중 ----
    note = S.locator('.conn-note')
    S.context.set_offline(True)
    expect(note).to_contain_text('인터넷이 끊겼어요')
    sizes(S, '수업끊김')
    S.context.set_offline(False)
    expect(note).to_contain_text('다시 이어졌어요')
    expect(note).to_be_empty()
    ok('수업 중 끊기면 알리고, 이어지면 저절로 거둔다')

    # 무선망은 잡혔는데 서버에 닿지 않을 때(브라우저는 끊김을 알려 주지 않는다)
    S.route('**/api/**', lambda r: r.abort())
    S.get_by_role('button', name='손들기').click()
    expect(note).to_contain_text('인터넷이 끊겼어요')
    S.unroute('**/api/**')
    S.get_by_role('button', name='손들기').click()
    expect(note).to_contain_text('다시 이어졌어요')
    S.get_by_role('button', name='손 내리기').click()
    expect(S.get_by_role('button', name='손들기')).to_be_visible()
    ok('인터넷만 안 되는 때도 학생 요청으로 알아챈다')

    # ---- 읽기가 막힘: 토큰만 끝났으면 수업으로 돌아간다 ----
    def shim(r):
        t = r.fetch().text()
        u = t.replace('export function onSnapshot(r, ok) {', 'export function onSnapshot(r, ok, err) { (window.__snap ||= []).push({ path: r.doc || r.coll, fail: code => { dead = true; err?.({ code }); } });')
        assert u != t, '흉내 Firestore 모양이 바뀜'
        r.fulfill(content_type='text/javascript', body=u)
    R = student(b)
    R.route('**/dev/firebase-firestore.js', shim)
    R.goto(BASE + '/#code=' + codes[1].replace('-', ''))
    R.get_by_label('별명').fill('바다')
    R.get_by_role('button', name='들어가기').click()
    R.locator('.hand-btn').first.wait_for()
    cut = "code => { const all = window.__snap; window.__snap = []; all.find(s => /^class_lessons\\/[^/]+$/.test(s.path)).fail(code); }"
    R.evaluate(cut, 'permission-denied')
    R.wait_for_function('() => window.__snap.some(s => s.path.endsWith("/people") || /^class_lessons/.test(s.path))')
    expect(R.locator('.hand-btn').first).to_be_visible()
    assert not R.get_by_text('수업이 끝났어요').count()
    ok('열려 있는 수업에서 읽기만 막히면 수업으로 돌아간다(끝났다고 하지 않음)')
    R.evaluate(cut, 'permission-denied')
    expect(R.get_by_role('heading', name='연결이 잠깐 끊겼어요')).to_be_visible()
    R.wait_for_timeout(1500)
    expect(R.get_by_role('heading', name='연결이 잠깐 끊겼어요')).to_be_visible()
    R.get_by_role('button', name='다시 들어가기').click()
    R.locator('.hand-btn').first.wait_for()
    ok('곧바로 또 막히면 되풀이하지 않고 단추로 다시 들어간다')

    # 구독이 오류로 죽으면 저절로 다시 들어간다
    R.reload()   # 되풀이 막기(1분) 기억을 비운다
    R.locator('.hand-btn').first.wait_for()
    R.evaluate("() => { const all = window.__snap; window.__snap = []; for (const s of all.filter(s => /^class_lessons\\/[^/]+$/.test(s.path))) s.fail('internal'); }")
    R.wait_for_function('() => window.__snap.length > 3', timeout=12000)
    expect(R.locator('.hand-btn').first).to_be_visible()
    ok('실시간 구독이 죽으면 저절로 다시 들어간다')

    # ---- 새로 고침 때 끊김: 저절로 다시 들어간다 ----
    S.route('**/api/refresh', lambda r: r.abort())
    S.reload()
    expect(S.get_by_role('heading', name='연결이 잠깐 끊겼어요')).to_be_visible()
    sizes(S, '끊김화면')
    S.unroute('**/api/refresh')
    S.locator('.hand-btn').first.wait_for(timeout=20000)
    ok('끊김 화면에서 이어지면 누르지 않아도 다시 들어간다')

    # ---- 별명 적은 뒤 끊김 ----
    N = student(b)
    N.goto(BASE + '/#code=' + codes[2].replace('-', ''))
    N.get_by_label('별명').fill('구름')
    N.route('**/api/join', lambda r: r.abort())
    N.get_by_role('button', name='들어가기').click()
    expect(N.locator('.field-error')).to_contain_text('인터넷이 끊겼어요')
    assert N.get_by_label('별명').input_value() == '구름'
    sizes(N, '별명끊김')
    N.unroute('**/api/join')
    N.get_by_role('button', name='들어가기').click()
    N.locator('.hand-btn').first.wait_for()
    ok('별명을 적다 끊겨도 별명이 남는다')

    # ---- 기다림 화면 끊김, 수업 끝, 내보내기, 코드 바뀜 ----
    T.locator('.more summary').click()
    T.get_by_role('button', name='수업 닫기').click()
    for pg in (S, R, N):
        expect(pg.get_by_role('heading', name='수업이 끝났어요')).to_be_visible()
    # R4-05: 공용 기기는 수업이 끝나면 출입증을 지운다. 새로 고쳐도 앞 학생으로 들어가지 않고, 다음 수업은 개인 코드로
    assert S.evaluate("() => sessionStorage.getItem('class_pass') === null && localStorage.getItem('class_pass') === null"), '수업이 끝났는데 출입증이 남음'
    assert not S.get_by_role('button', name='다음 수업 기다리기').count()
    R.reload()
    expect(R.get_by_role('heading', name='학생인가요, 선생님인가요?')).to_be_visible()
    assert not R.get_by_text('바다').count()
    ok('공용 기기는 수업이 끝나면 출입증을 지우고, 새로 고쳐도 앞 학생으로 들어가지 않는다')
    S.get_by_role('button', name='내 코드 넣기').click()
    S.get_by_label('내 코드 8자리').fill(codes[0])
    S.get_by_role('button', name='들어가기').click()
    expect(S.locator('.big-note')).to_contain_text('저절로 시작돼요')
    ok('다음 수업은 개인 코드를 넣어 기다린다')
    S.context.set_offline(True)
    expect(S.locator('.big-note')).to_contain_text('인터넷이 끊겼어요')
    sizes(S, '기다림끊김')
    S.context.set_offline(False)
    expect(S.locator('.big-note')).to_contain_text('저절로 시작돼요')
    ok('기다리다 끊기면 알리고, 이어지면 바로 다시 확인한다')
    N.get_by_role('button', name='내 코드 넣기').click()
    N.get_by_label('내 코드 8자리').fill(codes[2])
    N.get_by_role('button', name='들어가기').click()
    expect(N.locator('.big-note')).to_contain_text('저절로 시작돼요')
    N.route('**/api/refresh', lambda r: r.fulfill(status=401, content_type='application/json', body='{"error":"pass_revoked","message":"x"}'))
    N.reload()
    expect(N.get_by_role('heading', name='내 코드를 넣어요')).to_be_visible()
    expect(N.get_by_role('alert').first).to_contain_text('코드를 다시 넣어 주세요')
    sizes(N, '코드다시')
    ok('코드가 바뀐 학생에게 내보냈다고 하지 않고 코드 화면을 연다')
    assert not bad, '\n'.join(bad)
    ok('끊김 화면도 누름 칸 56px, 글씨 20px, 넘침 0')
    b.close()
print(f'통과 {done}')
