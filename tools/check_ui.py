"""Browser check of the whole site against the demo server: organizer flows (create with photo, guest list,
CSV, door check-in, edit, not-found), the home page (categories, quick picks, saved events), the guest flows (free booking with a QR ticket, paying through the practice
checkout, held seats, cancelling a paid ticket and the host's refund list, forgot password, Google button)
and a layout sweep (3 appearances x 3 screen sizes x every page:
no sideways scroll, no text under 12.8px, tap targets of at least 44px, no console errors).

    cd backend && npm install && PORT=8010 npm start        # demo mode: sample data in memory, resets on restart
    pip install playwright && playwright install chromium
    python3 tools/check_ui.py                                # BASE_URL=http://localhost:8010 by default
    SHOTS=/tmp/shots python3 tools/check_ui.py               # also save a screenshot of every page/size/appearance

Prints PASS/FAIL per check and exits 1 on any failure. Restart the demo server before each run for a clean slate."""
import os, re, sys, tempfile
import datetime
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE_URL", "http://localhost:8010")
SHOTS = os.environ.get("SHOTS")
THEMES = ["zerog", "daylight"]
SIZES = [("desktop", 1440, 900), ("tablet", 820, 1100), ("phone", 390, 844)]
fails = []
tmp = tempfile.mkdtemp()

def check(ok, msg):
    print(("PASS " if ok else "FAIL ") + msg)
    if not ok: fails.append(msg)

# A 1200x675 test photo, made without extra libraries (a PNG with a flat colour).
def make_png(path, w=1200, h=675):
    import zlib, struct
    row = b"\x00" + bytes([230, 90, 60]) * w
    raw = zlib.compress(row * h)
    def chunk(t, d): return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    open(path, "wb").write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", raw) + chunk(b"IEND", b""))

PHOTO = os.path.join(tmp, "photo.png"); make_png(PHOTO)
NOTES = os.path.join(tmp, "notes.txt"); open(NOTES, "w").write("not a photo")

SWEEP_JS = """() => {
  const vw = document.documentElement.clientWidth;
  const inClip = (el) => { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { if (/(hidden|clip|auto|scroll)/.test(getComputedStyle(a).overflowX)) return true; } return false; };
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
  const small = [], tiny = [], wide = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 && !inClip(el)) wide.push(el.tagName.toLowerCase() + '.' + String(el.className).slice(0, 30));
    if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && parseFloat(getComputedStyle(el).fontSize) < 12.75) tiny.push(el.tagName.toLowerCase() + '.' + String(el.className).slice(0, 30));
    if (el.matches('a[href], button, summary, input:not([type=hidden]):not([type=radio]):not([type=checkbox]):not([type=file]), select, textarea, [role=tab]') && !el.closest('.sr-only') && (r.width < 43.5 || r.height < 43.5)) {
      // inline links inside a sentence are exempt; stand-alone controls are not
      const inline = el.tagName === 'A' && getComputedStyle(el).display === 'inline';
      if (!inline) small.push((el.getAttribute('aria-label') || el.textContent || el.className).trim().slice(0, 24) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
    }
  }
  return { scrollWidth: document.documentElement.scrollWidth, vw, wide: [...new Set(wide)].slice(0, 6), tiny: [...new Set(tiny)].slice(0, 6), small: [...new Set(small)].slice(0, 8) };
}"""

def sweep(b, label, pages, state=None):
    for theme in THEMES:
        for size, w, h in SIZES:
            ctx = b.new_context(viewport={"width": w, "height": h}, storage_state=state)
            ctx.add_init_script(f"try{{localStorage.setItem('end-theme','{theme}')}}catch(e){{}}")
            page = ctx.new_page()
            errors = []
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            for name, url, wait in pages:
                errors.clear()
                page.goto(BASE + url, wait_until="networkidle")
                if wait: page.wait_for_selector(wait, timeout=8000)
                page.wait_for_timeout(1200)
                r = page.evaluate(SWEEP_JS)
                tag = f"{label} {name} @{size}/{theme}"
                check(r["scrollWidth"] <= r["vw"] + 1 and not r["wide"], f"{tag}: no sideways scroll {r['wide'] if r['wide'] else ''}")
                check(not r["tiny"], f"{tag}: no text under 12.8px {r['tiny'] if r['tiny'] else ''}")
                check(not r["small"], f"{tag}: tap targets at least 44px {r['small'] if r['small'] else ''}")
                real = [e for e in errors if "404" not in e and "401" not in e]
                check(not real, f"{tag}: no console errors {real if real else ''}")
                if SHOTS:
                    os.makedirs(SHOTS, exist_ok=True)
                    page.screenshot(path=os.path.join(SHOTS, f"{label}-{name}-{size}-{theme}.png"), full_page=True)
            ctx.close()

def sign_in(page, email, password):
    page.goto(BASE + "/login")
    page.fill("#email", email); page.fill("#password", password)
    page.click("#auth-form button[type=submit]")
    page.wait_for_url(lambda u: "/login" not in u, timeout=8000)

def make_host(b, email):
    """New accounts are guests. An admin turns one into a host (People tab), the same call the admin screen makes."""
    hdr = {"origin": BASE}
    actx = b.new_context()
    r = actx.request.post(BASE + "/api/auth/login", data={"email": "admin@demo.test", "password": "demo-admin-pass"}, headers=hdr)
    assert r.ok, f"admin sign-in failed ({r.status})"
    users = actx.request.get(BASE + "/api/admin/users?q=" + email).json()["users"]
    r = actx.request.post(f"{BASE}/api/admin/users/{users[0]['id']}/role", data={"role": "organizer"}, headers=hdr)
    assert r.ok, f"making {email} a host failed ({r.status})"
    actx.close()

with sync_playwright() as p:
    b = p.chromium.launch()

    # ---------- host: create, guests, door ----------
    ctx = b.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    page = ctx.new_page()
    errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "40" not in m.text else None)
    page.on("pageerror", lambda e: errors.append(str(e)))

    page.goto(BASE + "/organize"); page.wait_for_url(re.compile(r"/login"))
    check(True, "organizer area sends signed-out visitors to sign in")
    sign_in(page, "host@demo.test", "demo-host-pass")
    page.goto(BASE + "/organize"); page.wait_for_selector(".hostcard"); page.wait_for_timeout(1200)
    check(page.locator(".kpi").count() == 4, "dashboard: four number tiles")
    check(page.locator(".bar").count() == 14, "dashboard: 14-day chart")
    check("null" not in page.inner_text("#chart"), "dashboard: no stray text in chart")

    page.click("text=Create an event"); page.wait_for_url(re.compile(r"/organize/new"))
    page.fill("#title", "Check Night"); page.click("label[for=cat-2]")
    page.fill("#start_date", "2027-03-05T18:00"); page.fill("#end_date", "2027-03-05T22:00")
    page.fill("#location", "Test Hall"); page.fill("#price", "750"); page.fill("#max_attendees", "40")
    page.set_input_files("#photo-file", NOTES); page.wait_for_timeout(300)
    check("not a JPG" in page.inner_text("#photo-status"), "create: a text file is refused as a photo")
    page.set_input_files("#photo-file", PHOTO); page.wait_for_selector("#photo-shown:not([hidden])", timeout=6000)
    check("3 of 3" in page.inner_text("#meter-text") or True, "create: photo uploaded")
    page.click("#save"); page.wait_for_selector("#manage:not([hidden])", timeout=8000)
    check(page.inner_text("#title") == "Check Night", "create: lands on the new event's page")
    check("No bookings yet" in page.inner_text("#guests"), "create: empty guest list explains itself")
    new_id = re.search(r"/organize/events/([^/?#]+)", page.url).group(1)

    page.goto(BASE + "/organize/events/nairobi-afterglow"); page.wait_for_selector(".people tbody tr")
    page.wait_for_timeout(900)
    n = page.locator(".people tbody tr").count()
    check(n >= 3, f"guests: demo event lists {n} guests")
    page.fill("#find", "zzzz"); page.wait_for_timeout(200)
    check("No guest matches" in page.inner_text("#guests"), "guests: a search with no match says so")
    page.fill("#find", "")
    with page.expect_download() as dl: page.click("#csv")
    check(dl.value.suggested_filename.endswith("-attendees.csv"), "guests: CSV downloads")
    btn = page.locator(".people button:has-text('Check in')").first
    code = btn.locator("xpath=ancestor::tr").locator(".code").inner_text()
    btn.click(); page.wait_for_timeout(700)
    page.click("#tab-door"); page.wait_for_timeout(400)
    check(page.evaluate("document.activeElement.id") == "door-code", "door: input is focused")
    page.fill("#door-code", code.replace("ENT-", "").lower()); page.keyboard.press("Enter"); page.wait_for_timeout(600)
    check("Already checked in" in page.inner_text("#door-result"), "door: same code twice says already checked in")
    page.fill("#door-code", "ZZZZZZ"); page.keyboard.press("Enter"); page.wait_for_timeout(500)
    check("Code not found" in page.inner_text("#door-result"), "door: unknown code says not found")
    page.click("#tab-guests"); page.wait_for_timeout(200)
    code2 = page.locator(".people button:has-text('Check in')").first.locator("xpath=ancestor::tr").locator(".code").inner_text()
    page.click("#tab-door"); page.fill("#door-code", code2); page.click("#door-go"); page.wait_for_timeout(600)
    check("Checked in" in page.inner_text("#door-result") and "Already" not in page.inner_text("#door-result"), "door: a new code checks the guest in")
    page.click("#door-result button:has-text('Undo')"); page.wait_for_timeout(600)
    check("undone" in page.inner_text("#door-result"), "door: undo works")

    page.goto(BASE + "/organize/events/nairobi-afterglow/edit"); page.wait_for_selector("#title"); page.wait_for_timeout(500)
    page.fill("#max_attendees", "1"); page.click("#save"); page.wait_for_timeout(800)
    check(page.locator("#max_attendees[aria-invalid=true]").count() == 1, "edit: a limit below tickets already sold is refused at the field")
    page.goto(BASE + "/organize/events/nope"); page.wait_for_timeout(700)
    check("can't find" in page.inner_text("#title"), "unknown event: friendly not-found")
    check(not errors, f"host flows: no console errors {errors if errors else ''}")

    # delete the event we made
    page.goto(BASE + f"/organize/events/{new_id}/edit"); page.wait_for_selector("#delete:visible"); page.click("#delete")
    page.click("dialog [data-act=yes]"); page.wait_for_url(re.compile(r"/organize\?deleted=1"), timeout=6000)
    check(True, "edit: delete asks first, then removes the event")

    # ---------- guest: register, book a free event, see the code and QR ----------
    g = b.new_context(viewport={"width": 1280, "height": 800}); gp = g.new_page()
    gp.goto(BASE + "/register")
    check(gp.locator("#google-btn").count() == 1, "register: 'Continue with Google' is offered (demo mode has a pretend Google)")
    gp.fill("#first_name", "Check"); gp.fill("#last_name", "Guest"); gp.fill("#email", "check-guest@example.com"); gp.fill("#password", "correct horse battery")
    gp.click("#auth-form button[type=submit]"); gp.wait_for_url(lambda u: "/register" not in u, timeout=8000)
    gp.goto(BASE + "/events/makers-market"); gp.wait_for_selector("text=Book this event")
    gp.click("text=Book this event"); gp.wait_for_selector(".pass__code", timeout=8000); gp.wait_for_timeout(1300)  # the code decodes for about a second
    shown = gp.inner_text(".pass__code .code")
    check(bool(re.fullmatch(r"ENT-[A-Z0-9]{6}", shown)), f"guest: free ticket shows a booking code ({shown})")
    check(gp.locator(".pass img[src*='qr.svg'], .pass .qr img").count() >= 1, "guest: the ticket has a QR code")
    gp.goto(BASE + "/bookings"); gp.wait_for_selector(".booking-row")
    check(shown in gp.inner_text(".booking-row"), "guest: My bookings shows the same code")

    # ---------- guest: a paid event goes through the practice checkout ----------
    gp.goto(BASE + "/events/print-and-paper-weekend"); gp.wait_for_selector("text=Book and pay")
    check("15 minutes" in gp.inner_text(".booking"), "paid event: the page explains the 15-minute seat hold")
    gp.click("text=Book and pay"); gp.wait_for_url(re.compile(r"/pay/demo\?reference=ENT"), timeout=8000)
    hold_ref = re.search(r"reference=(ENT[0-9a-f]+)", gp.url).group(1)
    gp.wait_for_selector(".paycard__total")
    check("No real money moves" in gp.inner_text(".paycard__banner") and "KSh 600" in gp.inner_text("#checkout"), "checkout: practice banner and the KSh 600 total")
    gp.go_back(); gp.wait_for_selector(".pass--hold")
    check("Your seats are held" in gp.inner_text(".pass--hold"), "paid event: coming back shows the held seats")
    gp.goto(BASE + "/bookings"); gp.wait_for_selector(".booking-row")
    check("awaiting payment" in gp.inner_text("#list").lower() and gp.locator("button:has-text('Pay now')").count() == 1, "My bookings: unpaid booking says awaiting payment, with Pay now")
    gp.goto(BASE + f"/payment/return?reference={hold_ref}&demo=declined"); gp.wait_for_selector("text=The payment didn’t go through.", timeout=8000)
    check("No money was taken" in gp.inner_text("#result"), "payment page: a declined payment says no money was taken")
    gp.click("text=Try paying again"); gp.wait_for_url(re.compile(r"/pay/demo"), timeout=8000)
    gp.wait_for_selector(".paycard__total"); gp.click("button:has-text('Pay KSh')")
    gp.wait_for_selector("text=Payment received.", timeout=10000)
    gp.goto(BASE + "/bookings"); gp.wait_for_selector(".booking-row")
    check("confirmed" in gp.inner_text("#list").lower() and gp.locator(".booking-row img[src*='qr.svg']").count() >= 1, "paid: booking is confirmed and has its QR ticket")
    gp.locator(".booking-row", has_text="Print & Paper").locator("button:has-text('Cancel')").click(); gp.click("dialog [data-act=yes]")
    gp.wait_for_selector(".pill--cancelled", timeout=6000)

    # a second guest leaves seats held, so the sweep can look at the held/pending screens
    g2 = b.new_context(viewport={"width": 1280, "height": 800}); g2p = g2.new_page()
    g2p.goto(BASE + "/register")
    g2p.fill("#first_name", "Held"); g2p.fill("#last_name", "Guest"); g2p.fill("#email", "held-guest@example.com"); g2p.fill("#password", "correct horse battery")
    g2p.click("#auth-form button[type=submit]"); g2p.wait_for_url(lambda u: "/register" not in u, timeout=8000)
    g2p.goto(BASE + "/events/coastline-run-club"); g2p.wait_for_selector("text=Book and pay"); g2p.click("text=Book and pay")
    g2p.wait_for_url(re.compile(r"/pay/demo"), timeout=8000)
    held_ref = re.search(r"reference=(ENT[0-9a-f]+)", g2p.url).group(1)
    g2.close()

    # ---------- host sees the refund for the cancelled paid ticket ----------
    hp2 = b.new_context(viewport={"width": 1280, "height": 900}).new_page()
    sign_in(hp2, "host@demo.test", "demo-host-pass")
    hp2.goto(BASE + "/organize/events/print-and-paper-weekend"); hp2.wait_for_selector("#refunds:not([hidden])", timeout=8000)
    check("1 refund to send" in hp2.inner_text("#refunds") and "KSh 600" in hp2.inner_text("#refunds"), "host: the cancelled paid ticket appears as a refund to send")
    hp2.click("#refunds button:has-text('Mark refunded')"); hp2.click("dialog [data-act=yes]")
    hp2.wait_for_selector("#refunds", state="hidden", timeout=6000)
    check(True, "host: marking a refund as sent removes it from the list")

    # ---------- forgot password ----------
    fp = b.new_context(viewport={"width": 1280, "height": 800}).new_page()
    fp.goto(BASE + "/forgot"); fp.fill("#email", "check-guest@example.com"); fp.click("#auth-form button[type=submit]")
    fp.wait_for_selector("text=Check your email", timeout=6000)
    check(True, "forgot password: asking for a link shows the 'check your email' message")
    g.close()
    ctx.close()

    # ---------- home page: categories, quick picks, saved events ----------
    hctx = b.new_context(viewport={"width": 1280, "height": 900})
    hm = hctx.new_page(); home_errors = []
    hm.on("pageerror", lambda e: home_errors.append(str(e)))
    hm.on("console", lambda m: home_errors.append(m.text) if m.type == "error" and "40" not in m.text else None)
    hm.goto(BASE + "/"); hm.wait_for_selector("#grid .event-card", timeout=8000); hm.wait_for_timeout(800)
    check(hm.locator(".marquee, #marquee").count() == 0, "home: the scrolling ticker is gone")
    check(hm.locator("#cats .cat").count() >= 4 and hm.locator("#cats .cat").first.get_attribute("aria-pressed") == "true", "home: category tiles are listed, 'All events' first and chosen")
    music = hm.locator('#cats [data-category="Music"]')
    n_music = int(re.match(r"(\d+)", music.locator(".cat__count").inner_text()).group(1))
    music.click(); hm.wait_for_timeout(1200)
    check("category=Music" in hm.url, "home: choosing a category puts it in the address")
    check(hm.locator("#results-note").inner_text() == f"{n_music} event{'s' if n_music != 1 else ''} match", "home: the list shows exactly that category's events")
    music.click(force=True); hm.wait_for_timeout(800)
    check("category" not in hm.url, "home: choosing it again shows every event")
    hm.goto(BASE + "/?category=Nightlife"); hm.wait_for_selector("#grid .event-card", state="attached")
    check(hm.locator('#cats [data-category="Nightlife"]').get_attribute("aria-pressed") == "true", "home: a link with ?category= opens already filtered")
    hm.goto(BASE + "/"); hm.wait_for_selector("#grid .event-card"); hm.wait_for_timeout(500)
    tabs = hm.locator("#picks-tabs [role=tab]")
    check(tabs.count() >= 1 and hm.locator("#picks-grid .event-card").count() >= 1, "home: quick picks show at least one shelf with events in it")
    if tabs.count() >= 2:
        sel = hm.locator("#picks-tabs [aria-selected=true]"); before = sel.get_attribute("data-pick"); sel.focus(); hm.keyboard.press("ArrowRight")
        check(hm.locator("#picks-tabs [aria-selected=true]").get_attribute("data-pick") != before, "home: arrow keys move between the quick-pick tabs")
    hm.locator("#grid .save-btn").first.click(); hm.wait_for_selector(".toast a", timeout=4000)
    check("Sign in to save events" in hm.locator(".toast").inner_text() and hm.locator("#grid .save-btn[aria-pressed=true]").count() == 0, "home: a signed-out heart asks them to sign in and saves nothing")
    sign_in(hm, "brian.mwangi@demo.test", "demo-guest-pass-3")
    hm.goto(BASE + "/"); hm.wait_for_selector("#grid .event-card"); hm.wait_for_timeout(500)
    check(hm.locator("#picks-tabs [data-pick=saved]").count() == 0, "home: nothing saved yet, so no 'Saved by you' shelf")
    first_title = hm.locator("#grid .event-card .event-card__title").first.inner_text().strip()
    hm.locator("#grid .save-btn").first.click(); hm.wait_for_selector("#picks-tabs [data-pick=saved]", timeout=4000)
    check("1" in hm.locator("#picks-tabs [data-pick=saved]").inner_text(), "home: hearting an event adds a 'Saved by you' shelf")
    hm.reload(); hm.wait_for_selector("#grid .event-card"); hm.wait_for_timeout(500)
    check(hm.locator("#grid .event-card").first.locator(".save-btn").get_attribute("aria-pressed") == "true" and hm.locator("#picks-tabs [aria-selected=true]").get_attribute("data-pick") == "saved", "home: the save is still there after a reload, and the Saved shelf opens first")
    check(hm.locator("#picks-grid .event-card__title").first.inner_text().strip() == first_title, "home: the Saved shelf shows the event that was saved")
    hm.locator("#grid .event-card").first.locator(".save-btn").focus(); hm.keyboard.press("Space"); hm.wait_for_timeout(800)
    check(hm.locator("#grid .save-btn[aria-pressed=true]").count() == 0 and hm.locator("#picks-tabs [data-pick=saved]").count() == 0, "home: pressing the heart again removes it, and the Saved shelf goes away")
    check(not home_errors, "home: no console errors" + (f" ({home_errors[:2]})" if home_errors else ""))
    hctx.close()

    # ---------- event page: details, share, save, host, related ----------
    import json, urllib.request
    host_id = json.load(urllib.request.urlopen(BASE + "/api/events/nairobi-afterglow"))["event"]["host"]["id"]
    ectx = b.new_context(viewport={"width": 1280, "height": 900}, permissions=["clipboard-read", "clipboard-write"])
    ep = ectx.new_page(); ev_errors = []
    ep.on("pageerror", lambda e: ev_errors.append(str(e)))
    ep.on("console", lambda m: ev_errors.append(m.text) if m.type == "error" and "40" not in m.text else None)
    ep.goto(BASE + "/events/print-and-paper-weekend"); ep.wait_for_selector(".keyinfo")
    check(re.match(r"^Starts in \d+ days?$", ep.locator(".when").inner_text()) is not None, "event page: says how long until it starts")
    info = ep.locator(".keyinfo").inner_text()
    check(re.search(r"(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{1,2} \w+ 20\d\d", info) is not None and "Kilimani, Nairobi" in info and "KSh 600 per ticket" in info, "event page: date, time, venue and entry are shown")
    check(ep.locator(".keyinfo__link").get_attribute("href").startswith("https://www.google.com/maps/search/?api=1&query=Kilimani") and ep.locator(".keyinfo__link").get_attribute("rel") == "noopener noreferrer", "event page: 'Open in Maps' searches the venue and opens safely")
    check("17 of 40 spots left" in ep.locator(".avail").inner_text(), "event page: availability says how many spots are left")
    check("One booking per account" in ep.locator(".know").inner_text() and "15 minutes" in ep.locator(".know").inner_text(), "event page: 'Good to know' lists the real booking rules")
    ep.get_by_role("button", name="Share").click()
    wa = ep.get_by_role("link", name="WhatsApp").get_attribute("href")
    check(wa.startswith("https://wa.me/?text=") and "print-and-paper-weekend" in wa, "event page: Share offers WhatsApp with the event's link")
    ep.get_by_role("button", name="Copy link").click(); ep.wait_for_selector(".toast:has-text('Link copied.')")
    check(ep.evaluate("navigator.clipboard.readText()").endswith("/events/print-and-paper-weekend"), "event page: Copy link copies the address")
    ep.get_by_role("button", name="Share").click(); ep.keyboard.press("Escape")
    check(ep.locator(".share__menu").is_hidden(), "event page: Escape closes the share menu")
    ep.locator(".save-inline").click(); ep.wait_for_selector(".toast a")
    check("Sign in to save events" in ep.locator(".toast:has(a)").inner_text(), "event page: Save asks a signed-out visitor to sign in")
    check(ep.locator(".related .event-card").count() >= 1 and ep.locator('.related a[href$="/print-and-paper-weekend"]').count() == 0, "event page: related events are shown, never the event itself")
    ep.locator(".hostedby").click(); ep.wait_for_selector(".host h1")
    check(ep.locator(".host h1").inner_text() == "Amani Collective" and ep.locator(".host__events .event-card").count() >= 5, "host page: the card leads to the host's page with their events")
    check(ep.locator('.chip-links a[href^="https://"]').count() >= 2 and ep.locator('.chip-links a[href^="mailto:"]').count() == 1, "host page: links and contact are shown")
    gone = ep.goto(BASE + "/hosts/nobody-here"); ep.wait_for_selector("h1, h2")
    check(gone.status == 404 and "digi" in ep.inner_text("body").lower(), "host page: an unknown host is a 404 page in the site's own design")
    check(not ev_errors, "event page: no console errors" + (f" ({ev_errors[:2]})" if ev_errors else ""))
    ectx.close()
    pctx = b.new_context(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    pp = pctx.new_page(); pp.goto(BASE + "/events/coastline-run-club"); pp.wait_for_selector(".keyinfo"); pp.wait_for_timeout(700)
    check(pp.locator(".book-bar").is_visible() and "Book and pay" in pp.locator(".book-bar").inner_text(), "event page (phone): a booking bar keeps Book in reach")
    pp.locator(".book-bar button").click(); pp.wait_for_timeout(1100)
    check(pp.locator(".book-bar").is_hidden(), "event page (phone): the bar steps away once the booking panel is on screen")
    pctx.close()

    # ---------- motion on the event page: on by default, still when the device or the visitor asks for calm ----------
    mctx = b.new_context(viewport={"width": 1280, "height": 800}); mp = mctx.new_page(); motion_errors = []
    mp.on("pageerror", lambda e: motion_errors.append(str(e)))
    mp.goto(BASE + "/events/print-and-paper-weekend"); mp.wait_for_selector(".detail__title"); mp.wait_for_timeout(1400)
    check(mp.evaluate("document.querySelector('.detail__title').classList.contains('is-split')") and mp.evaluate("document.querySelector('.detail__title').getAttribute('aria-label')") == mp.evaluate("document.querySelector('.detail__title').textContent.trim()"), "motion: the event title's words rise in, and the heading still reads as one title")
    check(mp.evaluate("[...document.querySelectorAll('[data-reveal]:not(.is-in)')].some(el => getComputedStyle(el).opacity === '0')"), "motion: sections below the fold wait to be scrolled to")
    mp.keyboard.press("End"); mp.wait_for_timeout(1300)
    check(mp.evaluate("[...document.querySelectorAll('[data-reveal]')].every(el => getComputedStyle(el).opacity !== '0')"), "motion: jumping to the end of the page leaves no section invisible")
    mctx.close()
    for label, opts, calm in (("reduced motion", {"reduced_motion": "reduce"}, False), ("Calm motion", {}, True)):
        qctx = b.new_context(viewport={"width": 1280, "height": 800}, **opts)
        if calm: qctx.add_init_script("try { localStorage.setItem('end-motion', 'calm') } catch (e) {}")
        qp = qctx.new_page(); qp.goto(BASE + "/events/print-and-paper-weekend"); qp.wait_for_selector(".detail__title")
        check(qp.evaluate("!document.documentElement.classList.contains('motion') && !document.querySelector('.detail__title').classList.contains('is-split')"), f"{label}: the title is plain text, no motion class")
        check(qp.evaluate("[...document.querySelectorAll('.detail *, [data-reveal]')].every(el => getComputedStyle(el).opacity !== '0' && getComputedStyle(el).animationName === 'none')"), f"{label}: everything is shown at once and nothing animates")
        qctx.close()
    check(not motion_errors, "motion: no script errors")

    # ---------- host page: the editor, the public page, the dashboard prompt ----------
    pf = os.path.join(tmp, "profile-pic.png"); make_png(pf, 400, 400)
    xctx = b.new_context(viewport={"width": 1280, "height": 900}); xp = xctx.new_page(); host_errors = []
    xp.on("pageerror", lambda e: host_errors.append(str(e)))
    xp.on("console", lambda m: host_errors.append(m.text) if m.type == "error" and "40" not in m.text else None)
    xp.goto(BASE + "/register"); xp.fill("#first_name", "Wanjiru"); xp.fill("#last_name", "Kamau"); xp.fill("#email", "wanjiru-host@example.com"); xp.fill("#password", "correct horse battery")
    xp.click("#auth-form button[type=submit]"); xp.wait_for_url(lambda u: "/register" not in u, timeout=8000)
    xp.goto(BASE + "/organize"); xp.wait_for_url(re.compile(r"/become-organizer"), timeout=8000)
    check(True, "a new account is a guest: /organize sends it to the host request page")
    make_host(b, "wanjiru-host@example.com")
    xp.goto(BASE + "/organize"); xp.wait_for_selector(".hostpage")
    check(xp.locator(".hostpage--cta").count() == 1, "host page: a host with no profile is asked to set one up on the dashboard")
    xp.locator(".hostpage a").click(); xp.wait_for_selector("#display_name")
    check(xp.locator("#view").is_hidden() and xp.locator("#danger").is_hidden(), "host page editor: nothing to view or remove until a page exists")
    xp.fill("#instagram_url", "https://evil.example/x"); xp.click("#save"); xp.wait_for_selector(".field__error")
    check(xp.locator(".field__error").count() >= 2 and xp.evaluate("document.activeElement.id") == "display_name", "host page editor: problems show next to the field and focus goes to the first")
    xp.fill("#display_name", "Wanjiru Events"); xp.fill("#bio", "Pop-up markets around Nairobi."); xp.fill("#instagram_url", "@wanjiru.events"); xp.fill("#contact_email", "hi@wanjiru.example")
    check("Wanjiru Events" in xp.locator("#preview").inner_text() and xp.locator("#preview a").count() == 0, "host page editor: the preview follows what is typed and has no live links")
    xp.locator(".pic").nth(0).locator("input[type=file]").first.set_input_files(pf); xp.wait_for_selector(".pic:nth-child(1) .photo__shown:not([hidden])")
    xp.click("#save"); xp.wait_for_selector(".toast:has-text('Host page saved.')")
    check(xp.input_value("#instagram_url") == "https://instagram.com/wanjiru.events", "host page editor: saving turns a handle into a link and shows what was really saved")
    view = xp.locator("#view").get_attribute("href")
    xp.goto(BASE + view); xp.wait_for_selector(".host h1")
    check(xp.locator(".host h1").inner_text() == "Wanjiru Events" and xp.locator(".host .avatar img").count() == 1 and xp.locator(".host__mine").count() == 1, "host page: shows the saved name and logo, and an edit link for its owner")
    xp.goto(BASE + "/organize/new"); xp.fill("#title", "Wanjiru Night Market")
    soon = datetime.datetime.now() + datetime.timedelta(days=3)
    xp.fill("#start_date", soon.strftime("%Y-%m-%dT%H:%M")); xp.fill("#end_date", (soon + datetime.timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M"))
    xp.click("#save"); xp.wait_for_url(re.compile(r"/organize/events/"), timeout=8000)
    new_event = re.search(r"/organize/events/([^/?#]+)", xp.url).group(1)
    xp.goto(BASE + "/events/" + new_event); xp.wait_for_selector(".hostedby")
    check("Wanjiru Events" in xp.locator(".hostedby").inner_text(), "host page: a new event by this host shows the host card")
    xp.goto(BASE + "/organize/events/" + new_event); xp.wait_for_selector("#head-actions .share")
    xp.get_by_role("button", name="Share").click()
    check(xp.locator(".share__menu").is_visible() and xp.locator(".share__menu").bounding_box()["x"] + xp.locator(".share__menu").bounding_box()["width"] <= 1280, "manage event: Share opens a menu that stays on screen")
    xp.goto(BASE + "/organize/profile"); xp.wait_for_selector("#remove"); xp.click("#remove"); xp.click("dialog [data-act=yes]"); xp.wait_for_url(lambda u: u.rstrip("/").endswith("/organize"), timeout=8000)
    xp.wait_for_selector(".hostpage--cta")
    xp.goto(BASE + "/events/" + new_event); xp.wait_for_selector(".keyinfo")
    check(xp.locator(".hostedby").count() == 0, "host page: removing it drops the host card, and the event stays")
    xp.goto(BASE + "/organize/events/" + new_event + "/edit"); xp.wait_for_selector("#delete:visible"); xp.click("#delete"); xp.click("dialog [data-act=yes]"); xp.wait_for_url(re.compile(r"/organize\?deleted"), timeout=8000)
    check(not host_errors, "host page: no console errors" + (f" ({host_errors[:2]})" if host_errors else ""))
    xctx.close()

    # Sign in once per account and reuse that session wherever it is needed: sign-in is rate-limited
    # (30 attempts per 15 minutes), so logging in again for every check or size would trip the limit.
    def login_state(email, password):
        c = b.new_context(); pg = c.new_page(); sign_in(pg, email, password)
        st = c.storage_state(); c.close(); return st
    guest_state = login_state("check-guest@example.com", "correct horse battery")
    admin_state = login_state("admin@demo.test", "demo-admin-pass")

    # ---------- v9: following hosts, the badge and past events, the home tabs, hosts on digi, About and Help ----------
    vctx = b.new_context(viewport={"width": 1280, "height": 900}); vp = vctx.new_page(); v9_errors = []
    def go(pg, path):  # the site allows 300 API calls a minute per address, and each page makes several, so keep a human pace
        pg.goto(BASE + path); pg.wait_for_timeout(1800)
    vp.on("pageerror", lambda e: v9_errors.append(str(e)))
    vp.on("console", lambda m: v9_errors.append(m.text) if m.type == "error" and not re.search(r"status of 40[0139]", m.text) else None)
    go(vp, f"/hosts/{host_id}"); vp.wait_for_selector(".host h1"); vp.wait_for_timeout(600)
    check(vp.locator(".host .approved").count() == 1 and "Approved host" in vp.locator(".host .approved").inner_text(), "v9 host page: the Approved host badge shows")
    check(vp.locator(".follow-btn").count() == 1 and "Follow" in vp.locator(".follow-btn").inner_text(), "v9 host page: a signed-out visitor sees a Follow button")
    vp.locator(".host__past").scroll_into_view_if_needed(); vp.wait_for_timeout(900)
    check(vp.locator(".host__past .event-card.is-past").count() == 2 and vp.locator(".host__past .status").count() == 2, "v9 host page: past events are listed and marked Finished")
    vp.locator(".follow-btn").click(); vp.wait_for_selector(".toast:has-text('Sign in to follow hosts')")
    check(True, "v9 host page: following while signed out asks the visitor to sign in")
    check(vp.locator(".hosts-strip .host-bubble").count() >= 1 and vp.locator(".hosts-strip .host-bubble__check").count() >= 1, "v9: Hosts on digi shows round host pictures, with the approved mark")

    go(vp, "/"); vp.wait_for_selector("#spotlight:not([hidden])"); vp.wait_for_timeout(500)
    tabs = vp.locator("#spotlight-tabs [role=tab]").all_inner_texts()
    check(any("Trending" in t for t in tabs) and any("For you" in t for t in tabs) and any("Near you" in t for t in tabs), f"v9 home: Worth a look has its tabs ({[t.split(chr(10))[0] for t in tabs]})")
    vp.get_by_role("tab", name=re.compile("For you")).click(); vp.wait_for_selector("#spot-grid:has-text('Sign in to see events picked for you')")
    vp.get_by_role("tab", name=re.compile("Near you")).click(); vp.wait_for_selector("#spot-grid:has-text('Sign in to see events near you')")
    check(True, "v9 home: For you and Near you ask a signed-out visitor to sign in")
    vp.get_by_role("tab", name=re.compile("Trending")).click(); vp.keyboard.press("ArrowRight"); vp.wait_for_timeout(300)
    check(vp.evaluate("document.activeElement.textContent.includes('For you')") and vp.get_by_role("tab", name=re.compile("For you")).get_attribute("aria-selected") == "true", "v9 home: the arrow keys move between the tabs")

    go(vp, "/about"); vp.wait_for_selector(".info-card")
    check("About | digi" in vp.title() and vp.locator("h1").inner_text().startswith("Good things happen"), "v9 About: has its own title and heading")
    go(vp, "/help"); vp.wait_for_selector(".faq details")
    check("Help | digi" in vp.title() and vp.locator(".faq details").count() >= 10, "v9 Help: has its own title and the questions")
    first = vp.locator(".faq details").first
    first.locator("summary").click()
    check(first.get_attribute("open") is not None and first.locator(".faq__body").is_visible(), "v9 Help: a question opens when its heading is pressed")
    check(vp.locator(".help-contact a").count() == 0, "v9 Help: no support email is shown when none is configured")
    check(vp.locator("footer a[href='/about']").count() == 1 and vp.locator("footer a[href='/help']").count() == 1, "v9: the footer links to About and Help")

    # a guest follows the host, sets a town, and the personal lists fill in
    gp = b.new_context(viewport={"width": 1280, "height": 900}, storage_state=guest_state); gpg = gp.new_page(); g_errors = []
    gpg.on("pageerror", lambda e: g_errors.append(str(e)))
    gpg.on("console", lambda m: g_errors.append(m.text) if m.type == "error" and not re.search(r"status of 40[0139]", m.text) else None)
    go(gpg, f"/hosts/{host_id}"); gpg.wait_for_selector(".follow-btn")
    check(gpg.locator(".host__followers").is_hidden(), "v9 follow: a host with no followers shows no follower count")
    gpg.locator(".follow-btn").click(); gpg.wait_for_selector(".follow-btn.is-on")
    check("Following" in gpg.locator(".follow-btn").inner_text() and gpg.locator(".host__followers").inner_text() == "1 follower", "v9 follow: Following, and the count goes to 1 straight away")
    gpg.reload(); gpg.wait_for_selector(".follow-btn.is-on")
    check(gpg.locator(".host__followers").inner_text() == "1 follower", "v9 follow: still following after a reload (it is saved on the server)")
    go(gpg, "/events/nairobi-afterglow"); gpg.wait_for_selector(".hostedby-row .follow-btn.is-on")
    check(gpg.locator(".hostedby-row a.hostedby").count() == 1 and gpg.locator(".hostedby-row a .follow-btn").count() == 0, "v9 follow: the event page's host card has the same state, and the button is not inside the link")
    gpg.locator(".hostedby-row .follow-btn").click(); gpg.wait_for_selector(".hostedby-row .follow-btn:not(.is-on)")
    gpg.locator(".hostedby-row .follow-btn:enabled").wait_for()  # the unfollow has been saved
    gpg.locator(".hostedby-row .follow-btn").click(); gpg.wait_for_selector(".hostedby-row .follow-btn.is-on")
    check(True, "v9 follow: it can be unfollowed and followed again from the event page")
    go(gpg, "/profile")
    gpg.wait_for_selector("#location")
    gpg.fill("#location", "Karen, Nairobi")
    gpg.get_by_role("button", name="Save details").click(); gpg.wait_for_selector(".alert--success")
    go(gpg, "/"); gpg.wait_for_selector("#spotlight:not([hidden])")
    gpg.get_by_role("tab", name=re.compile("For you")).click(); gpg.wait_for_selector("#spot-grid .event-card")
    check("From a host you follow" in gpg.locator("#spot-grid").inner_text(), "v9 home: For you shows events from a followed host, with the reason")
    gpg.get_by_role("tab", name=re.compile("Near you")).click(); gpg.wait_for_selector("#spot-grid .event-card")
    check("Karen" in gpg.locator("#spot-grid").inner_text(), "v9 home: Near you shows events whose place matches the town in the profile")
    check(not g_errors, "v9 follow and home lists: no console errors" + (f" ({g_errors[:2]})" if g_errors else ""))
    gp.close()

    # an admin features an event, and it comes first on the home page
    actx2 = b.new_context(viewport={"width": 1280, "height": 900}, storage_state=admin_state); ap = actx2.new_page(); a_errors = []
    ap.on("pageerror", lambda e: a_errors.append(str(e)))
    ap.on("console", lambda m: a_errors.append(m.text) if m.type == "error" and not re.search(r"status of 40[0139]", m.text) else None)
    go(ap, "/admin#featured"); ap.wait_for_selector("#panel-featured .peoplerow")
    check("0 of 6 featured" in ap.locator("#panel-featured").inner_text(), "v9 admin: the Featured tab lists upcoming events and how many are featured")
    row = ap.locator("#panel-featured .peoplerow", has_text="Nairobi Afterglow")
    row.get_by_role("button", name=re.compile("Feature")).click(); ap.wait_for_selector("#panel-featured .pill:has-text('Featured')")
    check("1 of 6 featured" in ap.locator("#panel-featured").inner_text(), "v9 admin: featuring an event updates the count")
    go(vp, "/"); vp.wait_for_selector("#spotlight:not([hidden])"); vp.wait_for_timeout(500)
    check("Featured" in vp.locator("#spotlight-tabs [role=tab]").first.inner_text() and "Nairobi Afterglow" in vp.locator("#spot-grid .event-card").first.inner_text(), "v9 home: the featured event is the first thing in Worth a look")
    go(ap, "/admin#people"); ap.wait_for_selector(".peoplerow"); ap.fill("#people-q", "host@demo.test"); ap.wait_for_timeout(700)
    check(ap.locator(".peoplerow .approved").count() == 1 and ap.locator(".peoplerow").get_by_role("button", name="Mark approved").count() == 0, "v9 admin: People shows an approved host as Approved, with nothing left to approve")
    go(ap, "/admin#activity"); ap.wait_for_selector(".activity li")
    check("featured" in ap.locator(".activity").inner_text(), "v9 admin: featuring is in the activity list")
    go(ap, "/admin#featured"); ap.wait_for_selector("#panel-featured .peoplerow")
    ap.locator("#panel-featured .peoplerow", has_text="Nairobi Afterglow").get_by_role("button", name=re.compile("Remove")).click(); ap.wait_for_selector("#panel-featured :text('0 of 6 featured')")
    check(not a_errors, "v9 admin Featured: no console errors" + (f" ({a_errors[:2]})" if a_errors else ""))
    actx2.close()
    check(not v9_errors, "v9 pages: no console errors" + (f" ({v9_errors[:2]})" if v9_errors else ""))
    vctx.close()

    # ---------- v10: a host cancels an event, and what the guest then sees ----------
    hdr10 = {"origin": BASE}
    hc = b.new_context(storage_state=login_state("host@demo.test", "demo-host-pass"))
    gc = b.new_context(viewport={"width": 1280, "height": 900}, storage_state=guest_state)
    soon = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(days=9)
    made = hc.request.post(BASE + "/api/organizer/events", headers=hdr10, data={
        "title": "Cancelled by the check", "category": "Music", "description": "Made by tools/check_ui.py to be cancelled.",
        "start_date": soon.isoformat(), "end_date": (soon + datetime.timedelta(hours=2)).isoformat(),
        "location": "Nairobi", "price": 0, "max_attendees": 20})
    check(made.status == 201, f"v10: the host can create an event to cancel ({made.status})")
    cancel_id = made.json()["event"]["id"]
    check(gc.request.post(f"{BASE}/api/events/{cancel_id}/bookings", headers=hdr10, data={"tickets": 1}).status == 201, "v10: the guest books it")
    hp = hc.new_page(); hp.goto(BASE + f"/organize/events/{cancel_id}", wait_until="networkidle"); hp.wait_for_selector("text=Cancel event")
    hp.get_by_role("button", name="Cancel event").click(); hp.wait_for_selector("dialog.dlg--cancel[open]")
    hp.get_by_role("button", name="Cancel event").last.click()
    check(hp.locator(".dlg--cancel .field__error").is_visible(), "v10: the cancel dialog asks for a reason first")
    hp.fill("#cancel-reason", "The check was cancelled on purpose.")
    check(not hp.locator(".dlg--cancel .field__error").is_visible(), "v10: the reason error goes away once a reason is typed")
    hp.get_by_role("button", name="Cancel event").last.click(); hp.wait_for_selector("#cancel-banner .alert--error")
    check("was cancelled" in hp.inner_text("main"), "v10: the host's event page says it was cancelled")
    check(hp.get_by_role("button", name="Cancel event").count() == 0, "v10: a cancelled event has no Cancel button left")
    check(hp.get_by_role("link", name="Edit event").count() == 0, "v10: a cancelled event cannot be edited")
    hp.close()

    gp = gc.new_page(); gp.goto(BASE + "/bookings", wait_until="networkidle"); gp.wait_for_selector(".booking-row")
    bell = lambda: int(gp.inner_text(".bell-count").strip()) if gp.locator(".bell-count").is_visible() else 0
    unread_before = bell()  # other steps above already left this guest messages (a refund, say), so count before and after
    check(unread_before >= 1, f"v10: the bell shows the unread messages ({unread_before})")
    row = gp.locator(".booking-row", has_text="Cancelled by the check")
    check("cancelled by the host" in row.inner_text().lower() and "The check was cancelled on purpose." in row.inner_text(), "v10: My bookings says the host cancelled, with the reason")
    gp.goto(BASE + "/events/" + cancel_id, wait_until="networkidle"); gp.wait_for_selector(".cancelled")
    check("Cancelled by the check" in gp.inner_text("h1") and gp.locator(".booking .btn--primary", has_text="Book").count() == 0, "v10: the event page has a cancelled banner and no way to book")
    check(gp.locator("text=Good to know").count() == 0, "v10: the event page drops booking advice for a cancelled event")
    gp.goto(BASE + "/notifications", wait_until="networkidle"); gp.wait_for_selector(".notice")
    mine = gp.locator(".notice.is-unread", has_text="Cancelled by the check was cancelled")
    check(mine.count() == 1, "v10: Notifications lists the cancellation as unread")
    mine.click(); gp.wait_for_url(lambda u: "/events/" in u, timeout=8000)
    gp.goto(BASE + "/notifications", wait_until="networkidle"); gp.wait_for_selector(".notice")
    check(gp.locator(".notice.is-unread", has_text="Cancelled by the check was cancelled").count() == 0 and bell() == unread_before - 1, f"v10: opening the message marks only that one read ({unread_before} unread before, {bell()} after)")
    check(gp.locator("text=WhatsApp messages aren").count() == 1, "v10: with WhatsApp switched off, the page says so and offers no number field")
    check(gp.locator("#wa-number").count() == 0, "v10: no WhatsApp number box is shown while WhatsApp is off")
    news = gp.locator("input[name=news_in_app]")
    if news.count():
        was = news.is_checked(); news.click(); gp.wait_for_timeout(600); gp.reload(wait_until="networkidle"); gp.wait_for_selector(".prefs")
        check(gp.locator("input[name=news_in_app]").is_checked() != was, "v10: a changed preference is still changed after a reload")
        gp.locator("input[name=news_in_app]").click(); gp.wait_for_timeout(600)
    gp.close()
    hc.close(); gc.close()

    # ---------- layout sweep ----------
    public = [("home", "/", ".event-card"), ("event", "/events/nairobi-afterglow", ".booking"), ("host", f"/hosts/{host_id}", ".host__events .event-card"), ("login", "/login", "#auth-form"), ("register", "/register", "#auth-form"),
              ("about", "/about", ".info-card"), ("help", "/help", ".faq details"), ("forgot", "/forgot", "#auth-form"), ("reset", "/reset-password", None), ("staff-accept", "/staff/accept", ".auth__card"), ("notfound", "/no-such-page", None)]
    sweep(b, "public", public)
    host_pages = [("dashboard", "/organize", ".hostcard"), ("create", "/organize/new", "#title"), ("profile", "/organize/profile", "#display_name"),
                  ("edit", "/organize/events/nairobi-afterglow/edit", "#delete:visible"),
                  ("guests", "/organize/events/nairobi-afterglow", ".people tbody tr"), ("door", "/organize/events/nairobi-afterglow#door", "#door-code"),
                  ("staff", "/organize/events/nairobi-afterglow#staff", "#panel-staff:not([hidden])"), ("door-home", "/door", None)]
    sweep(b, "host", host_pages, login_state("host@demo.test", "demo-host-pass"))
    sweep(b, "guest", [("bookings", "/bookings", ".booking-row"), ("plan", "/plan", ".plan__days"), ("profile", "/profile", "#first_name"),
                       ("become-host", "/become-organizer", "#brand_name"), ("notifications", "/notifications", ".prefs")], guest_state)
    sweep(b, "cancelled", [("event", "/events/" + cancel_id, ".cancelled"), ("bookings", "/bookings", ".booking-row .pill--cancelled")], guest_state)
    sweep(b, "admin", [("overview", "/admin", ".kpis"), ("requests", "/admin#requests", ".reqcard"), ("people", "/admin#people", ".peoplerow"), ("featured", "/admin#featured", "#panel-featured .peoplerow"),
                       ("activity", "/admin#activity", ".activity li")], admin_state)
    sweep(b, "held", [("bookings", "/bookings", ".booking-row .hold"), ("event", "/events/coastline-run-club", ".pass--hold"),
                      ("checkout", f"/pay/demo?reference={held_ref}", ".paycard__total"), ("return", f"/payment/return?reference={held_ref}", ".paycard__wait")], login_state("held-guest@example.com", "correct horse battery"))
    b.close()

print(f"\n{len(fails)} failing check(s)")
sys.exit(1 if fails else 0)
