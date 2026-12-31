"""Disposable browser regression: mock every API call, never contact production."""
import os
import json
import sys
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright, expect
url = sys.argv[1]
assert urlsplit(url).hostname in ("localhost", "127.0.0.1")
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH") or None, args=["--no-sandbox"])
    for width in (1366, 390):
        page = browser.new_page(viewport={"width": width, "height": 844})
        commands, state = [], {"deleted": False, "started": False}
        exam = {"exam": 5, "title": "Upper exam", "class": 9, "open": True}
        def handle(route):
            request = route.request
            path = urlsplit(request.url).path
            params = parse_qs(urlsplit(request.url).query)
            if path == "/take-exam/portal":
                return route.fulfill(body="Isolated hall screen", content_type="text/plain")
            if path.endswith("/auth/csrf/"):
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
                    if body["action"] == "delete":
                        state["deleted"] = True
                        return route.fulfill(json={"deleted": True})
                    raise AssertionError(body)
                if "/participant/" in path:
                    return route.fulfill(json={"exams": [{"exam": 5, "title": "Upper exam"}]})
                if "catalogue" in params:
                    return route.fulfill(json={"papers": []})
                if "exam" in params:
                    return route.fulfill(json={"title": "Upper exam", "rows": [], "can_delete": not state["started"]})
                return route.fulfill(json={"exams": [] if state["deleted"] else [exam], "classes": [
                    {"id": 9, "name": "Tahdheeb Upper", "year": 2026}]})
            if urlsplit(request.url).hostname not in ("localhost", "127.0.0.1"):
                return route.abort()
            route.continue_()
        page.route("**/*", handle)
        page.goto(url+"/tests/direct-exam-browser.html")
        page.get_by_role("button", name="Upper exam →").click()
        expect(page.get_by_role("button", name="Start exam")).to_be_visible()
        expect(page.get_by_role("button", name="Register for exam")).to_have_count(0)
        page.get_by_role("button", name="Start exam").click()
        expect(page.get_by_text("Isolated hall screen")).to_be_visible()
        assert [c["action"] for c in commands] == ["status", "launch"], commands
        page.goto(url+"/tests/direct-exam-browser.html?page=staff")
        try:
            selector = page.get_by_role("combobox", name="Exam", exact=True)
            expect(selector).to_be_visible()
            selector.select_option("5")
        except Exception:
            print("Staff page:", page.locator("body").inner_text())
            raise
        expect(page.get_by_role("button", name="Delete exam")).to_be_visible()
        state["started"] = True
        page.get_by_role("button", name="Refresh").click()
        expect(page.get_by_text("No campers have entered yet.")).to_be_visible()
        expect(page.get_by_role("button", name="Delete exam")).to_have_count(0)
        state["started"] = False
        page.get_by_role("button", name="Refresh").click()
        expect(page.get_by_role("button", name="Delete exam")).to_be_visible()
        page.once("dialog", lambda dlg: dlg.dismiss())
        page.get_by_role("button", name="Delete exam").click()
        assert not state["deleted"]
        page.once("dialog", lambda dlg: dlg.accept())
        page.get_by_role("button", name="Delete exam").click()
        expect(page.get_by_text("No exams connected")).to_be_visible()
        assert commands[-1]["action"] == "delete" and commands[-1]["confirmed"] is True
        print(f"PASS {width}px: visible exam, direct start, safe delete and confirmation")
        page.close()
    browser.close()
