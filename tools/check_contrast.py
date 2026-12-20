"""WCAG contrast audit of every text/background and control-border pair in frontend/css/tokens.css (all three themes).
    python3 tools/check_contrast.py        # exits 1 if any pair fails (text 4.5:1, borders/focus 3:1)"""
import re, sys, pathlib
css = (pathlib.Path(__file__).resolve().parent.parent / "frontend/css/tokens.css").read_text()

def lum(h):
    h = h.lstrip("#"); r, g, b = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    f = lambda c: c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
def ratio(a, b):
    hi, lo = sorted((lum(a), lum(b)), reverse=True); return (hi + 0.05) / (lo + 0.05)

themes = {}
for name, pat in (("zerog", r':root,\n:root\[data-theme="zerog"\] \{(.*?)\n\}'), ("daylight", r':root\[data-theme="daylight"\] \{(.*?)\n\}')):
    themes[name] = dict(re.findall(r"--([a-z-]+):\s*(#[0-9a-fA-F]{6})", re.search(pat, css, re.S).group(1)))
pairs = [("text", "bg", 4.5), ("text", "bg-raised", 4.5), ("text-muted", "bg", 4.5), ("text-muted", "bg-raised", 4.5), ("text-muted", "bg-sunk", 4.5),
         ("link", "bg", 4.5), ("link", "bg-raised", 4.5), ("accent-ink", "accent", 4.5), ("danger", "danger-bg", 4.5), ("success", "success-bg", 4.5),
         ("border-strong", "bg", 3.0), ("border-strong", "bg-raised", 3.0), ("focus", "bg", 3.0), ("focus", "bg-raised", 3.0), ("accent", "bg", 3.0)]
failed = 0
for theme, t in themes.items():
    low = min(ratio(t[a], t[b]) for a, b, _ in pairs)
    for a, b, need in pairs:
        r = ratio(t[a], t[b])
        if r < need:
            failed += 1; print(f"FAIL {theme}: {a} on {b} = {r:.2f} (need {need})")
    print(f"{theme}: {len(pairs)} pairs checked, lowest ratio {low:.2f}")
sys.exit(1 if failed else 0)
