"""WCAG 2.2 contrast check for the design tokens in src/styles/tokens.css.

    python scripts/contrast.py

Text pairs must reach 4.5:1 (AA, normal text); UI boundaries 3:1 (SC 1.4.11).
Exit code 1 if any pair fails."""
import re, sys, pathlib

css = pathlib.Path(__file__).resolve().parent.parent.joinpath("src/styles/tokens.css").read_text(encoding="utf8")
tok = dict(re.findall(r"--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})", css))

def lum(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    c = [x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

def ratio(a, b):
    a, b = lum(a), lum(b)
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)

TEXT = ["text", "text-2", "accent", "warn", "danger", "info", "gold-text"]
BGS = ["bg", "bg-2", "surface"]
pairs = [(f, b, 4.5) for f in TEXT for b in BGS]
pairs += [("accent", "accent-soft", 4.5), ("warn", "warn-soft", 4.5), ("danger", "danger-soft", 4.5), ("info", "info-soft", 4.5),
          ("text-2", "accent-soft", 4.5), ("text", "danger-soft", 4.5)]
pairs += [("border-strong", "bg-2", 3.0), ("border-strong", "bg", 3.0)]
white = [("accent", 4.5), ("accent-strong", 4.5), ("danger", 4.5), ("danger-strong", 4.5)]

fail = False
for f, b, need in pairs:
    r = ratio(tok[f], tok[b]); ok = r >= need; fail |= not ok
    print(f"{'PASS' if ok else 'FAIL'} {f:14} on {b:12} {r:5.2f} (needs {need})")
for b, need in white:
    r = ratio("#FFFFFF", tok[b]); ok = r >= need; fail |= not ok
    print(f"{'PASS' if ok else 'FAIL'} white          on {b:12} {r:5.2f} (needs {need})")
sys.exit(1 if fail else 0)
