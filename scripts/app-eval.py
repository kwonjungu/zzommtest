# 앱 성적표: 가상 수업 한 바퀴를 돌며 화면과 통신을 재서 숫자로 낸다. 재귀 개선 고리(docs/LOOP.md 6장)가 쓴다.
# 사용: node scripts/dev-fake.js 3395 를 띄운 뒤  python scripts/app-eval.py http://localhost:3395 [결과 json 경로]
# 재는 것(낮을수록 좋음, 단 score 는 높을수록): 화면마다 세 크기에서 가로 넘침, 작은 누름 칸, 작은 학생 글씨, 주 단추 수(1 초과분),
# 보이는 단추 수(복잡도), 화면 오류, API 호출 수와 받은 바이트, 각 단계 걸린 시간.
import sys, os, re, json, time
from playwright.sync_api import sync_playwright, expect
B = sys.argv[1]; OUT = sys.argv[2] if len(sys.argv) > 2 else 'docs/loop/metrics.json'
VIEWS = {'phone': (390, 844), 'tablet': (820, 1180), 'laptop': (1366, 768)}
PROBE = """(kid) => {
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden]'); };
  const btns = [...document.querySelectorAll('button, a[href], [role=button], input, select, textarea')].filter(vis).filter(e => !e.disabled);
  const min = kid ? 56 : 44, small = btns.filter(e => { const r = e.getBoundingClientRect(); return Math.min(r.width, r.height) < (e.matches('input[type=checkbox]') ? 24 : min) - 0.5; });
  const texts = kid ? [...document.querySelectorAll('main p, main button, main label, main li, main h1, main h2, main h3')].filter(vis).filter(e => parseFloat(getComputedStyle(e).fontSize) < 20 - 0.1 && e.textContent.trim()) : [];
  const primary = btns.filter(e => e.classList.contains('btn-primary')).length;
  return { overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth), smallTargets: small.length, smallText: texts.length, extraPrimary: Math.max(0, primary - 1), buttons: btns.length,
    smallList: small.slice(0, 5).map(e => (e.getAttribute('aria-label') || e.textContent || e.className).trim().slice(0, 30)) };
}"""
res = {'at': time.strftime('%Y-%m-%d %H:%M'), 'screens': {}, 'steps': {}, 'errors': [], 'api': {'calls': 0, 'bytes': 0}}
def track(pg, who):
    pg.on('pageerror', lambda e: res['errors'].append(f'{who}: {e}'))
    def on_resp(r):
        if '/api/' in r.url:
            res['api']['calls'] += 1
            try: res['api']['bytes'] += int(r.headers.get('content-length') or 0)
            except Exception: pass
    pg.on('response', on_resp)
def measure(pg, name, kid=False):
    pg.wait_for_timeout(500)
    cur = pg.viewport_size
    for v, (w, h) in VIEWS.items():
        pg.set_viewport_size({'width': w, 'height': h}); pg.wait_for_timeout(250)
        res['screens'][f'{name}@{v}'] = pg.evaluate(PROBE, kid)
    pg.set_viewport_size(cur)
class Step:
    def __init__(s, n): s.n = n
    def __enter__(s): s.t = time.time()
    def __exit__(s, *a): res['steps'][s.n] = round(time.time() - s.t, 2)
pdf = os.path.join(os.environ.get('TEMP', '/tmp'), 'app-eval.pdf')
try:
    import fitz; d = fitz.open()
    for i in range(3): p = d.new_page(width=800, height=600); p.insert_text((80, 160), f'PAGE {i+1}', fontsize=60)
    d.save(pdf)
except Exception: pdf = None
with sync_playwright() as pw:
    b = pw.chromium.launch(); expect.set_options(timeout=15000)
    T = b.new_context(viewport={'width': 1366, 'height': 768}).new_page(); T.set_default_timeout(15000); T.on('dialog', lambda d: d.accept()); track(T, '선생님')
    with Step('첫 화면'):
        T.goto(B + '/'); expect(T.locator('main')).to_be_visible()
    measure(T, '첫 화면')
    T.goto(f'{B}/?dev=eval{os.getpid()}#teacher')
    measure(T, '동의')
    with Step('로그인과 반 만들기'):
        T.get_by_role('checkbox').check(); T.get_by_role('button', name='Google 계정으로 로그인').click()
        T.get_by_label('화면 이름').fill('평가'); T.get_by_role('button', name=re.compile('저장')).click()
        T.get_by_label('반 이름').first.fill('평가반'); T.get_by_label('학생 수').first.fill('3'); T.get_by_role('button', name='반 만들기', exact=True).click()
        codes = T.locator('.code-card .code').all_inner_texts()
    T.get_by_role('button', name=re.compile('인쇄했어요')).click()
    measure(T, '반 목록')
    with Step('수업 열기'):
        T.get_by_role('button', name='수업 열기').first.click(); expect(T.locator('.board-canvas')).to_be_visible()
    measure(T, '선생님 수업')
    S = b.new_context(viewport={'width': 390, 'height': 844}).new_page(); S.set_default_timeout(15000); track(S, '학생')
    with Step('학생 입장'):
        S.goto(B + '/#code=' + codes[0].replace('-', '')); S.get_by_label('별명').fill('별빛'); S.get_by_role('button', name='들어가기').click(); expect(S.locator('.board-canvas')).to_be_visible()
    measure(S, '학생 수업', kid=True)
    if pdf:
        with Step('문서 넣기'):
            T.locator('.add-content').click(); T.get_by_role('button', name='문서와 그림').click(); T.locator('.mu-file').set_input_files(pdf)
            expect(T.locator('.mu-page')).to_have_count(3, timeout=60000)
            measure(T, '문서 올리기')
            T.locator('.mu-footer input').check(); T.get_by_role('button', name=re.compile('수업에 올리기')).click()
            expect(T.locator('.content-card').first).to_be_visible(timeout=30000)  # 쪽마다 카드가 생길 수 있다
    with Step('질문 띄우고 답 받기'):
        T.get_by_role('button', name='지금 질문', exact=True).click()
        measure(T, '질문 만들기')
        T.get_by_label('질문', exact=True).fill('알았나요?'); T.get_by_label('보기 1').fill('네'); T.get_by_label('보기 2').fill('아니요'); T.get_by_role('button', name='지금 띄우기').click()
        expect(S.locator('.poll-choice')).to_have_count(2)
        measure(S, '학생 질문', kid=True)
        S.locator('.poll-choice').first.click()
        sub = S.get_by_role('button', name=re.compile('내기'))
        if sub.count(): sub.first.click()
        expect(T.locator('.seat-done')).to_have_count(1)
    measure(T, '선생님 집계')
    with Step('수업 닫기'):
        T.locator('.more summary').click(); T.get_by_role('button', name='수업 닫기').click(); expect(S.get_by_role('heading', name='수업이 끝났어요')).to_be_visible()
    measure(S, '학생 끝', kid=True)
    b.close()
sc = res['screens'].values()
tot = {k: sum(s[k] for s in sc) for k in ('overflow', 'smallTargets', 'smallText', 'extraPrimary', 'buttons')}
res['totals'] = tot
# 점수 100 에서 깎는다(항목 하나에 1점, 화면 오류 10점, 넘침 최대 30점). 점수보다 각 숫자가 나빠지지 않는 것(래칫)이 관문이다
pen = min(30, tot['overflow'] / 10) + tot['smallTargets'] + tot['smallText'] + tot['extraPrimary'] + 10 * len(res['errors']) + max(0, res['api']['calls'] - 80) / 4 + max(0, tot['buttons'] - 300) / 20
res['score'] = round(max(0, 100 - pen), 1)
os.makedirs(os.path.dirname(OUT) or '.', exist_ok=True)
json.dump(res, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(json.dumps({'score': res['score'], **tot, 'errors': len(res['errors']), 'api': res['api'], 'steps': res['steps']}, ensure_ascii=False))
