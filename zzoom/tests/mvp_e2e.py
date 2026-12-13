# 초기 앱 화면 점검: 교사 1명과 학생 2명이 실제 화면으로 수업을 한 바퀴 돈다(흉내 서버, 보안 규칙은 제외).
# 사용: node scripts/dev-fake.js 3310  를 띄운 뒤  python tests/mvp_e2e.py http://localhost:3310 <사진 폴더>
import sys, os, re, fitz, socket, subprocess, tempfile, time, urllib.request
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
        expect(t.locator(".code-card")).to_have_count(2, timeout=10000)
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


def prep_flow(browser):
    # L02: 수업 전 준비, 미리 보기, 가져오기와 남겨 두기 선택을 화면으로 확인한다.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    proc = subprocess.Popen(
        ["node", "scripts/dev-fake.js", str(port)],
        cwd=root,
        env=os.environ.copy(),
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
                    raise RuntimeError("준비함 시험 서버가 시작되지 않았어요")
                time.sleep(0.1)
        else:
            raise RuntimeError("준비함 시험 서버가 제때 시작되지 않았어요")

        with tempfile.TemporaryDirectory(prefix="zzoom-prep-") as folder:
            pdf = os.path.join(folder, "준비 자료.pdf")
            doc = fitz.open()
            for i in range(2):
                page = doc.new_page(width=800, height=600)
                page.draw_rect(page.rect, fill=(0.9, 0.9 - i * 0.15, 1))
                page.insert_text((80, 140), f"PREP PAGE {i + 1}", fontsize=64)
            doc.save(pdf)

            t = browser.new_context(viewport={"width": 1366, "height": 768}).new_page()
            t.set_default_timeout(12000)
            watch(t, "L02 준비함 교사")
            t.on("dialog", lambda dialog: dialog.accept())
            t.goto(base + f"/?dev=prep{os.getpid()}#teacher")
            t.get_by_role("checkbox").check()
            t.get_by_role("button", name="Google 계정으로 로그인").click()
            t.get_by_label("화면 이름").fill("시험 교사")
            t.get_by_role("button", name="저장하고 계속").click()
            t.get_by_label("반 이름").first.fill("L02 준비 반")
            t.get_by_label("학생 수").first.fill("2")
            t.get_by_role("button", name="반 만들기", exact=True).click()
            expect(t.locator(".code-card")).to_have_count(2, timeout=10000)
            codes = t.locator(".code-card .code").all_inner_texts()
            t.get_by_role("button", name=re.compile("인쇄했어요")).click()
            t.get_by_role("button", name="수업 준비", exact=True).click()

            expect(t.locator(".prep-preview")).to_contain_text(
                "수업에 쓸 문서와 질문을 미리 담아 두세요."
            )
            assert t.locator(".run-bar").count() == 0
            assert t.get_by_role("button", name="지금 질문").count() == 0
            t.locator(".add-content").click()
            t.locator(".sheet").get_by_role("button", name="문서와 그림").click()
            t.locator(".mu-file").set_input_files(pdf)
            expect(t.locator(".mu-page")).to_have_count(2, timeout=30000)
            t.locator(".mu-footer input").check()
            t.get_by_role(
                "button", name=re.compile("준비함에 넣기|수업에 올리기")
            ).click()
            expect(t.locator(".prep-preview img")).to_be_visible(timeout=15000)
            t.locator(".add-content").click()
            t.locator(".sheet").get_by_role("button", name="질문", exact=True).click()
            t.get_by_role("button", name="이해했나요?").click()
            question_card = t.locator(".content-card", has_text="이해했나요?")
            expect(question_card).to_have_count(1)
            question_card.locator(".content-main").click()
            expect(t.locator(".prep-preview")).to_contain_text("이해했나요?")
            expect(t.locator("#toast")).to_be_hidden(timeout=5000)

            for width, height in [(390, 844), (820, 1180), (1366, 768)]:
                t.set_viewport_size({"width": width, "height": height})
                t.screenshot(path=f"/tmp/l02-prep-{width}x{height}.png", full_page=True)
            t.set_viewport_size({"width": 1366, "height": 768})
            t.locator(".more summary").click()
            t.get_by_label("준비함 남겨 두기").check()
            t.get_by_role("button", name="수업 열기", exact=True).click()
            expect(t.locator(".run-bar")).to_be_visible(timeout=15000)
            rid = t.evaluate(
                "async () => (await (await fetch('/dev/read?coll=class_rooms')).json()).docs.find(x => x.data.name === 'L02 준비 반')?.id"
            )
            assert rid
            state = t.evaluate(
                "async rid => { const q = await (await fetch('/dev/read?doc=' + encodeURIComponent(`class_rooms/${rid}/prep/main`))).json(); const l = await (await fetch('/dev/read?coll=class_lessons')).json(); const lesson = l.docs.find(x => x.data.rid === rid && x.data.status === 'live'); const p = lesson && await (await fetch('/dev/read?doc=' + encodeURIComponent(`class_lessons/${lesson.id}/plan/main`))).json(); return { prep:q.data, lesson:lesson?.id, plan:p?.data }; }",
                rid,
            )
            assert state["lesson"], "준비함을 옮긴 수업이 열려 있어야 해요"
            assert state["prep"]["items"], "남겨 두기를 고르면 준비함이 유지돼야 해요"
            assert len(state["plan"]["items"]) >= 3, (
                "문서 쪽과 질문이 새 수업으로 들어가야 해요"
            )
            assert t.locator(".content-card").count() >= 2

            t.locator(".more summary").click()
            t.get_by_role("button", name="수업 닫기").click()
            expect(t.locator(".lesson-summary")).to_be_visible(timeout=10000)
            t.get_by_role("button", name="반 목록으로").click()
            expect(t.get_by_role("heading", name="내 반")).to_be_visible(timeout=10000)
            t.get_by_role("button", name="수업 준비", exact=True).click()
            expect(t.locator(".content-card")).to_have_count(2)
            t.get_by_role("button", name="수업 열기", exact=True).click()
            expect(t.locator(".run-bar")).to_be_visible(timeout=15000)
            after_move = t.evaluate(
                "async rid => (await (await fetch('/dev/read?doc=' + encodeURIComponent(`class_rooms/${rid}/prep/main`)).then(r => r.json())).data)",
                rid,
            )
            assert after_move is None or after_move.get("items") == [], (
                "남겨 두기를 끄면 준비함을 비워야 해요"
            )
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
    waiting = b.new_page(viewport={"width": 390, "height": 844})
    waiting.clock.install()
    watch(waiting, "대기 학생")
    waiting.goto(BASE + "/#code=" + codes[2].replace("-", ""))
    waiting.get_by_label("별명").fill("기다림")
    waiting.get_by_role("button", name="들어가기").click()
    expect(
        waiting.get_by_text("수업이 열리면 저절로 시작돼요. 40초 정도 걸릴 수 있어요.")
    ).to_be_visible(timeout=10000)
    waiting.clock.run_for(41000)
    expect(
        waiting.get_by_text(
            "아직 수업이 열리지 않았어요. 화면을 열어 두면 자동으로 확인해요."
        )
    ).to_be_visible(timeout=3000)
    ok("수업 대기 40초 안내가 바뀜")
    waiting.close()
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
        expect(s.locator('.tool-swatch[aria-label="빨강 펜"]')).to_be_visible()
        expect(s.locator('.tool-swatch[aria-label="파랑 펜"]')).to_be_visible()
        expect(s.locator('.tool-swatch[aria-label="노랑 형광펜"]')).to_be_visible()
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
    quota_before = T.evaluate(
        "async l => (await (await fetch('/dev/read?doc=' + encodeURIComponent(`class_lessons/${l}/assets/meta`))).json()).data.pages",
        lid,
    )
    T.route(
        "**/api/lessons/*/assets/*/pages/*",
        lambda route: (
            route.fulfill(status=503, json={"error": "test_failure"})
            if route.request.method == "PUT"
            else route.continue_()
        ),
    )
    open_docs()
    T.locator(".mu-file").set_input_files(pdf2)
    expect(T.locator(".mu-page")).to_have_count(2, timeout=30000)
    T.locator(".mu-footer input").check()
    T.get_by_role("button", name=re.compile("수업에 올리기")).click()
    expect(T.locator(".mu-status")).to_contain_text("남은 쪽 2쪽", timeout=15000)
    expect(T.locator(".mu-status")).to_contain_text("2쪽 공간을 돌려받았어요.")
    for width, height in [(390, 844), (820, 1180), (1366, 768)]:
        T.set_viewport_size({"width": width, "height": height})
        T.screenshot(
            path=f"/tmp/l13-upload-failed-{width}x{height}.png", full_page=True
        )
    T.set_viewport_size({"width": 1366, "height": 768})
    aborted = T.evaluate(
        """async l => { const a=(await(await fetch('/dev/read?coll='+encodeURIComponent(`class_lessons/${l}/assets`))).json()).docs; const m=(await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${l}/assets/meta`))).json()).data; return {a:a.find(x=>x.data.status==='aborted')?.data,meta:m}; }""",
        lid,
    )
    assert aborted["a"] and aborted["a"]["pages"] == 2
    assert aborted["meta"]["pages"] == quota_before
    T.unroute("**/api/lessons/*/assets/*/pages/*")
    T.locator(".sheet").get_by_role("button", name="닫기").click()
    ok("실패한 업로드는 quota를 돌려주고 남은 쪽을 알림")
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
        expect(s.locator(".poll-choice[data-i]")).to_have_count(3, timeout=8000)
        expect(s.locator(".poll-q")).to_be_focused()
        focus_outline = s.locator(".poll-q").evaluate(
            "e => ({style:getComputedStyle(e).outlineStyle,width:parseFloat(getComputedStyle(e).outlineWidth)})"
        )
        assert focus_outline["style"] != "none" and focus_outline["width"] >= 2, (
            f"질문 제목 초점이 화면에도 보여야 해요: {focus_outline}"
        )
        if i:
            shot(s, "학생2-질문")
    for width, height in [(390, 844), (820, 1180), (1366, 768)]:
        S[0].set_viewport_size({"width": width, "height": height})
        S[0].screenshot(path=f"/tmp/l05-focus-{width}x{height}.png", full_page=True)
    S[0].set_viewport_size({"width": 1366, "height": 700})
    expect(S[0].locator(".poll-q")).to_be_focused()
    for i, s in enumerate(S):
        s.locator(".poll-choice[data-i]").nth(i).click()
        s.get_by_role("button", name="이 답으로 내기").click()
        expect(s.locator(".question-box")).to_contain_text("답을 냈어요")
    ok("질문 띄우고 두 학생이 답함")
    expect(T.locator(".run-question")).to_contain_text("2명", timeout=8000)
    shot(T, "교사-집계")
    expect(T.locator(".seat-done")).to_have_count(2)
    T.get_by_role("button", name="활동 결과").click()
    expect(T.locator(".act-table")).not_to_contain_text("사과")
    expect(T.locator(".act-table")).not_to_contain_text("별빛")
    expect(T.locator(".act-table")).not_to_contain_text("바다")
    expect(T.locator(".act-table")).not_to_contain_text("1번")
    expect(T.get_by_role("button", name="번호와 별명 보기")).to_be_visible()
    for width, height in [(390, 844), (820, 1180), (1366, 768)]:
        T.set_viewport_size({"width": width, "height": height})
        T.screenshot(path=f"/tmp/aud04-activity-{width}x{height}.png", full_page=True)
    T.set_viewport_size({"width": 1366, "height": 768})
    T.get_by_role("button", name="번호와 별명 보기").click()
    expect(T.locator(".act-table")).to_contain_text("1번")
    expect(T.locator(".act-table")).to_contain_text("별빛")
    expect(T.locator(".act-table")).to_contain_text("바다")
    T.get_by_role("button", name="번호와 별명 가리기").click()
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

    # L10: 출제했던 질문을 새 초안으로 다시 써도 새 회차와 응답을 만든다.
    recent_before = T.evaluate(
        """async lid => {
          const polls=(await(await fetch('/dev/read?coll=class_lessons/'+lid+'/polls')).json()).docs;
          const drafts=(await(await fetch('/dev/read?coll=class_lessons/'+lid+'/drafts')).json()).docs;
          const source=polls.find(x=>x.data.question==='가장 좋아하는 과일은?');
          return {pollIds:polls.map(x=>x.id),draftIds:drafts.map(x=>x.id),source:source&&{pid:source.id,qid:source.data.qid,question:source.data.question}};
        }""",
        lid,
    )
    assert recent_before["source"]
    T.get_by_role("button", name="지금 질문", exact=True).click()
    expect(T.locator(".qf-quick", has_text="오늘 얼마나 알았나요?")).to_contain_text(
        "보기 고르기"
    )
    expect(T.locator(".qf-quick", has_text="알게 된 것 한 줄")).to_contain_text(
        "한 줄 적기"
    )
    recent_button = T.locator(".qf-recent-item", has_text="가장 좋아하는 과일은?")
    expect(recent_button).to_be_visible(timeout=8000)
    for width, height in [(390, 844), (820, 1180), (1366, 768)]:
        T.set_viewport_size({"width": width, "height": height})
        T.screenshot(path=f"/tmp/l10-recent-{width}x{height}.png", full_page=True)
    T.set_viewport_size({"width": 1366, "height": 768})
    recent_button.click()
    repeated_cards = T.locator(".content-card", has_text="가장 좋아하는 과일은?")
    expect(repeated_cards).to_have_count(2, timeout=10000)
    expect(
        T.locator(
            '.content-main[aria-current="true"]', has_text="가장 좋아하는 과일은?"
        )
    ).to_be_visible()
    recent_after = T.evaluate(
        """async lid => {
          const lesson=(await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${lid}`))).json()).data;
          const draft=(await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${lid}/drafts/${lesson.step.qid}`))).json()).data;
          const poll=(await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${lid}/polls/${lesson.step.pid}`))).json()).data;
          return {lesson,draft,poll};
        }""",
        lid,
    )
    assert recent_after["draft"]["question"] == recent_before["source"]["question"]
    assert recent_after["draft"].get("pid") == recent_after["lesson"]["step"]["pid"]
    assert recent_after["lesson"]["step"]["qid"] not in recent_before["draftIds"], (
        f"다시 쓴 질문은 새 qid여야 해요: before={recent_before}, step={recent_after['lesson']['step']}, asked={recent_after['lesson'].get('asked')}"
    )
    assert recent_after["lesson"]["step"]["pid"] not in recent_before["pollIds"], (
        f"다시 쓴 질문은 새 pid여야 해요: pid={recent_after['lesson']['step']['pid']}, 이전 문항={recent_before['pollIds']}"
    )
    assert (
        "answers" not in recent_after["draft"]
        and "answers" not in recent_after["poll"]
        and "result" not in recent_after["poll"]
    )
    recent_tallies = T.evaluate(
        """async a => {
          const api = await import('/api.js');
          const [previous, fresh] = await Promise.all([
            api.pollTally(a.lid, a.previousPid),
            api.pollTally(a.lid, a.freshPid)
          ]);
          return {previous, fresh};
        }""",
        {
            "lid": lid,
            "previousPid": recent_before["source"]["pid"],
            "freshPid": recent_after["lesson"]["step"]["pid"],
        },
    )
    assert recent_tallies["previous"].get("total") == 2, (
        f"이전 회차 응답은 그대로 있어야 해요: {recent_tallies}"
    )
    assert recent_tallies["fresh"].get("total") == 0, (
        f"새 회차는 빈 응답으로 시작해야 해요: {recent_tallies}"
    )
    ok("최근 출제 질문을 새 회차로 다시 씀")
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

    T.get_by_role("button", name="지금 질문", exact=True).click()
    T.get_by_role("button", name=re.compile("이해했나요")).click()
    for s in S:
        expect(s.locator(".poll-unsure")).to_be_visible(timeout=8000)
    question_box = S[1].locator(".question-box").bounding_box()
    student_bar = S[1].locator(".student-bar").bounding_box()
    assert question_box["y"] + question_box["height"] <= student_bar["y"], (
        f"질문 칸이 학생의 신호 단추를 가리면 안 돼요: {question_box}, {student_bar}"
    )
    for width, height in [(390, 844), (820, 1180), (1366, 768)]:
        S[1].set_viewport_size({"width": width, "height": height})
        S[1].screenshot(path=f"/tmp/l04-choice-{width}x{height}.png", full_page=True)
    S[1].set_viewport_size({"width": 390, "height": 844})
    S[0].locator(".poll-unsure").click()
    S[0].get_by_role("button", name="잘 모르겠어요로 내기").click()
    expect(S[0].locator(".question-box")).to_contain_text("잘 모르겠어요로 냈어요")
    expect(S[1].locator(".poll-note")).to_have_count(0)
    for width, height in [(390, 844), (820, 1180), (1366, 768)]:
        S[0].set_viewport_size({"width": width, "height": height})
        S[0].screenshot(path=f"/tmp/l04-unsure-{width}x{height}.png", full_page=True)
    S[0].set_viewport_size({"width": 390, "height": 844})
    expect(T.locator(".run-question")).to_contain_text(
        "1명 잘 모르겠어요", timeout=8000
    )
    T.get_by_role("button", name="활동 결과").click()
    expect(T.locator(".act")).to_be_visible()
    T.get_by_role("button", name="학생별 답 보기").click()
    expect(T.locator(".act-table")).to_contain_text("잘 모르겠어요")
    T.locator(".act").get_by_role("button", name="닫기").click()
    ok("잘 모르겠어요는 낸 답으로 세고 교사 활동 결과에만 학생별 표시")

    # L08: 다시 묻기는 준비 질문을 복사해 새 qid/pid 로 내고 앞 회차를 닫는다.
    lid = T.evaluate(
        "async () => { const uid=new URLSearchParams(location.search).get('dev'); const rooms=(await(await fetch('/dev/read?coll=class_rooms')).json()).docs; const room=rooms.find(x=>x.data.owner===uid); if(!room) return ''; const access=(await(await fetch('/dev/read?doc='+encodeURIComponent(`class_rooms/${room.id}/access/now`))).json()).data; return access?.liveLid || ''; }"
    )
    assert lid, "현재 교사 반의 수업을 찾지 못했어요"
    first = T.evaluate(
        "async lid => { const d=(await(await fetch('/dev/read?doc=class_lessons/'+lid)).json()).data; return {lid,qid:d.step.qid,pid:d.step.pid,asked:{...(d.asked||{})}}; }",
        lid,
    )
    T.get_by_role("button", name="그만 받기").click()
    T.get_by_role("button", name="같은 질문 다시 묻기").click()
    expect(T.locator("#toast")).to_contain_text(
        "같은 질문을 다시 냈어요.", timeout=5000
    )
    T.wait_for_function(
        """async first => {
          const lesson=(await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${first.lid}`))).json()).data;
          const step=lesson?.step, asked=lesson?.asked||{};
          if (!step?.qid || step.qid in first.asked || step.pid===first.pid || asked[first.qid]!==first.pid || asked[step.qid]!==step.pid) return false;
          const old=(await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${first.lid}/polls/${first.pid}`))).json()).data;
          const fresh=(await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${first.lid}/polls/${step.pid}`))).json()).data;
          return old?.status==='closed' && fresh?.status==='open' && old.question===fresh.question && fresh.qid===step.qid;
        }""",
        arg=first,
        timeout=10000,
    )
    repeated = T.evaluate(
        "async lid => (await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${lid}`))).json()).data",
        first["lid"],
    )
    asked = repeated["asked"]
    previous_qids = [qid for qid, pid in asked.items() if pid == first["pid"]]
    new_qids = [qid for qid in asked if qid not in first["asked"]]
    assert previous_qids == [first["qid"]] and len(new_qids) == 1, (
        f"asked 변화가 다릅니다: first={first}, asked={asked}"
    )
    assert asked[previous_qids[0]] != asked[new_qids[0]]
    assert repeated["step"]["qid"] == new_qids[0]
    assert repeated["step"]["pid"] == asked[new_qids[0]]
    older = T.evaluate(
        "async a => (await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${a.lid}/polls/${a.pid}`))).json()).data",
        {"lid": first["lid"], "pid": asked[previous_qids[0]]},
    )
    newer = T.evaluate(
        "async a => (await(await fetch('/dev/read?doc='+encodeURIComponent(`class_lessons/${a.lid}/polls/${a.pid}`))).json()).data",
        {"lid": first["lid"], "pid": asked[new_qids[0]]},
    )
    assert older["question"] == newer["question"]
    assert older["status"] == "closed" and newer["status"] == "open"
    ok("같은 질문 다시 묻기는 앞 회차를 닫고 새 QID와 PID로 연다")

    expect(T.locator(".content-card", has_text="이해했나요?")).to_have_count(2)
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
    expect(T.get_by_role("heading", name="수업이 끝났어요")).to_be_visible()
    expect(T.locator(".lesson-summary-stats")).to_contain_text("질문 5개")
    assert "바다" not in T.locator(".lesson-summary").inner_text()
    summary_data = T.evaluate(
        "async lid => (await import('/api.js')).activitySummary(lid)", lid
    )
    assert summary_data["questionCount"] == 5
    assert summary_data["totalResponses"] == 5
    assert all(
        "answers" not in poll and "pid" not in poll for poll in summary_data["polls"]
    )
    assert "strokes" not in summary_data
    for width, height in [(390, 844), (820, 1180), (1366, 768)]:
        T.set_viewport_size({"width": width, "height": height})
        T.screenshot(path=f"/tmp/l09-summary-{width}x{height}.png", full_page=True)
    T.set_viewport_size({"width": 1366, "height": 768})
    ok("수업 닫으면 학생 화면도 끝남")
    T.get_by_role("button", name="반 목록으로").click()
    T.get_by_role("button", name="지난 수업", exact=True).click()
    expect(T.locator(".lesson-history-item")).to_have_count(1)
    for width, height in [(390, 844), (820, 1180), (1366, 768)]:
        T.set_viewport_size({"width": width, "height": height})
        T.screenshot(path=f"/tmp/l09-history-{width}x{height}.png", full_page=True)
    T.set_viewport_size({"width": 1366, "height": 768})
    T.get_by_role("button", name="요약 보기").click()
    expect(T.locator(".lesson-summary")).to_be_visible()
    T.get_by_role("button", name="반 목록으로").click()
    T.get_by_role("button", name="반 목록으로").click()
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
    prep_flow(b)
    b.close()
real = [e for e in errs if "pageerror" in e]
print("콘솔 오류", len(errs))
[print("  ", e[:220]) for e in errs[:15]]
if [e for e in errs if "pageerror" in e]:
    sys.exit(1)  # 화면 오류가 나면 실패로 끝낸다(감사 E L1)
