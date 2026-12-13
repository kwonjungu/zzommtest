# 초기 앱 화면 점검: 교사 1명과 학생 2명이 실제 화면으로 수업을 한 바퀴 돈다(흉내 서버, 보안 규칙은 제외).
# 사용: node scripts/dev-fake.js 3310  를 띄운 뒤  python tests/mvp_e2e.py http://localhost:3310 <사진 폴더>
import sys, os, re, fitz, socket, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE, OUT = sys.argv[1], sys.argv[2]
pdf = os.path.join(OUT, "sample.pdf")
d = fitz.open()
for i, c in enumerate([(1, 0.9, 0.8), (0.8, 0.95, 1), (0.85, 1, 0.85)]):
    p = d.new_page(width=800, height=600 if i != 2 else 1000)
    p.draw_rect(p.rect, fill=c)
    p.insert_text((80, 160), f"PAGE {i + 1}", fontsize=80)
d.save(pdf)
pdf2, pdf3 = os.path.join(OUT, "읽기 자료.pdf"), os.path.join(OUT, "활동지.pdf")
for f, c in ((pdf2, (1, 1, 0.7)), (pdf3, (0.9, 0.6, 0.9))):
    d = fitz.open()
    for k in range(2):
        p = d.new_page(width=800, height=600)
        p.draw_rect(p.rect, fill=c)
        p.insert_text((80, 160), f"DOC {k + 1}", fontsize=80)
    d.save(f)
errs, step = [], 0


def shot(pg, name):
    global step
    step += 1
    pg.screenshot(path=os.path.join(OUT, f"{step:02d}-{name}.png"))


def ok(m):
    print("OK ", m)


def watch(pg, who):
    pg.on("pageerror", lambda e: errs.append(f"{who} pageerror {e}"))
    pg.on(
        "console",
        lambda m: (
            errs.append(f"{who} {m.text} {m.location.get('url', '')}")
            if m.type == "error"
            else None
        ),
    )
    pg.on("dialog", lambda x: x.accept())


def ink(pg):  # 판서판에서 펜 자국(진한 점)과 바탕 색
    return pg.evaluate("""() => { const c = document.querySelector('.board-canvas'); const x = c.getContext('2d'); const p = x.getImageData(5, 5, 1, 1).data;
      return { w: c.width, h: c.height, bg: [p[0], p[1], p[2]] } }""")


def audit_followups(browser):
    # 기능을 켠 가짜 서버에서 감사 2회차의 화면 결함을 다시 확인한다.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = os.environ.copy()
    env["CLASS_FEATURES"] = "quiz"
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    proc = subprocess.Popen(
        ["node", "scripts/dev-fake.js", str(port)],
        cwd=root,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        base = f"http://127.0.0.1:{port}"
        until = time.time() + 15
        while time.time() < until:
            try:
                urllib.request.urlopen(base + "/api/health", timeout=1).read()
                break
            except Exception:
                if proc.poll() is not None:
                    raise RuntimeError("기능 켠 가짜 서버가 시작되지 않았어요")
                time.sleep(0.1)
        else:
            raise RuntimeError("기능 켠 가짜 서버가 제때 시작되지 않았어요")

        t = browser.new_context(viewport={"width": 1366, "height": 768}).new_page()
        t.set_default_timeout(10000)
        watch(t, "L01 교사")
        t.goto(base + f"/?dev=loop{os.getpid()}#teacher")
        t.get_by_role("checkbox").check()
        t.get_by_role("button", name="Google 계정으로 로그인").click()
        t.get_by_label("화면 이름").fill("시험 교사")
        t.get_by_role("button", name="저장하고 계속").click()
        t.get_by_label("반 이름").first.fill("고리 시험 반")
        t.get_by_label("학생 수").first.fill("2")
        t.get_by_role("button", name="반 만들기", exact=True).click()
        codes = t.locator(".code-card .code").all_inner_texts()
        t.get_by_role("button", name=re.compile("인쇄했어요")).click()
        t.get_by_role("button", name="수업 열기").click()
        rid = t.evaluate(
            "async () => (await (await fetch('/dev/read?coll=class_rooms')).json()).docs.find(x => x.data.name === '고리 시험 반')?.id"
        )
        assert rid, "가짜 반을 찾지 못했어요"
        seeded = t.evaluate(
            "async rid => (await (await fetch('/dev/seed-quiz?rid=' + encodeURIComponent(rid))).json())",
            rid,
        )
        assert seeded.get("qid"), "고정 퀴즈 자료를 만들지 못했어요"
        lid = t.evaluate(
            "async rid => (await (await fetch('/dev/read?coll=class_lessons')).json()).docs.find(x => x.data.rid === rid && x.data.status === 'live')?.id",
            rid,
        )
        assert lid, "열린 수업을 찾지 못했어요"

        s = browser.new_context(viewport={"width": 390, "height": 844}).new_page()
        s.set_default_timeout(10000)
        watch(s, "L01 학생")
        s.goto(base + "/#code=" + codes[0].replace("-", ""))
        s.get_by_label("별명").fill("별빛")
        s.get_by_role("button", name="들어가기").click()
        expect(s.locator(".board-canvas")).to_be_visible()
        t.locator(".add-content").click()
        t.locator(".sheet").get_by_role("button", name="퀴즈 게임").click()
        t.get_by_role("button", name=re.compile("L01 확인 퀴즈")).click()
        t.locator('[data-kind="land"]').click()
        t.locator('[data-mode="solo"]').click()
        t.get_by_role("button", name="시작", exact=True).click()
        s.locator(".gp-ask button").first.click()
        s.locator('.gl-pick [data-pick="grow"]').click()
        t.wait_for_function(
            """async lid => {
          const j = await (await fetch('/dev/read?doc=' + encodeURIComponent(`class_lessons/${lid}/quiz/board`))).json();
          return (j.data?.recent || []).length > 0;
        }""",
            arg=lid,
            timeout=10000,
        )
        board = t.evaluate(
            "async lid => (await (await fetch('/dev/read?doc=' + encodeURIComponent(`class_lessons/${lid}/quiz/board`))).json()).data",
            lid,
        )
        assert "names" not in board, "개인전 땅 지도에 별명 목록이 있어요"
        assert all("at" not in x and "ix" not in x for x in board.get("recent", [])), (
            "땅따먹기 소식에서 별명과 자리 연결이 보여요"
        )
        assert all("ix" not in x for x in board.get("top", [])), (
            "땅따먹기 순위에서 자리 번호가 보여요"
        )
        ok("땅따먹기 개인전은 별명과 땅 자리 연결 없음")
        t.locator('.gh-ctl [data-op="end"]').click()
        t.get_by_role("button", name="정말 끝내기").click()
        expect(t.locator(".gh-end")).to_be_visible(timeout=10000)
        expect(s.locator(".gp-cover")).to_be_hidden(timeout=10000)
        expect(s.locator(".gp-end")).to_be_visible(timeout=10000)
        ok("게임이 끝나면 학생 덮개가 닫히고 끝 화면 표시")
        t.locator(".gh-endbtn").get_by_role("button", name="수업으로").click()
        s.reload()
        expect(s.locator(".board-canvas")).to_be_visible(timeout=10000)

        t.locator(".add-content").click()
        t.locator(".sheet").get_by_role("button", name="퀴즈", exact=True).click()
        pack = t.locator(".zq-pack", has_text="L01 확인 퀴즈")
        pack.get_by_role("button", name="내주기").click()
        t.get_by_role("button", name="각자 풀기").click()
        t.get_by_role("button", name="학생에게 내기").click()
        expect(s.locator(".zq-play")).to_be_visible(timeout=10000)
        s.locator(".zq-choices button").nth(1).click()
        s.get_by_role("button", name="내기", exact=True).click()
        expect(s.locator(".zq-play")).to_contain_text(
            "정답과 풀이는 마감 뒤에 알려 줘요.", timeout=10000
        )
        assert s.locator(".zq-play .zq-why").count() == 0
        assert all(
            not text for text in s.locator(".zq-play .zq-tags").all_inner_texts()
        )
        assert "정답-해바라기" not in t.locator(".zq-host").inner_text(), (
            "마감 전 교사 화면에 정답이 보여요"
        )
        assert t.locator(".zq-host .zq-others").count() == 0, (
            "마감 전 교사 화면에 답 분포가 보여요"
        )
        ok("각자 풀기 마감 전 교사와 학생 화면에서 정답 가림")
        s.close()
        t.close()
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


with sync_playwright() as pw:
    b = pw.chromium.launch()
    expect.set_options(timeout=8000)
    T = b.new_context(viewport={"width": 1366, "height": 768}).new_page()
    T.set_default_timeout(10000)
    watch(T, "교사")
    T.goto(BASE + f"/?dev=e{os.getpid()}#teacher")
    T.get_by_role("checkbox").check()
    T.get_by_role("button", name="Google 계정으로 로그인").click()
    T.get_by_label("화면 이름").fill("시험 교사")
    T.get_by_role("button", name="저장하고 계속").click()
    T.get_by_label("반 이름").first.fill("시험 반")
    T.get_by_label("학생 수").first.fill("3")
    T.get_by_role("button", name="반 만들기", exact=True).click()
    expect(T.locator(".code-card")).to_have_count(3)
    codes = T.locator(".code-card .code").all_inner_texts()
    ok("반 만들기와 코드 카드")
    T.get_by_role("button", name=re.compile("인쇄했어요")).click()
    T.get_by_role("button", name="수업 열기").click()
    open_docs = lambda: (
        T.locator(".add-content").click(),
        T.get_by_role("button", name="문서와 그림").click(),
    )
    card = lambda n: (
        T.locator(".content-card", has_text=n).locator(".content-main").first
    )
    expect(T.locator(".run-bar")).to_be_visible()
    expect(T.locator(".board-canvas")).to_be_visible()
    shot(T, "교사-빈수업")
    T.locator(".add-content").click()
    expect(T.locator(".sheet")).not_to_contain_text("퀴즈")
    T.locator(".sheet").get_by_role("button", name="닫기").click()
    ok("기능을 끄면 퀴즈 메뉴 숨김")
    S = []
    for i, (w, h, nick) in enumerate([(1366, 700, "별빛"), (390, 844, "바다")]):
        s = b.new_context(viewport={"width": w, "height": h}).new_page()
        s.set_default_timeout(10000)
        watch(s, f"학생{i + 1}")
        s.goto(BASE + "/#code=" + codes[i].replace("-", ""))
        s.get_by_label("별명").fill(nick)
        s.get_by_role("button", name="들어가기").click()
        expect(s.locator(".board-canvas")).to_be_visible()
        S.append(s)
    ok("학생 2명 입장")
    open_docs()
    T.locator(".mu-file").set_input_files(pdf)
    expect(T.locator(".mu-page")).to_have_count(3, timeout=60000)
    shot(T, "교사-올리기")
    T.locator(".mu-footer input").check()
    T.get_by_role("button", name=re.compile("수업에 올리기")).click()
    expect(T.locator(".run-where")).to_contain_text("1 / 3쪽", timeout=20000)
    ok("PDF 3쪽 올리고 첫 쪽 자동 표시")
    for s in S:
        s.wait_for_function(
            "() => { const c = document.querySelector('.board-canvas'); const p = c.getContext('2d').getImageData(5,5,1,1).data; return p[2] < 230 && p[0] > 240 }",
            timeout=8000,
        )
    ok("학생 화면에 1쪽 그림")
    shot(T, "교사-1쪽")
    shot(S[0], "학생1-1쪽")
    shot(S[1], "학생2-1쪽")
    bx = T.locator(".board-canvas").bounding_box()
    T.mouse.move(bx["x"] + bx["width"] * 0.2, bx["y"] + 60)
    T.mouse.down()
    for k in range(12):
        T.mouse.move(bx["x"] + bx["width"] * (0.2 + k * 0.04), bx["y"] + 60 + k * 8)
    T.mouse.up()
    n0 = S[0].evaluate(
        "() => document.querySelector('.board-canvas').toDataURL().length"
    )
    S[0].wait_for_timeout(1500)
    n1 = S[0].evaluate(
        "() => document.querySelector('.board-canvas').toDataURL().length"
    )
    print("    판서 전후 그림 크기", n0, n1)
    shot(S[0], "학생1-판서")
    # 되돌리기, 지우개: 학생 화면에서도 사라지는지 저장된 선 수로 본다
    lid = T.evaluate(
        "async () => (await (await fetch('/dev/read?coll=class_lessons')).json()).docs.filter(d => d.data.status === 'live').sort((a, b) => b.data.openedAt - a.data.openedAt)[0].id"
    )
    count = lambda: T.evaluate(
        "async l => (await (await fetch('/dev/read?coll=class_lessons/' + l + '/strokes')).json()).docs.length",
        lid,
    )

    def line(pg, y):
        bb = pg.locator(".board-canvas").bounding_box()
        pg.mouse.move(bb["x"] + bb["width"] * 0.3, bb["y"] + bb["height"] * y)
        pg.mouse.down()
        pg.mouse.move(bb["x"] + bb["width"] * 0.7, bb["y"] + bb["height"] * y, steps=12)
        pg.mouse.up()

    assert count() == 1
    line(T, 0.8)
    T.get_by_role("button", name="되돌리기").click()
    T.wait_for_timeout(1500)
    assert count() == 1, count()
    ok("되돌리기: 방금 그린 선만 사라짐")
    line(T, 0.85)
    line(S[0], 0.65)
    T.wait_for_timeout(1500)
    assert count() == 3, count()

    def rub(pg, y):
        pg.get_by_role("button", name="지우개").click()
        bb = pg.locator(".board-canvas").bounding_box()
        pg.mouse.move(bb["x"] + bb["width"] * 0.5, bb["y"] + bb["height"] * (y - 0.06))
        pg.mouse.down()
        pg.mouse.move(
            bb["x"] + bb["width"] * 0.5, bb["y"] + bb["height"] * (y + 0.06), steps=14
        )
        pg.mouse.up()
        pg.wait_for_timeout(900)

    rub(S[0], 0.85)
    assert count() == 3
    ok("학생 지우개는 선생님 선을 못 지움")
    rub(S[0], 0.65)
    assert count() == 2, count()
    rub(T, 0.85)
    assert count() == 1, count()
    ok("지우개: 자기 선, 선생님은 모두")
    T.locator(".board-tools .tool").nth(2).click()
    T.locator("body").press("ArrowRight")
    expect(T.locator(".run-where")).to_contain_text("2 / 3쪽")
    T.keyboard.press("PageUp")
    expect(T.locator(".run-where")).to_contain_text("1 / 3쪽")
    ok("화살표와 리모컨 키로 넘기기")
    T.wait_for_timeout(800)
    assert "다른 쪽" not in T.locator(".side").inner_text()
    ok("넘긴 직후 다른 쪽 표시 없음")
    T.locator(".seat").nth(0).click()
    expect(T.locator(".seat-menu")).to_be_visible()
    shot(T, "교사-좌석메뉴")
    T.locator(".seat-menu").get_by_role("button", name="닫기").click()
    T.locator(".more summary").click()
    T.get_by_role("button", name="TV 화면으로 크게").click()
    T.wait_for_timeout(600)
    shot(T, "교사-크게")
    T.get_by_role("button", name="원래대로").click()
    T.get_by_role("button", name="다음", exact=True).click()
    expect(T.locator(".run-where")).to_contain_text("2 / 3쪽")
    S[0].wait_for_function(
        "() => { const p = document.querySelector('.board-canvas').getContext('2d').getImageData(5,5,1,1).data; return p[0] < 230 && p[2] > 240 }",
        timeout=8000,
    )
    ok("다음을 누르면 학생도 2쪽")
    # 문서 두 개를 한꺼번에 더 넣고 왔다 갔다
    open_docs()
    T.locator(".mu-file").set_input_files([pdf2, pdf3])
    for _ in range(2):
        expect(T.locator(".mu-page")).to_have_count(2, timeout=30000)
        T.locator(".mu-footer input").check()
        T.get_by_role("button", name=re.compile("수업에 올리기")).click()
        expect(T.locator(".mu-page")).to_have_count(0, timeout=20000)
    expect(T.locator(".content-card")).to_have_count(3, timeout=20000)
    expect(T.locator(".run-where")).to_contain_text("2 / 3쪽")
    ok("수업 중 문서 두 개 더 넣기, 보던 쪽은 그대로")
    card("활동지").click()
    expect(T.locator(".run-where")).to_contain_text("1 / 2쪽")
    S[0].wait_for_function(
        "() => { const p = document.querySelector('.board-canvas').getContext('2d').getImageData(5,5,1,1).data; return p[1] < 200 }",
        timeout=8000,
    )
    ok("문서 탭을 누르면 학생도 그 문서로")
    expect(T.locator(".content-page")).to_have_count(2)
    T.locator(".content-page").nth(1).click()
    expect(T.locator(".run-where")).to_contain_text("2 / 2쪽")
    T.wait_for_timeout(600)
    shot(T, "교사-문서탭")
    card("sample").click()
    expect(T.locator(".run-where")).to_contain_text("2 / 3쪽")
    ok("돌아오면 보던 2쪽")
    # 다른 과목을 열어 준비해도 학생 화면은 그대로, 띄우기를 눌러야 바뀐다
    T.get_by_role("button", name="과목 추가").click()
    T.locator(".sheet").get_by_role("button", name="수학", exact=True).click()
    T.locator(".add-content").click()
    T.get_by_role("button", name="빈 칠판").click()
    expect(T.locator(".content-card")).to_have_count(1)
    expect(T.locator(".run-where")).to_contain_text("2 / 3쪽")
    expect(T.locator(".live-note:not(.quiz-note)")).to_be_visible()
    ok("다른 과목을 준비하는 동안 학생은 그대로")
    T.get_by_role("button", name="학생에게 띄우기").click()
    expect(T.locator(".run-where")).to_contain_text("빈 칠판")
    S[0].wait_for_function(
        "() => { const p = document.querySelector('.board-canvas').getContext('2d').getImageData(5,5,1,1).data; return p[3] === 0 || p[0] + p[1] + p[2] === 765 }",
        timeout=8000,
    )
    ok("띄우면 학생도 빈 칠판")
    T.locator(".subject-tab").first.click()
    card("sample").click()
    T.get_by_role("button", name="학생에게 띄우기").click()
    expect(T.locator(".run-where")).to_contain_text("2 / 3쪽")
    ok("과목으로 돌아오면 보던 쪽")
    # 질문: 보기 고르기
    T.get_by_role("button", name="지금 질문", exact=True).click()
    T.get_by_label("질문", exact=True).fill("가장 좋아하는 과일은?")
    T.get_by_label("보기 1").fill("사과")
    T.get_by_label("보기 2").fill("배")
    T.get_by_role("button", name="보기 더하기").click()
    T.get_by_label("보기 3").fill("귤")
    shot(T, "교사-질문만들기")
    T.get_by_role("button", name="지금 띄우기").click()
    for i, s in enumerate(S):
        expect(s.locator(".poll-choice")).to_have_count(3, timeout=8000)
        if i:
            shot(s, "학생2-질문")
        s.locator(".poll-choice").nth(i).click()
        expect(s.locator(".question-box")).to_contain_text("답을 냈어요")
    ok("질문 띄우고 두 학생이 답함")
    expect(T.locator(".run-question")).to_contain_text("2명", timeout=8000)
    shot(T, "교사-집계")
    expect(T.locator(".seat-done")).to_have_count(2)
    T.get_by_role("button", name="활동 결과").click()
    expect(T.locator(".act-table")).not_to_contain_text("사과")
    T.get_by_role("button", name="학생별 답 보기").click()
    expect(T.locator(".act-table")).to_contain_text("사과")
    expect(T.locator(".act-table")).to_contain_text("배")
    T.locator(".act-q").first.click()
    T.wait_for_timeout(400)
    shot(T, "교사-활동결과")
    T.locator(".act").get_by_role("button", name="닫기").click()
    ok("누가 답했는지와 활동 결과 표")
    assert "명 답함" not in S[0].locator(".question-box").inner_text()
    ok("공개 전 학생 화면에 집계 없음")
    T.get_by_role("button", name="결과 보여 주기").click()
    expect(S[0].locator(".question-box")).to_contain_text("2명 답함", timeout=8000)
    shot(S[0], "학생1-결과")
    ok("결과 공개")
    # 짧은 글
    T.get_by_role("button", name="지금 질문", exact=True).click()
    T.get_by_label("질문", exact=True).fill("한 줄 느낌")
    T.get_by_role("button", name="짧은 글").click()
    T.get_by_role("button", name="지금 띄우기").click()
    for s, v in zip(S, ["재미있어요", "어려워요"]):
        s.locator(".poll-input").fill(v)
        s.locator(".poll-send").click()
        expect(s.locator(".question-box")).to_contain_text("답을 냈어요")
    T.locator(".run-picks label", has_text="재미있어요").locator("input").check(
        timeout=8000
    )
    T.wait_for_timeout(3500)
    assert (
        T.locator(".run-picks label", has_text="재미있어요")
        .locator("input")
        .is_checked()
    )
    T.get_by_role("button", name="결과 보여 주기").click()
    expect(S[0].locator(".question-box")).to_contain_text("재미있어요", timeout=8000)
    assert "어려워요" not in S[0].locator(".question-box").inner_text()
    ok("짧은 글은 고른 답만 공개")
    expect(T.locator(".content-card")).to_have_count(6)
    shot(T, "교사-순서")
    T.get_by_role("button", name="다음", exact=True).click()
    expect(T.locator(".run-where")).to_contain_text("3 / 3쪽")
    expect(S[0].locator(".question-box")).to_be_hidden(timeout=8000)
    S[0].wait_for_timeout(1200)
    shot(S[0], "학생1-3쪽")
    shot(S[1], "학생2-3쪽")
    ok("쪽으로 넘어가면 질문 판이 닫힘")
    S[0].reload()
    expect(S[0].locator(".board-canvas")).to_be_visible(timeout=8000)
    S[0].wait_for_timeout(1000)
    shot(S[0], "학생1-새로고침")
    ok("학생 새로 고침 뒤 이어 들어옴")
    T.reload()
    T.get_by_role("button", name="수업으로 가기").click()
    expect(T.locator(".run-where")).to_contain_text("3 / 3쪽", timeout=8000)
    expect(T.locator(".content-card", has_text="읽기 자료")).to_have_count(1)
    ok("교사 새로 고침 뒤 이어 감")
    T.locator(".more summary").click()
    T.get_by_role("button", name="수업 닫기").click()
    for s in S:
        expect(s.get_by_role("heading", name="수업이 끝났어요")).to_be_visible(
            timeout=8000
        )
    ok("수업 닫으면 학생 화면도 끝남")
    T.get_by_role("button", name="수업 열기").click()
    open_docs()
    expect(T.locator(".lib-doc")).to_have_count(3)
    shot(T, "교사-가져오기")
    T.locator(".lib-doc", has_text="읽기 자료").click()
    expect(T.locator(".run-where")).to_contain_text("1 / 2쪽", timeout=15000)
    T.wait_for_function(
        "() => { const p = document.querySelector('.board-canvas').getContext('2d').getImageData(5,5,1,1).data; return p[0] > 240 && p[2] < 200 }",
        timeout=8000,
    )
    ok("지난 수업 문서 가져오기")
    audit_followups(b)
    b.close()
real = [e for e in errs if "pageerror" in e]
print("콘솔 오류", len(errs))
[print("  ", e[:220]) for e in errs[:15]]
if [e for e in errs if "pageerror" in e]:
    sys.exit(1)  # 화면 오류가 나면 실패로 끝낸다(감사 E L1)
