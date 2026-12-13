# 초기 앱 화면 점검: 교사 1명과 학생 2명이 실제 화면으로 수업을 한 바퀴 돈다(흉내 서버, 보안 규칙은 제외).
# 사용: node scripts/dev-fake.js 3310  를 띄운 뒤  python tests/mvp_e2e.py http://localhost:3310 <사진 폴더>
import sys, os, re, fitz
from playwright.sync_api import sync_playwright, expect
BASE, OUT = sys.argv[1], sys.argv[2]
pdf = os.path.join(OUT, 'sample.pdf')
d = fitz.open()
for i, c in enumerate([(1, .9, .8), (.8, .95, 1), (.85, 1, .85)]):
    p = d.new_page(width=800, height=600 if i != 2 else 1000)
    p.draw_rect(p.rect, fill=c); p.insert_text((80, 160), f'PAGE {i+1}', fontsize=80)
d.save(pdf)
pdf2, pdf3 = os.path.join(OUT, '읽기 자료.pdf'), os.path.join(OUT, '활동지.pdf')
for f, c in ((pdf2, (1, 1, .7)), (pdf3, (.9, .6, .9))):
    d = fitz.open()
    for k in range(2): p = d.new_page(width=800, height=600); p.draw_rect(p.rect, fill=c); p.insert_text((80, 160), f'DOC {k+1}', fontsize=80)
    d.save(f)
errs, step = [], 0
def shot(pg, name):
    global step; step += 1
    pg.screenshot(path=os.path.join(OUT, f'{step:02d}-{name}.png'))
def ok(m): print('OK ', m)
def watch(pg, who):
    pg.on('pageerror', lambda e: errs.append(f'{who} pageerror {e}'))
    pg.on('console', lambda m: errs.append(f'{who} {m.text} {m.location.get("url","")}') if m.type == 'error' else None)
    pg.on('dialog', lambda x: x.accept())
def ink(pg):   # 판서판에서 펜 자국(진한 점)과 바탕 색
    return pg.evaluate('''() => { const c = document.querySelector('.board-canvas'); const x = c.getContext('2d'); const p = x.getImageData(5, 5, 1, 1).data;
      return { w: c.width, h: c.height, bg: [p[0], p[1], p[2]] } }''')
with sync_playwright() as pw:
    b = pw.chromium.launch()
    expect.set_options(timeout=8000)
    T = b.new_context(viewport={'width': 1366, 'height': 768}).new_page(); T.set_default_timeout(10000); watch(T, '교사')
    T.goto(BASE + f'/?dev=e{os.getpid()}#teacher')
    T.get_by_role('checkbox').check(); T.locator('button.btn-primary').first.click()
    T.get_by_label('화면 이름').fill('시험 교사'); T.get_by_role('button', name='저장하고 계속').click()
    T.get_by_label('반 이름').first.fill('시험 반'); T.get_by_label('학생 수').first.fill('3'); T.get_by_role('button', name='반 만들기', exact=True).click()
    expect(T.locator('.code-card')).to_have_count(3)
    codes = T.locator('.code-card .code').all_inner_texts(); ok('반 만들기와 코드 카드')
    T.get_by_role('button', name=re.compile('인쇄했어요')).click()
    T.get_by_role('button', name='수업 열기').click()
    expect(T.locator('.run-bar')).to_be_visible(); expect(T.locator('.board-canvas')).to_be_visible(); shot(T, '교사-빈수업')
    S = []
    for i, (w, h, nick) in enumerate([(1366, 700, '별빛'), (390, 844, '바다')]):
        s = b.new_context(viewport={'width': w, 'height': h}).new_page(); s.set_default_timeout(10000); watch(s, f'학생{i+1}')
        s.goto(BASE + '/#code=' + codes[i].replace('-', ''))
        s.get_by_label('별명').fill(nick); s.get_by_role('button', name='좋아요').click()
        expect(s.locator('.board-canvas')).to_be_visible(); S.append(s)
    ok('학생 2명 입장')
    T.get_by_role('button', name='문서 넣기').click()
    T.locator('.mu-file').set_input_files(pdf)
    expect(T.locator('.mu-page')).to_have_count(3, timeout=60000); shot(T, '교사-올리기')
    T.locator('.mu-footer input').check(); T.get_by_role('button', name=re.compile('수업에 올리기')).click()
    expect(T.locator('.run-where')).to_contain_text('1 / 3쪽', timeout=20000); ok('PDF 3쪽 올리고 첫 쪽 자동 표시')
    for s in S: s.wait_for_function("() => { const c = document.querySelector('.board-canvas'); const p = c.getContext('2d').getImageData(5,5,1,1).data; return p[2] < 230 && p[0] > 240 }", timeout=8000)
    ok('학생 화면에 1쪽 그림'); shot(T, '교사-1쪽'); shot(S[0], '학생1-1쪽'); shot(S[1], '학생2-1쪽')
    bx = T.locator('.board-canvas').bounding_box()
    T.mouse.move(bx['x'] + bx['width'] * .2, bx['y'] + 60); T.mouse.down()
    for k in range(12): T.mouse.move(bx['x'] + bx['width'] * (.2 + k * .04), bx['y'] + 60 + k * 8)
    T.mouse.up()
    n0 = S[0].evaluate("() => document.querySelector('.board-canvas').toDataURL().length"); S[0].wait_for_timeout(1500)
    n1 = S[0].evaluate("() => document.querySelector('.board-canvas').toDataURL().length"); print('    판서 전후 그림 크기', n0, n1)
    shot(S[0], '학생1-판서')
    # 되돌리기, 지우개: 학생 화면에서도 사라지는지 저장된 선 수로 본다
    lid = T.evaluate("async () => (await (await fetch('/dev/read?coll=class_lessons')).json()).docs.filter(d => d.data.status === 'live').sort((a, b) => b.data.openedAt - a.data.openedAt)[0].id")
    count = lambda: T.evaluate("async l => (await (await fetch('/dev/read?coll=class_lessons/' + l + '/strokes')).json()).docs.length", lid)
    def line(pg, y):
        bb = pg.locator('.board-canvas').bounding_box(); pg.mouse.move(bb['x'] + bb['width'] * .3, bb['y'] + bb['height'] * y); pg.mouse.down(); pg.mouse.move(bb['x'] + bb['width'] * .7, bb['y'] + bb['height'] * y, steps=12); pg.mouse.up()
    assert count() == 1; line(T, .8); T.get_by_role('button', name='되돌리기').click(); T.wait_for_timeout(1500); assert count() == 1, count(); ok('되돌리기: 방금 그린 선만 사라짐')
    line(T, .85); line(S[0], .65); T.wait_for_timeout(1500); assert count() == 3, count()
    def rub(pg, y):
        pg.get_by_role('button', name='지우개').click(); bb = pg.locator('.board-canvas').bounding_box(); pg.mouse.move(bb['x'] + bb['width'] * .5, bb['y'] + bb['height'] * (y - .06)); pg.mouse.down(); pg.mouse.move(bb['x'] + bb['width'] * .5, bb['y'] + bb['height'] * (y + .06), steps=14); pg.mouse.up(); pg.wait_for_timeout(900)
    rub(S[0], .85); assert count() == 3; ok('학생 지우개는 선생님 선을 못 지움')
    rub(S[0], .65); assert count() == 2, count(); rub(T, .85); assert count() == 1, count(); ok('지우개: 자기 선, 선생님은 모두')
    T.locator('.board-tools .tool').nth(2).click()
    T.locator('body').press('ArrowRight'); expect(T.locator('.run-where')).to_contain_text('2 / 3쪽'); T.keyboard.press('PageUp'); expect(T.locator('.run-where')).to_contain_text('1 / 3쪽'); ok('화살표와 리모컨 키로 넘기기')
    T.wait_for_timeout(800); assert '다른 쪽' not in T.locator('.side').inner_text(); ok('넘긴 직후 다른 쪽 표시 없음')
    T.locator('.seat').nth(0).click(); expect(T.locator('.seat-menu')).to_be_visible(); shot(T, '교사-좌석메뉴'); T.locator('.seat-menu').get_by_role('button', name='닫기').click()
    T.get_by_role('button', name='크게 보기').click(); T.wait_for_timeout(600); shot(T, '교사-크게'); T.get_by_role('button', name='원래대로').click()
    T.get_by_role('button', name='다음 ▶').click(); expect(T.locator('.run-where')).to_contain_text('2 / 3쪽')
    S[0].wait_for_function("() => { const p = document.querySelector('.board-canvas').getContext('2d').getImageData(5,5,1,1).data; return p[0] < 230 && p[2] > 240 }", timeout=8000); ok('다음을 누르면 학생도 2쪽')
    # 문서 두 개를 한꺼번에 더 넣고 왔다 갔다
    T.get_by_role('button', name='문서 넣기').click(); T.locator('.mu-file').set_input_files([pdf2, pdf3])
    for _ in range(2):
        expect(T.locator('.mu-page')).to_have_count(2, timeout=30000); T.locator('.mu-footer input').check()
        T.get_by_role('button', name=re.compile('수업에 올리기')).click(); expect(T.locator('.mu-page')).to_have_count(0, timeout=20000)
    expect(T.locator('.doc-tab')).to_have_count(3, timeout=20000); expect(T.locator('.run-where')).to_contain_text('2 / 3쪽'); ok('수업 중 문서 두 개 더 넣기, 보던 쪽은 그대로')
    T.locator('.doc-tab').nth(2).click(); expect(T.locator('.run-where')).to_contain_text('1 / 2쪽')
    S[0].wait_for_function("() => { const p = document.querySelector('.board-canvas').getContext('2d').getImageData(5,5,1,1).data; return p[1] < 200 }", timeout=8000); ok('문서 탭을 누르면 학생도 그 문서로')
    T.locator('.doc-tab').nth(2).click(); expect(T.locator('.doc-page')).to_have_count(2); T.locator('.doc-page').nth(1).click(); expect(T.locator('.run-where')).to_contain_text('2 / 2쪽'); T.wait_for_timeout(600); shot(T, '교사-문서탭')
    T.locator('.doc-tab').nth(0).click(); expect(T.locator('.run-where')).to_contain_text('2 / 3쪽'); ok('돌아오면 보던 2쪽')
    T.locator('.doc-tab').nth(2).click(); expect(T.locator('.run-where')).to_contain_text('2 / 2쪽'); T.locator('.doc-tab').nth(0).click(); expect(T.locator('.run-where')).to_contain_text('2 / 3쪽')
    T.locator('.doc-tab').nth(0).click()
    # 질문: 보기 고르기
    T.get_by_role('button', name='지금 질문하기').click()
    T.get_by_label('질문', exact=True).fill('가장 좋아하는 과일은?'); T.get_by_label('보기', exact=True).fill('사과, 배, 귤'); shot(T, '교사-질문만들기')
    T.get_by_role('button', name='지금 띄우기').click()
    for i, s in enumerate(S):
        expect(s.locator('.poll-choice')).to_have_count(3, timeout=8000)
        if i: shot(s, '학생2-질문')
        s.locator('.poll-choice').nth(i).click(); expect(s.locator('.question-box')).to_contain_text('답을 냈어요')
    ok('질문 띄우고 두 학생이 답함')
    expect(T.locator('.run-question')).to_contain_text('2명', timeout=8000); shot(T, '교사-집계')
    assert '명 답함' not in S[0].locator('.question-box').inner_text(); ok('공개 전 학생 화면에 집계 없음')
    T.get_by_role('button', name='결과 보여 주기').click(); expect(S[0].locator('.question-box')).to_contain_text('2명 답함', timeout=8000); shot(S[0], '학생1-결과'); ok('결과 공개')
    # 짧은 글
    T.get_by_role('button', name='지금 질문하기').click(); T.get_by_label('질문', exact=True).fill('한 줄 느낌'); T.get_by_label('답하는 방법').select_option('short')
    T.get_by_role('button', name='지금 띄우기').click()
    for s, v in zip(S, ['재미있어요', '어려워요']):
        s.locator('.poll-input').fill(v); s.locator('.poll-send').click(); expect(s.locator('.question-box')).to_contain_text('답을 냈어요')
    T.locator('.run-picks label', has_text='재미있어요').locator('input').check(timeout=8000); T.wait_for_timeout(3500)
    assert T.locator('.run-picks label', has_text='재미있어요').locator('input').is_checked(); T.get_by_role('button', name='결과 보여 주기').click()
    expect(S[0].locator('.question-box')).to_contain_text('재미있어요', timeout=8000); assert '어려워요' not in S[0].locator('.question-box').inner_text(); ok('짧은 글은 고른 답만 공개')
    T.get_by_role('button', name='수업 순서').click(); expect(T.locator('.plan-item')).to_have_count(9); T.wait_for_timeout(800); shot(T, '교사-순서')
    T.locator('.run-panel:not(.run-question)').get_by_role('button', name='닫기').click()
    T.get_by_role('button', name='다음 ▶').click(); expect(T.locator('.run-where')).to_contain_text('3 / 3쪽'); expect(S[0].locator('.question-box')).to_be_hidden(timeout=8000); S[0].wait_for_timeout(1200); shot(S[0], '학생1-3쪽'); shot(S[1], '학생2-3쪽'); ok('쪽으로 넘어가면 질문 판이 닫힘')
    S[0].reload(); expect(S[0].locator('.board-canvas')).to_be_visible(timeout=8000); S[0].wait_for_timeout(1000); shot(S[0], '학생1-새로고침'); ok('학생 새로 고침 뒤 이어 들어옴')
    T.reload(); T.get_by_role('button', name='수업으로 가기').click(); expect(T.locator('.run-where')).to_contain_text('3 / 3쪽', timeout=8000); expect(T.locator('.doc-tab').nth(1)).to_contain_text('읽기 자료'); ok('교사 새로 고침 뒤 이어 감')
    T.get_by_role('button', name='수업 닫기').click()
    for s in S: expect(s.get_by_role('heading', name='수업이 끝났어요')).to_be_visible(timeout=8000)
    ok('수업 닫으면 학생 화면도 끝남')
    T.get_by_role('button', name='수업 열기').click(); T.get_by_role('button', name='문서 넣기').click(); expect(T.locator('.lib-list .doc-tab')).to_have_count(3); shot(T, '교사-가져오기')
    T.locator('.lib-list .doc-tab', has_text='읽기 자료').click(); expect(T.locator('.run-where')).to_contain_text('1 / 2쪽', timeout=15000)
    T.wait_for_function("() => { const p = document.querySelector('.board-canvas').getContext('2d').getImageData(5,5,1,1).data; return p[0] > 240 && p[2] < 200 }", timeout=8000); ok('지난 수업 문서 가져오기'); b.close()
print('콘솔 오류', len(errs)); [print('  ', e[:220]) for e in errs[:15]]
