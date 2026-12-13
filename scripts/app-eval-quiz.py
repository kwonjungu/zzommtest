# 퀴즈와 게임 성적표: 가상 수업에서 퀴즈를 만들고, 풀고, 결과를 보고, 게임 두 종류를 하며 화면을 잰다(scripts/app-eval.py 와 같은 방식).
# 사용: CLASS_FEATURES=quiz UPSTAGE_API_KEY= node scripts/dev-fake.js 3415 를 띄운 뒤
#   python scripts/app-eval-quiz.py http://localhost:3415 [결과 json] [--base 기준 json] [--shots 사진 폴더(저장소 밖)]
# --base 를 주면 래칫: 화면별 숫자가 하나라도 기준보다 나빠지면 1 로 끝난다.
# 재는 것(모두 낮을수록 좋음). app-eval.py 와 다른 점은 셋이다.
#   ① 퀴즈와 게임 판(.zq, .gh, .gp) 안만 센다. 창 뒤에 깔린 수업 화면 단추를 섞지 않는다. 접힘 단추(summary)도 누르는 곳으로 센다.
#   ② 넘침은 판 안쪽 넘침과, 가려진 단추(clipped: 숨김 칸 밖으로 잘림), 글이 잘린 단추(cut)까지 본다.
#   ③ leaks: 선생님 화면이 저절로 보여 주는 자리에 한 문제도 못 맞힌 학생의 별명이 나오면 센다(학생별 결과를 일부러 연 화면은 세지 않음).
# 퀴즈 자동 생성은 이 파일이 만든 가짜 응답으로 바꿔 받는다. 외부 AI 를 부르지 않는다.
import sys, os, re, json, time
from playwright.sync_api import sync_playwright, expect
args = sys.argv[1:]
def opt(name):
    if name in args:
        i = args.index(name); v = args[i + 1]; del args[i:i + 2]; return v
BASE, SHOTS = opt('--base'), opt('--shots')
B = args[0]; OUT = args[1] if len(args) > 1 else 'docs/loop/metrics-quiz.json'
VIEWS = {'phone': (390, 844), 'tablet': (820, 1180), 'laptop': (1366, 768)}
KEYS = ('overflow', 'clipped', 'cut', 'smallTargets', 'smallText', 'extraPrimary', 'leaks')
PROBE = """([kid, low]) => {
  const SCOPE = '.zq, .zq-course, .gh, .gp', inside = e => e.closest(SCOPE);
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[hidden]') && !e.matches('.sr-only, .sr-only *'); };
  const btns = [...document.querySelectorAll('button, a[href], [role=button], input, select, textarea, summary')].filter(inside).filter(vis).filter(e => !e.disabled);
  const name = e => (e.getAttribute('aria-label') || e.textContent || e.placeholder || e.className).trim().replace(/\\s+/g, ' ').slice(0, 30);
  const min = kid ? 56 : 44, small = btns.filter(e => { const r = e.getBoundingClientRect(); return Math.min(r.width, r.height) < (e.matches('input[type=checkbox]') ? 24 : min) - 0.5; });
  const own = e => [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
  const texts = kid ? [...document.querySelectorAll('.zq *, .gp *')].filter(own).filter(vis).filter(e => !e.closest('svg')).filter(e => parseFloat(getComputedStyle(e).fontSize) < 20 - 0.1) : [];
  // 숨김 칸(overflow hidden, clip)이나 화면 밖으로 잘린 단추. 밀어서 볼 수 있는 칸 안이면 괜찮다
  const gone = btns.filter(e => {
    const r = e.getBoundingClientRect(); let x = true, y = true;
    for (let p = e.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p), q = p.getBoundingClientRect();
      if (/auto|scroll/.test(s.overflowX)) x = false; if (/auto|scroll/.test(s.overflowY)) y = false;
      if (x && /hidden|clip/.test(s.overflowX) && (r.left < q.left - 2 || r.right > q.right + 2)) return true;
      if (y && /hidden|clip/.test(s.overflowY) && (r.top < q.top - 2 || r.bottom > q.bottom + 2)) return true;
    }
    return x && (r.left < -2 || r.right > innerWidth + 2);
  });
  const cut = btns.filter(e => e.matches('button, summary') && !e.matches('.zq-flip, .zq-thumb') && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 2));
  const roots = [...document.querySelectorAll(SCOPE)].filter(vis);
  const overflow = Math.max(0, document.documentElement.scrollWidth - innerWidth, ...roots.filter(e => !e.matches('.gh, .gp')).map(e => e.scrollWidth - e.clientWidth));
  const primary = btns.filter(e => e.matches('.btn-primary, .zq-bigbtn.is-main, .gh-start')).length;
  const seen = low ? roots.map(e => e.innerText).join(' ') : '';
  return { overflow, clipped: gone.length, cut: cut.length, smallTargets: small.length, smallText: texts.length, extraPrimary: Math.max(0, primary - 1), leaks: low && seen.includes(low) ? 1 : 0, buttons: btns.length,
    list: [...small.map(e => '작음 ' + name(e)), ...gone.map(e => '가림 ' + name(e)), ...cut.map(e => '잘림 ' + name(e)), ...texts.map(e => '글씨 ' + name(e))].slice(0, 8) };
}"""
res = {'at': time.strftime('%Y-%m-%d %H:%M'), 'screens': {}, 'steps': {}, 'errors': [], 'api': {'calls': 0}}
def track(pg, who):
    pg.on('pageerror', lambda e: res['errors'].append(f'{who}: {e}'))
    pg.on('response', lambda r: '/api/' in r.url and res['api'].__setitem__('calls', res['api']['calls'] + 1))
LOW = '초승달'   # 한 문제도 못 맞히는 학생. 문제 글에 없는 별명이어야 한다
def measure(pg, name, kid=False, tv=False):
    pg.wait_for_timeout(1500)   # 날리는 색종이가 사라진 뒤에 잰다
    cur = pg.viewport_size
    for v, (w, h) in VIEWS.items():
        pg.set_viewport_size({'width': w, 'height': h}); pg.wait_for_timeout(300)
        res['screens'][f'{name}@{v}'] = pg.evaluate(PROBE, [kid, LOW if tv else ''])
        if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'{name}-{v}.png'.replace(' ', '_')))
    pg.set_viewport_size(cur); pg.wait_for_timeout(150)
class Step:
    def __init__(s, n): s.n = n
    def __enter__(s): s.t = time.time()
    def __exit__(s, *a): res['steps'][s.n] = round(time.time() - s.t, 2)
FAKE_AI = {'model': 'fake', 'items': [
    {'kind': 'mc4', 'question': '씨앗이 싹트는 데 꼭 필요한 것은 무엇인가요?', 'choices': ['물', '모래', '그림자', '소리'], 'answer': '물', 'explain': '씨앗은 물을 빨아들여 부풀고 싹이 터요.', 'evidence': '씨앗은 물을 빨아들인 뒤 싹이 튼다.', 'level': '쉬움'},
    {'kind': 'ox', 'question': '떡잎은 싹이 튼 뒤 가장 먼저 나온다.', 'answer': 'O', 'explain': '', 'evidence': '싹이 트면 떡잎이 먼저 나온다.', 'level': '보통', 'everyday': True},
    {'kind': 'short', 'question': '식물이 햇빛으로 양분을 만드는 일을 무엇이라고 하나요?', 'answer': '광합성', 'explain': '', 'evidence': '식물은 햇빛을 받아 광합성을 한다.', 'level': '도전'}]}
RIGHT = ('정답-해바라기', '파랑', '새싹')
if SHOTS: os.makedirs(SHOTS, exist_ok=True)
with sync_playwright() as pw:
    b = pw.chromium.launch(); expect.set_options(timeout=15000)
    T = b.new_context(viewport={'width': 1366, 'height': 768}).new_page(); T.set_default_timeout(15000); T.on('dialog', lambda d: d.accept()); track(T, '선생님')
    # 자동 만들기: 켜졌는지 묻는 빈 요청에는 400, 진짜 요청에는 가짜 문제
    T.route('**/quiz/generate', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(FAKE_AI)) if (r.request.post_data_json or {}).get('confirmed') else r.fulfill(status=400, content_type='application/json', body='{"error":"confirm_required","message":"확인"}'))
    with Step('수업 열고 학생 셋 들어오기'):
        T.goto(f'{B}/?dev=qe{os.getpid()}#teacher')
        T.get_by_role('checkbox').check(); T.get_by_role('button', name='Google 계정으로 로그인').click()
        T.get_by_label('화면 이름').fill('평가'); T.get_by_role('button', name=re.compile('저장')).click()
        T.get_by_label('반 이름').first.fill(f'퀴즈평가반{os.getpid()}'); T.get_by_label('학생 수').first.fill('3'); T.get_by_role('button', name='반 만들기', exact=True).click()
        expect(T.locator('.code-card')).to_have_count(3); codes = T.locator('.code-card .code').all_inner_texts()
        T.get_by_role('button', name=re.compile('인쇄했어요')).click()
        T.get_by_role('button', name='수업 열기').first.click(); expect(T.locator('.board-canvas')).to_be_visible()
        rid = T.evaluate("async n => (await (await fetch('/dev/read?coll=class_rooms')).json()).docs.find(x => x.data.name === n)?.id", f'퀴즈평가반{os.getpid()}')
        S = []
        for i, nick in enumerate(('별빛', '바다', LOW)):
            s = b.new_context(viewport={'width': 390, 'height': 844}).new_page(); s.set_default_timeout(15000); track(s, '학생' + str(i + 1))
            s.goto(B + '/#code=' + codes[i].replace('-', '')); s.get_by_label('별명').fill(nick); s.get_by_role('button', name='들어가기').click(); expect(s.locator('.board-canvas')).to_be_visible(); S.append(s)
    def open_menu(name):
        T.locator('.add-content').click(); T.locator('.sheet').get_by_role('button', name=name, exact=True).click()
    with Step('퀴즈 만들기'):
        open_menu('퀴즈'); expect(T.locator('.zq-home')).to_be_visible(); measure(T, '퀴즈 홈 처음', tv=True)
        T.get_by_role('button', name=re.compile('직접 만들기')).click(); expect(T.locator('.zq-paper')).to_be_visible(); measure(T, '만들기 보기')
        for kind, label in (('O X', '만들기 OX'), ('짧은 답', '만들기 짧은답'), ('낱말과 뜻', '만들기 낱말')):
            T.locator('.zq-seg').get_by_role('button', name=kind, exact=True).click(); measure(T, label)
        T.locator('.zq-head').get_by_role('button', name='뒤로').click()
        T.get_by_role('button', name=re.compile('자동으로 만들기')).click(); expect(T.locator('.zq-src')).to_be_visible(); measure(T, '자동 만들기')
        T.locator('.zq-src').fill('씨앗은 물을 빨아들인 뒤 싹이 튼다. 싹이 트면 떡잎이 먼저 나온다. 식물은 햇빛을 받아 광합성을 한다. ' * 2)
        T.locator('.zq-import input[type=checkbox]').check(); T.get_by_role('button', name='문제 만들기').click()
        expect(T.locator('.zq-checkcard')).to_have_count(3); measure(T, '문제 확인')
        T.locator('.zq-title').fill('씨앗과 싹')
        T.get_by_role('button', name=re.compile('모두 확인하고 저장')).click()
        T.locator('.zq-mark[aria-pressed=false]').click(); T.get_by_role('button', name='저장하기').click()
        expect(T.locator('.zq-modes')).to_be_visible(); T.get_by_role('button', name='돌아가기').click()
        T.evaluate("async r => (await fetch('/dev/seed-quiz?rid=' + r)).json()", rid)
        pack = T.locator('.zq-pack', has_text='L01 확인 퀴즈'); expect(pack).to_be_visible(); measure(T, '퀴즈 홈 목록', tv=True)
    with Step('다 같이 풀기'):
        pack.get_by_role('button', name='내주기').click(); expect(T.locator('.zq-modes')).to_be_visible(); measure(T, '방식 고르기', tv=True)
        T.get_by_role('button', name=re.compile('낱말 카드')).click(); measure(T, '낱말 카드', tv=True); T.get_by_role('button', name='다른 방식').click()
        T.get_by_role('button', name=re.compile('다 같이 풀기')).click(); T.get_by_role('button', name='60초').click(); measure(T, '시간 고르기', tv=True)
        T.get_by_role('button', name='시작', exact=True).click()
        for i, right in enumerate(RIGHT):
            for s in S: expect(s.locator('.zq-choice:not(:disabled)', has_text=right)).to_be_visible()
            if not i: measure(S[0], '학생 실시간 문제', kid=True); measure(T, '실시간 문제', tv=True)
            S[0].locator('.zq-choice', has_text=right).click()
            (S[1].locator('.zq-choice', has_text=right) if i else S[1].locator('.zq-choice').nth(2)).click()
            S[2].locator('.zq-choice:not(:has-text("' + right + '"))').first.click()
            for s in S: expect(s.locator('.zq-say')).to_contain_text('냈어요')
            if not i: measure(S[0], '학생 낸 뒤', kid=True)
            T.get_by_role('button', name='마감하고 정답 보기').click(); go = T.get_by_role('button', name='다음 문제' if i < 2 else '결과 보기')
            expect(go).to_be_visible(); expect(S[0].locator('.zq.is-revealed')).to_be_visible()
            if not i: measure(T, '정답 공개', tv=True); measure(S[0], '학생 맞힌 뒤', kid=True); measure(S[2], '학생 틀린 뒤', kid=True)
            go.click()
        expect(T.get_by_role('heading', name='퀴즈가 끝났어요')).to_be_visible(); measure(T, '끝난 뒤', tv=True)
        expect(S[2].locator('.zq-score')).to_be_visible(); measure(S[2], '학생 내 결과', kid=True)
        T.get_by_role('button', name='순위 보기').click(); measure(T, '순위', tv=True)
        T.get_by_role('button', name='학생별 결과').click(); expect(T.locator('.zq-res')).to_be_visible(); measure(T, '학생별 결과')
        T.locator('.zq-res .zq-head').get_by_role('button', name='뒤로').click(); T.get_by_role('button', name='끝내기', exact=True).click()
        expect(T.locator('.zq-pack .zq-rate b').first).to_be_visible(); measure(T, '퀴즈 홈 낸 뒤', tv=True)
        pack.get_by_role('button', name='결과 보기').click(); expect(T.locator('.zq-res .zq-stats')).to_be_visible(); measure(T, '결과', tv=True)
        T.locator('.zq-res .zq-head').get_by_role('button', name='뒤로').click()
    with Step('각자 풀기'):
        pack.get_by_role('button', name='내주기').click(); T.get_by_role('button', name=re.compile('각자 풀기')).click(); measure(T, '마감 고르기', tv=True)
        T.get_by_role('button', name='학생에게 내기').click(); q = S[0].locator('.zq-play')
        expect(q.get_by_role('button', name='나중에 풀기')).to_be_visible(); measure(S[0], '학생 각자 문제', kid=True)
        for i, right in enumerate(RIGHT):
            S[0].locator('.zq-choice', has_text=right).click(); S[0].get_by_role('button', name='내기', exact=True).click()
            if not i: expect(q.locator('.zq-say.is-good')).to_be_visible(); measure(S[0], '학생 각자 맞힘', kid=True)
            S[0].get_by_role('button', name='다음 문제' if i < 2 else '다 풀었어요').click()
        S[2].locator('.zq-choice').nth(2).click(); S[2].get_by_role('button', name='내기', exact=True).click(); expect(S[2].locator('.zq-say.is-on')).to_be_visible()
        measure(S[0], '학생 다 푼 뒤', kid=True); measure(T, '각자 풀기 보기', tv=True)
        T.get_by_role('button', name='마감하고 정답 보여 주기').click()
        expect(S[2].get_by_role('heading', name='내 결과')).to_be_visible(timeout=20000); measure(S[2], '학생 다시 보기', kid=True)
        expect(T.locator('.zq-huge', has_text='정답을 보여 줬어요')).to_be_visible(); T.get_by_role('button', name='끝내기', exact=True).click()
        expect(T.locator('.zq-res .zq-stats')).to_be_visible(); measure(T, '각자 풀기 결과', tv=True)
        T.locator('.sheet-head').get_by_role('button', name='닫기').click(); T.locator('.quiz-note').get_by_role('button', name='퀴즈 끝내기').click()
    def play(kind, mode, label):
        with Step(label):
            open_menu('퀴즈 게임'); T.get_by_role('button', name=re.compile('L01 확인 퀴즈')).click(); expect(T.locator('.gh-nicks')).to_contain_text('바다', timeout=20000)
            T.locator(f'[data-kind="{kind}"]').click(); T.locator(mode).click()
            if kind == 'land': measure(T, '게임 고르기'); measure(S[0], '학생 게임 기다리기', kid=True)   # 들어온 학생 명단은 점수가 아니므로 leaks 로 세지 않는다
            T.get_by_role('button', name='시작', exact=True).click(); expect(S[0].locator('.gp-ask button').first).to_be_visible()
            if kind == 'land': measure(S[0], '학생 게임 문제', kid=True)
            for n, s in enumerate(S):
                ask = s.locator('.gp-ask'); expect(ask).to_be_visible(); text = ask.inner_text(); hit = next(r for r in RIGHT if r in text)
                (ask.locator('button', has_text=hit) if n < 2 else ask.locator('button:not(:has-text("' + hit + '"))').first).click()
            expect(S[0].locator('.gl-pick [data-pick]' if kind == 'land' else '.gb-btns button').first).to_be_visible(); measure(S[0], f'학생 {label} 고르기', kid=True)
            for s in S[:2]: s.locator('[data-pick=grow]' if kind == 'land' else '[data-do=float]').click()
            expect(T.locator('.gh-rank li').first).to_be_visible(); T.wait_for_timeout(2500); measure(T, f'{label} 하는 중', tv=True)
            T.locator('.gh-ctl [data-op=end]').click(); T.get_by_role('button', name='정말 끝내기').click(); expect(T.locator('.gh-end')).to_be_visible(); T.wait_for_timeout(1500); measure(T, f'{label} 결과', tv=True)
            expect(S[2].locator('.gp-end')).to_be_visible(); measure(S[2], f'학생 {label} 결과', kid=True)
            T.get_by_role('button', name='수업으로').click()
            for s in S: s.reload(); expect(s.locator('.board-canvas')).to_be_visible()
    play('land', '[data-mode=solo]', '땅따먹기')
    play('boat', '[data-mode=solo]', '방울배')
    play('land', '[data-mode=team][data-teams="3"]', '땅따먹기 팀전')
    b.close()
sc = res['screens']
res['totals'] = tot = {k: sum(s[k] for s in sc.values()) for k in (*KEYS, 'buttons')}
pen = min(30, tot['overflow'] / 10) + sum(tot[k] for k in KEYS[1:-1]) + 10 * (tot['leaks'] + len(res['errors']))
res['score'] = round(max(0, 100 - pen), 1)
os.makedirs(os.path.dirname(OUT) or '.', exist_ok=True)
with open(OUT, 'w', encoding='utf-8', newline='\n') as f: json.dump(res, f, ensure_ascii=False, indent=1); f.write('\n')
print(json.dumps({'score': res['score'], **tot, 'errors': len(res['errors']), 'api': res['api']['calls'], 'steps': res['steps']}, ensure_ascii=False))
for n, s in sc.items():
    bad = {k: s[k] for k in KEYS if s[k]}
    if bad: print(' ', n, bad, s['list'])
for e in res['errors']: print('  화면 오류', e)
if BASE:
    old = json.load(open(BASE, encoding='utf-8')); worse = []
    for n, s in sc.items():
        o = old['screens'].get(n)
        if o: worse += [f'{n} {k} {o[k]} 에서 {s[k]}' for k in KEYS if s[k] > o[k]]
        else: worse += [f'{n} {k} 새 화면인데 {s[k]}' for k in KEYS if s[k]]
    worse += [f'없어진 화면 {n}' for n in old['screens'] if n not in sc]
    if tot['buttons'] > old['totals']['buttons']: print('  참고: 단추 수', old['totals']['buttons'], '에서', tot['buttons'])
    if len(res['errors']) > len(old['errors']): worse.append('화면 오류가 늘었음')
    print('래칫 통과' if not worse else '래칫 실패\n  ' + '\n  '.join(worse)); sys.exit(1 if worse else 0)
