"""Actual account settings component in isolated Chromium; no production requests."""
import json
import os
import sys
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

url = sys.argv[1]
assert urlsplit(url).hostname in ("localhost", "127.0.0.1")
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH") or None, args=["--no-sandbox"])
    for width, theme in ((1366, "light"), (390, "dark")):
        page = browser.new_page(viewport={"width": width, "height": 844})
        posts = []
        def handle(route):
            request = route.request
            path = urlsplit(request.url).path
            if path.endswith("/auth/account/"):
                return route.fulfill(json={"enabled": True, "fresh_otp": False, "account": {"username": "synthetic", "has_password": True}})
            if path.endswith("/auth/csrf/"):
                return route.fulfill(json={"csrfToken": "synthetic"})
            if path.endswith("/auth/password/change/"):
                body = json.loads(request.post_data)
                posts.append(body)
                assert request.headers["x-csrftoken"] == "synthetic"
                if body["current_password"] == "wrong":
                    return route.fulfill(status=400, json={"current_password": "Current password is incorrect."})
                return route.fulfill(json={"authenticated": True, "expires_at": "2099-01-01T00:00:00Z"})
            if urlsplit(request.url).hostname not in ("localhost", "127.0.0.1"):
                return route.abort()
            route.continue_()
        page.route("**/*", handle)
        page.goto(url + "/tests/camper-password-browser.html?theme=" + theme)
        form = page.locator(".cp-password-change")
        expect(form.get_by_role("heading", name="Change password")).to_be_visible()
        expect(page.get_by_role("button", name="Verify booking contact")).to_have_count(0)
        current = form.get_by_label("Current password", exact=True)
        new = form.get_by_label("New password", exact=True)
        confirm = form.get_by_label("Confirm new password", exact=True)
        save = form.get_by_role("button", name="Change password", exact=True)
        current.fill("wrong"); new.fill("0"); confirm.fill("1"); save.click()
        expect(form.get_by_role("alert")).to_have_text("New passwords do not match.")
        assert not posts
        confirm.fill("0"); save.click()
        expect(form.get_by_role("alert")).to_contain_text("Current password is incorrect.")
        current.fill("initial"); new.fill("0"); confirm.fill("0")
        form.get_by_role("button", name="Show password").nth(1).click()
        expect(new).to_have_attribute("type", "text")
        form.get_by_role("button", name="Hide password").click()
        save.click()
        expect(form.get_by_role("status")).to_contain_text("Password changed.")
        assert posts[-1] == {"current_password": "initial", "new_password": "0", "confirm_password": "0"}
        assert len(posts) == 2
        for field in (current, new, confirm):
            expect(field).to_have_value("")
        assert page.locator("body").evaluate("(el) => el.scrollWidth <= innerWidth + 1")
        page.close()
        print(f"Camper password change passed: {width}px / {theme}")
    browser.close()
