"""Synthetic Chromium staff bulk-import walkthrough. All partner endpoints mocked."""
import base64
import json
import os
import sys
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import sync_playwright, expect

url = sys.argv[1]
assert urlsplit(url).hostname in ("localhost","127.0.0.1")
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH") or None,args=["--no-sandbox"])
    for width in (1366,390):
        page=browser.new_page(viewport={"width":width,"height":844},accept_downloads=True)
        person="12345678-1234-4234-8234-123456789abc"
        group={"id":9,"name":"Upper","year":2026}
        paper={"exam":5,"title":"Upper CBT","class":9,"open":True}
        oral={"id":"oral1","name":"Oral Fiqh","total":"20"}
        state={"version":1,"mark":None,"imported":False}
        def workspace():
            return {"group":9,"class":"Upper","year":2026,"version":state["version"],
                    "papers":[{"exam":5,"title":"Upper CBT"}],"selected":[5],"oral_components":[oral],
                    "unavailable":[],"locked":False,"subject_mode":True,"revision":1,"has_published":False,
                    "rows":[{"participant":person,"name":"Camper One","oral_marks":{} if state["mark"] is None else {"oral1":state["mark"]},
                             "released":False,"ready":state["mark"] is not None,"preview":"synthetic" if state["mark"] is not None else None,
                             "result":{"name":"Camper One","class":"Upper","year":2026,
                                       "marks":None if state["mark"] is None else "40","total":None if state["mark"] is None else "80",
                                       "percentage":None if state["mark"] is None else "50",
                                       "components":[{"name":"Upper CBT","kind":"CBT","marks":"40","total":"60"},
                                                     {"name":"Oral Fiqh","kind":"Oral","marks":state["mark"],"total":"20"}]}}]}
        def handle(route):
            req=route.request
            path=urlsplit(req.url).path
            params=parse_qs(urlsplit(req.url).query)
            if path.endswith("/auth/csrf/"):
                return route.fulfill(json={"csrfToken":"synthetic"})
            if path.endswith("/exam-results/bulk/"):
                body=json.loads(req.post_data)
                assert int(body["group"])==9 and body["version"]==state["version"] and body["components"]==["oral1"],body
                if body["action"]=="template":
                    return route.fulfill(json={"xlsx":base64.b64encode(b"PK synthetic Excel").decode(),"filename":"dic-class-marks.xlsx"})
                assert base64.b64decode(body["content"]).decode().endswith(",0\n"),body
                assert body["format"]=="csv"
                if body["action"]=="preview":
                    return route.fulfill(json={"rows":[{"participant":person,"name":"Camper One","changes":{"oral1":"0"},"previous":{"oral1":None}}],
                                              "errors":[],"blanks":0,"cells":1,"token":"synthetic-token"})
                assert body["action"]=="save" and body["token"]=="synthetic-token" and body["confirmed"] is True
                state.update(version=state["version"]+1,mark="0",imported=True)
                return route.fulfill(json={"version":state["version"],"rows":1,"cells":1})
            if path.endswith("/exam-results/"):
                assert req.method=="GET",req.method
                return route.fulfill(json=workspace())
            if path.endswith("/exams/"):
                if req.method=="POST":
                    body=json.loads(req.post_data)
                    assert body["action"]=="hall_code",body
                    return route.fulfill(json={"hall_open":False,"hall_code":None,"hall_expires_at":None})
                if "catalogue" in params:return route.fulfill(json={"papers":[]})
                if "exam" in params:return route.fulfill(json={"title":"Upper CBT","held":True,"can_delete":False,
                    "rows":[{"name":"Camper One","entry":4,"state":"submitted","result":{"marks":"40","total":"60","percentage":"67"}}]})
                return route.fulfill(json={"exams":[paper],"classes":[group]})
            if urlsplit(req.url).hostname not in ("localhost","127.0.0.1"):
                return route.abort()
            return route.continue_()
        page.route("**/*",handle)
        page.goto(url+"/tests/direct-exam-browser.html?page=staff")
        page.get_by_role("combobox",name="Exam",exact=True).select_option("5")
        page.get_by_role("button",name="Full academic report sheets", exact=True).click()
        page.get_by_role("button",name="Upload marks",exact=True).click()
        with page.expect_download() as download:
            page.get_by_role("button",name="Download class template").click()
        assert download.value.path().read_bytes().startswith(b"PK")
        page.get_by_label("Choose marks file").set_input_files({"name":"oral.csv","mimeType":"text/csv",
            "buffer":f"UUID,Score\n{person},0\n".encode()})
        expect(page.get_by_text("1 campers · 1 changed marks",exact=False)).to_be_visible()
        assert not state["imported"]
        page.get_by_role("button",name="Save 1 marks (private)").click()
        expect(page.get_by_role("spinbutton",name="Camper One — Oral Fiqh")).to_have_value("0")
        assert state["imported"]
        print(f"PASS {width}px: template, file preview, explicit save, refreshed gradebook")
        page.close()
    browser.close()
