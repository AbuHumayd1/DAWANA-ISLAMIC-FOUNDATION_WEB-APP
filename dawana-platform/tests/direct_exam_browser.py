"""Disposable browser regression: mock every API call, never contact production."""
import os
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright, expect
url = sys.argv[1]
assert urlsplit(url).hostname in ("localhost", "127.0.0.1")
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH") or None, args=["--no-sandbox"])
    for width in (1366, 390):
        page = browser.new_page(viewport={"width": width, "height": 844})
        commands, state = [], {"deleted": False, "started": False, "hall_open": False, "csrf": 0, "theme": None, "denied": False}
        exam = {"exam": 5, "title": "Upper exam", "class": 9, "open": True}
        def handle(route):
            request = route.request
            path = urlsplit(request.url).path
            params = parse_qs(urlsplit(request.url).query)
            if path == "/take-exam/portal":
                state["theme"] = params.get("theme", [None])[0]
                return route.fulfill(body="Isolated hall screen", content_type="text/plain")
            if path.endswith("/auth/csrf/"):
                state["csrf"] += 1
                return route.fulfill(json={"csrfToken": "synthetic"})
            if path.endswith("/exams/"):
                if request.method == "POST":
                    body = json.loads(request.post_data)
                    commands.append(body)
                    if body["action"] == "status":
                        return route.fulfill(json={"state": "open", "title": "Upper exam", "minutes": 30,
                            "availability": {"can_start": True, "can_resume": False}})
                    if body["action"] == "launch":
                        return route.fulfill(json={"url": "https://player.example.test/take-exam/portal#synthetic"})
                    if body["action"] == "hall_code":
                        if body["operation"] in ("open", "rotate"):
                            state["hall_open"] = True
                        if body["operation"] == "close":
                            state["hall_open"] = False
                        return route.fulfill(json={"hall_open": state["hall_open"],
                            "hall_code": "01234" if state["hall_open"] else None,
                            "hall_expires_at": (datetime.now(timezone.utc)+timedelta(minutes=10)).isoformat() if state["hall_open"] else None})
                    if body["action"] == "exam_only_access":
                        state["exam_only"] = body["operation"] == "enable"
                        return route.fulfill(json={"enabled": state["exam_only"], "url": "https://madaar.pages.dev/take-exam/dic?exam=5" if state["exam_only"] else None})
                    if body["action"] == "reinstate":
                        assert body == {"action": "reinstate", "exam": 5, "entry": 8, "expected_attempt": 100,
                                        "reason": "accidental_exit", "confirmed": True}, body
                        state["reinstated"] = True
                        return route.fulfill(json={"attempt": 101, "remaining_seconds": 180,
                            "expires_at": (datetime.now(timezone.utc)+timedelta(seconds=180)).isoformat()})
                    if body["action"] == "delete":
                        state["deleted"] = True
                        return route.fulfill(json={"deleted": True})
                    raise AssertionError(body)
                if "/participant/" in path:
                    return route.fulfill(json={"exams": [{"exam": 5, "title": "Upper exam", "open": True}]})
                if "catalogue" in params:
                    return route.fulfill(json={"papers": []})
                if "exam" in params:
                    if state["denied"]:
                        return route.fulfill(status=403, json={"detail": "Permission denied"})
                    if state.get("reinstate_case"):
                        row = {"entry": 8, "name": "Synthetic Camper", "state": "submitted",
                               "result": {"marks": "1", "total": "2", "percentage": "50"},
                               "reinstatement": {"attempt": 100, "remaining_seconds": 180}}
                        if state.get("reinstated"):
                            row = {"entry": 8, "name": "Synthetic Camper", "state": "in_progress", "result": None}
                        return route.fulfill(json={"title": "Upper exam", "rows": [row], "held": True, "can_delete": False})
                    return route.fulfill(json={"title": "Upper exam", "rows": [], "can_delete": not state["started"]})
                return route.fulfill(json={"exams": [] if state["deleted"] else [exam], "classes": [
                    {"id": 9, "name": "Tahdheeb Upper", "year": 2026}]})
            if urlsplit(request.url).hostname not in ("localhost", "127.0.0.1"):
                return route.abort()
            route.continue_()
        page.route("**/*", handle)
        theme = "light" if width == 1366 else "dark"
        page.goto(url+"/tests/direct-exam-browser.html?theme="+theme)
        enter = page.get_by_role("button", name="Enter exam")
        expect(enter).to_be_visible()
        expect(page.get_by_role("button", name="Register for exam")).to_have_count(0)
        expect(page.get_by_text("01234")).to_have_count(0)
        assert not commands, commands
        assert page.locator(".cp-exam-entry-main").evaluate("(el) => el.scrollWidth <= el.clientWidth + 1")
        started = time.monotonic()
        enter.click()
        expect(page.get_by_text("Isolated hall screen")).to_be_visible()
        print(f"One-click entry, mocked network, {width}px: {(time.monotonic()-started)*1000:.1f}ms")
        assert [c["action"] for c in commands] == ["launch"], commands
        assert state["theme"] == theme
        assert state["csrf"] == 1, state
        page.goto(url+"/tests/direct-exam-browser.html?theme="+theme)
        page.get_by_role("button", name="Results").click()
        expect(page.get_by_text("No published result yet.")).to_be_visible()
        assert commands[-1]["action"] == "status"
        page.goto(url+"/tests/direct-exam-browser.html?page=staff")
        try:
            selector = page.get_by_role("combobox", name="Exam", exact=True)
            expect(selector).to_be_visible()
            selector.select_option("5")
        except Exception:
            print("Staff page:", page.locator("body").inner_text())
            raise
        expect(page.get_by_role("button", name="Delete exam")).to_be_visible()
        expect(page.get_by_role("button", name="Enable exam-only entry")).to_be_visible()
        page.once("dialog", lambda dlg: dlg.accept())
        page.get_by_role("button", name="Enable exam-only entry").click()
        expect(page.get_by_label("Exam link")).to_have_value("https://madaar.pages.dev/take-exam/dic?exam=5")
        expect(page.get_by_role("button", name="Copy exam-only link")).to_be_visible()
        page.once("dialog", lambda dlg: dlg.accept())
        page.get_by_role("button", name="Disable exam-only entry").click()
        expect(page.get_by_role("button", name="Copy exam-only link")).to_have_count(0)
        assert [c["operation"] for c in commands if c["action"] == "exam_only_access"] == ["enable", "disable"]
        page.get_by_role("button", name="Open hall").click()
        expect(page.get_by_text("01234", exact=True)).to_be_visible()
        page.get_by_role("button", name="New code").click()
        expect(page.get_by_text("01234", exact=True)).to_be_visible()
        page.get_by_role("button", name="Close hall").click()
        expect(page.get_by_text("01234", exact=True)).to_have_count(0)
        assert [c["operation"] for c in commands if c["action"] == "hall_code"] == ["status","open","rotate","close"]
        page.get_by_role("button", name="Open hall").click()
        expect(page.get_by_text("01234", exact=True)).to_be_visible()
        state["denied"] = True
        page.get_by_role("button", name="Refresh", exact=True).click()
        expect(page.get_by_text("Exam information unavailable. Try refreshing.")).to_be_visible()
        expect(page.get_by_text("01234", exact=True)).to_have_count(0)
        state["denied"] = False
        state["hall_open"] = False
        state["started"] = True
        page.get_by_role("button", name="Refresh", exact=True).click()
        expect(page.get_by_text("No campers have entered yet.")).to_be_visible()
        expect(page.get_by_role("button", name="Delete exam")).to_have_count(0)
        state["reinstate_case"] = True
        page.get_by_role("button", name="Refresh", exact=True).click()
        page.get_by_role("button", name="Reinstate exam", exact=True).click()
        panel = page.get_by_role("region", name="Confirm reinstate exam")
        expect(panel.get_by_text("3m 0s remaining · saved answers retained")).to_be_visible()
        confirm = panel.get_by_role("button", name="Confirm & reinstate")
        expect(confirm).to_be_disabled()
        panel.get_by_role("button", name="Accidental exit").click()
        expect(confirm).to_be_enabled()
        confirm.click()
        expect(page.get_by_text("Exam reinstated.", exact=False)).to_be_visible()
        expect(page.get_by_role("button", name="Reinstate exam", exact=True)).to_have_count(0)
        assert sum(c["action"] == "reinstate" for c in commands) == 1
        state["reinstate_case"] = False
        state["started"] = False
        page.get_by_role("button", name="Refresh", exact=True).click()
        expect(page.get_by_role("button", name="Delete exam")).to_be_visible()
        page.once("dialog", lambda dlg: dlg.dismiss())
        page.get_by_role("button", name="Delete exam").click()
        assert not state["deleted"]
        page.once("dialog", lambda dlg: dlg.accept())
        page.get_by_role("button", name="Delete exam").click()
        expect(page.get_by_text("No exams connected")).to_be_visible()
        assert commands[-1]["action"] == "delete" and commands[-1]["confirmed"] is True
        print(f"PASS {width}px: one-click exam entry, theme, results, private hall controls, supervised reinstatement, safe delete and confirmation")
        page.close()
    browser.close()
