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
        state = {"held": False, "version": 0, "selected": [], "oral": [], "marks": {}, "released": False,
                 "mappings": {}, "revision": 0, "last_result": None}
        scale = {"A": "70", "B": "60", "C": "50", "D": "45", "E": "40", "F": "0"}
        commands = []
        person = "12345678-1234-4234-8234-123456789abc"
        paper = {"exam": 5, "title": "Upper CBT", "class": 9, "open": True}
        group = {"id": 9, "name": "Upper", "year": 2026}
        pdf = {"pdf": base64.b64encode(b"%PDF-1.4\nsynthetic download test\n%%EOF").decode()}
        def workspace():
            components = ([{"name": paper["title"], "subject": "Fiqh", "kind": "CBT", "marks": "40", "total": "60"}]
                          if state["selected"] else [])
            for c in state["oral"]:
                components.append({"name": c["name"], "subject": c["subject"], "kind": c["kind"],
                                   "marks": state["marks"].get(c["id"]), "total": c["total"]})
            def summary(items):
                ready = bool(items) and all(c["marks"] is not None for c in items)
                if not ready:
                    return {"marks": None, "total": None, "score": None, "grade": None}
                earned = sum(float(c["marks"]) for c in items)
                total = sum(float(c["total"]) for c in items)
                score = earned * 100 / total
                return {"marks": f"{earned:g}", "total": f"{total:g}", "score": f"{score:g}",
                        "grade": next(letter for letter, threshold in scale.items() if score >= float(threshold))}
            totals = summary(components)
            names = list(dict.fromkeys(c["subject"] for c in components))
            result = {"name": "Camper One", "class": "Upper", "year": 2026, "components": components,
                      "report_version": 2, "revision": state["revision"], "grade_scale": scale, **totals,
                      "percentage": totals["score"],
                      "subjects": [{"name": name, **summary([c for c in components if c["subject"] == name])} for name in names]}
            previous_rev = state["last_result"]["revision"] if state["last_result"] else -1
            return {"group": 9, "class": "Upper", "year": 2026, "version": state["version"],
                    "papers": [{"exam": 5, "title": "Upper CBT"}], "selected": state["selected"],
                    "subject_mode": bool(state["version"]), "paper_mappings": state["mappings"], "grade_scale": scale,
                    "oral_components": state["oral"], "unavailable": [], "locked": state["released"],
                    "has_published": bool(state["last_result"]), "published_revision": previous_rev, "revision": state["revision"],
                    "rows": [{"participant": person, "name": "Camper One", "result": result, "oral_marks": state["marks"],
                              "protected_manual": [c["id"] for c in state["oral"] if c["added_revision"] <= previous_rev],
                              "previous_released": bool(state["last_result"] and not state["released"]),
                              "released": state["released"], "ready": totals["score"] is not None,
                              "preview": "synthetic-preview" if totals["score"] is not None else None}]}
        def handle(route):
            request = route.request
            path = urlsplit(request.url).path
            params = parse_qs(urlsplit(request.url).query)
            if path.endswith("/auth/csrf/"):
                return route.fulfill(json={"csrfToken": "synthetic"})
            if path.endswith("/exam-results/"):
                if request.method == "GET":
                    if "paper" in params:
                        return route.fulfill(json={"exam": 5, "digest": "canonical-digest", "questions": [
                            {"id": 101, "number": 1, "text": "Verified question one", "total": "30"},
                            {"id": 102, "number": 2, "text": "Verified question two", "total": "30"}]})
                    return route.fulfill(json=workspace())
                body = json.loads(request.post_data)
                commands.append(body)
                action = body["action"]
                if action == "all_class_pdf":
                    assert body == {"action": "all_class_pdf", "year": 2026}, body
                    return route.fulfill(json=pdf)
                if action == "configure":
                    assert body["subject_mode"] and body["mapping_confirmed"] and body["grade_scale"] == scale
                    assert body["paper_mappings"] == {"5": {"digest": "canonical-digest", "ranges": [{"start": 1, "end": 2, "subject": "Fiqh"}]}}
                    state["selected"] = body["papers"]
                    state["mappings"] = body["paper_mappings"]
                    state["revision"] = 2 if body["revise"] else 1
                    state["oral"] = [{**c, "id": c.get("id", f"oral{i+1}"), "added_revision": 1 if i == 0 else state["revision"]} for i,c in enumerate(body["oral"])]
                    state["released"] = False
                    state["version"] += 1
                    state["held"] = True
                elif action == "save_marks":
                    assert body["participant"] == person and body["marks"] == ({"oral1": "0", "oral2": "0"} if state["revision"] == 2 else {"oral1": "0"}), body
                    state["marks"] = body["marks"]
                    state["version"] += 1
                    return route.fulfill(json={"version": state["version"], "oral_marks": state["marks"]})
                elif action == "release":
                    assert body["confirmed"] is True and body["previews"] == {person: "synthetic-preview"}
                    state["last_result"] = workspace()["rows"][0]["result"]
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
                    result = state["last_result"]
                    return route.fulfill(json={"exams": [{"exam": 5, "title": "Upper CBT", "open": True,
                        "results_held": state["held"]}], "combined": {"state": "released" if result else "pending", "result": result, "revision_pending": bool(result and not state["released"])}})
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
        with page.expect_download() as info:
            page.get_by_role("button", name="Download all results (PDF)", exact=True).click()
        assert info.value.path().read_bytes().startswith(b"%PDF")
        assert commands[-1] == {"action": "all_class_pdf", "year": 2026}
        page.get_by_role("combobox", name="Exam", exact=True).select_option("5")
        expect(page.get_by_text("40 / 60")).to_be_visible()
        page.once("dialog", lambda d: d.accept())
        page.get_by_role("button", name="Hold results").click()
        expect(page.get_by_text("Individual results held", exact=True)).to_be_visible()
        with page.expect_download() as info:
            page.get_by_role("button", name="Download CBT scores (staff)", exact=True).click()
        assert info.value.path().read_bytes().startswith(b"%PDF")
        page.get_by_role("button", name="Full academic report sheets", exact=True).click()
        page.get_by_role("checkbox", name="Upper CBT").check()
        page.get_by_role("textbox", name="Upper CBT subject 1").fill("Fiqh")
        page.get_by_text("View 2 questions").click()
        expect(page.get_by_text("Verified question one", exact=False)).to_be_visible()
        page.get_by_role("button", name="+ Oral Fiqh").click()
        page.get_by_role("spinbutton", name="Maximum marks").fill("20")
        page.get_by_role("checkbox", name="I confirm the subject assignments and grade scale.").check()
        page.get_by_role("button", name="Save assessments").click()
        expect(page.get_by_text("Assessment components saved", exact=False)).to_be_visible()
        page.get_by_role("spinbutton", name="Camper One — Oral Fiqh").fill("0")
        expect(page.get_by_role("button", name="Review & release results")).to_be_disabled()
        page.get_by_role("button", name="Save marks").click()
        expect(page.get_by_text("Marks saved.", exact=True)).to_be_visible()
        expect(page.get_by_text("50 / 100 · C", exact=True)).to_be_visible()
        with page.expect_download() as info:
            page.get_by_role("button", name="Download class PDF").click()
        assert info.value.path().read_bytes().startswith(b"%PDF")
        with page.expect_download() as info:
            page.get_by_role("button", name="Preview academic report", exact=True).click()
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
        page.get_by_role("button", name="Add later assessment").click()
        page.get_by_role("button", name="+ Oral Hadith").click()
        page.get_by_role("spinbutton", name="Maximum marks").last.fill("20")
        page.get_by_role("checkbox", name="I confirm the subject assignments and grade scale.").check()
        page.get_by_role("button", name="Start revised report").click()
        expect(page.get_by_text("Revision in progress", exact=False)).to_be_visible()
        expect(page.get_by_role("spinbutton", name="Camper One — Oral Fiqh")).to_be_disabled()
        page.get_by_role("spinbutton", name="Camper One — Oral Hadith").fill("0")
        page.get_by_role("button", name="Save marks").click()
        expect(page.get_by_text("40 / 100 · E", exact=True)).to_be_visible()
        page.once("dialog", lambda d: d.accept())
        page.get_by_role("button", name="Review & release results").click()
        expect(page.get_by_text("1 results released.")).to_be_visible()
        assert state["last_result"]["revision"] == 2
        page.goto(url+"/tests/direct-exam-browser.html?theme=light")
        expect(page.locator(".cp-final-score")).to_have_text("40 / 100")
        expect(page.get_by_text("Hadith", exact=False).first).to_be_visible()
        page.get_by_role("button", name="Check status", exact=True).click()
        expect(page.get_by_text("40 / 60 · 67%", exact=False)).to_have_count(0)
        with page.expect_download() as info:
            page.get_by_role("button", name="Download academic report sheet", exact=True).click()
        assert info.value.path().read_bytes().startswith(b"%PDF")
        print(f"PASS {width}px: subject mapping, weighted /100, oral zero, explicit revision, private staff PDF and released camper PDF")
        page.close()
    browser.close()

# Also validate the independent bulk marks operation on the same browser gate.
import runpy
from pathlib import Path
runpy.run_path(str(Path(__file__).with_name("bulk_exam_browser.py")), run_name="__main__")
