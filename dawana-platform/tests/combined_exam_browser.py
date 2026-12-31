"""Synthetic browser walkthrough; all partner/Operations API calls intercepted."""
import base64
import json
import os
import sys
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import sync_playwright, expect

url = sys.argv[1]
assert urlsplit(url).hostname in ("localhost", "127.0.0.1")
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH") or None, args=["--no-sandbox"])
    for width in (1366, 390):
        page = browser.new_page(viewport={"width": width, "height": 844}, accept_downloads=True)
        state = {"held": False, "version": 0, "selected": [], "oral": [], "marks": {}, "released": False}
        commands = []
        person = "12345678-1234-4234-8234-123456789abc"
        paper = {"exam": 5, "title": "Upper CBT", "class": 9, "open": True}
        group = {"id": 9, "name": "Upper", "year": 2026}
        pdf = {"pdf": base64.b64encode(b"%PDF-1.4\nsynthetic download test\n%%EOF").decode()}
        def workspace():
            components = ([{"name": paper["title"], "kind": "CBT", "marks": "40", "total": "60"}]
                          if state["selected"] else [])
            for c in state["oral"]:
                components.append({"name": c["name"], "kind": "Oral", "marks": state["marks"].get(c["id"]), "total": c["total"]})
            ready = bool(components) and all(c["marks"] is not None for c in components)
            result = {"name": "Camper One", "class": "Upper", "year": 2026, "components": components,
                      "marks": "40" if ready else None, "total": "80" if ready else None, "percentage": "50" if ready else None}
            return {"group": 9, "class": "Upper", "year": 2026, "version": state["version"],
                    "papers": [{"exam": 5, "title": "Upper CBT"}], "selected": state["selected"],
                    "oral_components": state["oral"], "unavailable": [], "locked": state["released"],
                    "rows": [{"participant": person, "name": "Camper One", "result": result, "oral_marks": state["marks"],
                              "released": state["released"], "ready": ready, "preview": "synthetic-preview" if ready else None}]}
        def handle(route):
            request = route.request
            path = urlsplit(request.url).path
            params = parse_qs(urlsplit(request.url).query)
            if path.endswith("/auth/csrf/"):
                return route.fulfill(json={"csrfToken": "synthetic"})
            if path.endswith("/exam-results/"):
                if request.method == "GET":
                    return route.fulfill(json=workspace())
                body = json.loads(request.post_data)
                commands.append(body)
                action = body["action"]
                if action == "configure":
                    state["selected"] = body["papers"]
                    state["oral"] = [{**c, "id": "oral1"} for c in body["oral"]]
                    state["version"] += 1
                    state["held"] = True
                elif action == "save_marks":
                    assert body["participant"] == person and body["marks"] == {"oral1": "0"}, body
                    state["marks"] = body["marks"]
                    state["version"] += 1
                    return route.fulfill(json={"version": state["version"], "oral_marks": state["marks"]})
                elif action == "release":
                    assert body["confirmed"] is True and body["previews"] == {person: "synthetic-preview"}
                    state["released"] = True
                    state["version"] += 1
                    return route.fulfill(json={"released": 1, "version": state["version"]})
                elif action == "pdf":
                    assert body.get("participant") in (None, person), body
                    return route.fulfill(json=pdf)
                else:
                    raise AssertionError(body)
                return route.fulfill(json=workspace())
            if path.endswith("/exams/"):
                if request.method == "POST":
                    body = json.loads(request.post_data)
                    commands.append(body)
                    if body["action"] == "hall_code":
                        return route.fulfill(json={"hall_open": False, "hall_code": None, "hall_expires_at": None})
                    if body["action"] == "result_policy":
                        state["held"] = True
                        return route.fulfill(json={"held": True})
                    if body["action"] in ("print_scores", "combined_report"):
                        return route.fulfill(json=pdf)
                    if body["action"] == "status":
                        return route.fulfill(json={"state": "submitted", "result": {"marks": "40", "total": "60", "percentage": "67"}})
                    raise AssertionError(body)
                if "/participant/" in path:
                    result = workspace()["rows"][0]["result"] if state["released"] else None
                    return route.fulfill(json={"exams": [{"exam": 5, "title": "Upper CBT", "open": True,
                        "results_held": state["held"]}], "combined": {"state": "released" if state["released"] else "pending", "result": result}})
                if "catalogue" in params:
                    return route.fulfill(json={"papers": []})
                if "exam" in params:
                    return route.fulfill(json={"title": "Upper CBT", "held": state["held"], "can_delete": False, "rows": [
                        {"name": "Camper One", "entry": 4, "state": "submitted", "result": {"marks": "40", "total": "60", "percentage": "67"}}]})
                return route.fulfill(json={"exams": [paper], "classes": [group]})
            if urlsplit(request.url).hostname not in ("localhost", "127.0.0.1"):
                return route.abort()
            return route.continue_()
        page.route("**/*", handle)
        page.goto(url+"/tests/direct-exam-browser.html?page=staff")
        page.get_by_role("combobox", name="Exam", exact=True).select_option("5")
        expect(page.get_by_text("40 / 60")).to_be_visible()
        page.once("dialog", lambda d: d.accept())
        page.get_by_role("button", name="Hold results").click()
        expect(page.get_by_text("Individual results held", exact=True)).to_be_visible()
        with page.expect_download() as info:
            page.get_by_role("button", name="Download score PDF").click()
        assert info.value.path().read_bytes().startswith(b"%PDF")
        page.get_by_role("button", name="Combine CBT & oral marks").click()
        page.get_by_role("checkbox", name="Upper CBT").check()
        page.get_by_role("button", name="+ Add oral").click()
        page.get_by_role("textbox", name="Oral assessment 1").fill("Oral Fiqh")
        page.get_by_role("spinbutton", name="Maximum marks").fill("20")
        page.get_by_role("button", name="Save assessments").click()
        expect(page.get_by_text("Assessment components saved", exact=False)).to_be_visible()
        page.get_by_role("spinbutton", name="Camper One — Oral Fiqh").fill("0")
        expect(page.get_by_role("button", name="Review & release results")).to_be_disabled()
        page.get_by_role("button", name="Save marks").click()
        expect(page.get_by_text("Marks saved.", exact=True)).to_be_visible()
        expect(page.get_by_text("40 / 80", exact=True)).to_be_visible()
        with page.expect_download() as info:
            page.get_by_role("button", name="Download class PDF").click()
        assert info.value.path().read_bytes().startswith(b"%PDF")
        with page.expect_download() as info:
            page.get_by_role("button", name="PDF", exact=True).click()
        assert info.value.path().read_bytes().startswith(b"%PDF")
        assert commands[-1]["participant"] == person
        page.once("dialog", lambda d: d.dismiss())
        page.get_by_role("button", name="Review & release results").click()
        expect(page.get_by_text("Release cancelled.")).to_be_visible()
        assert not state["released"]
        page.once("dialog", lambda d: d.accept())
        page.get_by_role("button", name="Review & release results").click()
        expect(page.get_by_text("1 results released.")).to_be_visible()
        assert state["released"]
        expect(page.get_by_role("spinbutton", name="Camper One — Oral Fiqh")).to_be_disabled()
        page.goto(url+"/tests/direct-exam-browser.html?theme=light")
        expect(page.get_by_text("40 / 80 · 50%", exact=True)).to_be_visible()
        page.get_by_role("button", name="Check status", exact=True).click()
        expect(page.get_by_text("40 / 60 · 67%", exact=False)).to_have_count(0)
        with page.expect_download() as info:
            page.get_by_role("button", name="Download final report").click()
        assert info.value.path().read_bytes().startswith(b"%PDF")
        print(f"PASS {width}px: hold, staff PDF, oral zero, cumulative release, hidden CBT, final camper PDF")
        page.close()
    browser.close()
