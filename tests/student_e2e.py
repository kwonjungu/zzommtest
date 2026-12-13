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
    b.close()
print(f'통과 {done}')
