#!/usr/bin/env python3
"""Renders Kairo's launch visuals in the Veron locked style.
Usage: python3 scripts/brand.py   (needs Pillow)   -> writes into assets/
"""
from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONTS = os.path.join(ROOT, "web", "fonts")
OUT = os.path.join(ROOT, "assets")
BOLD = os.path.join(FONTS, "Poppins-Bold.ttf")
MED = os.path.join(FONTS, "Poppins-Medium.ttf")
REG = os.path.join(FONTS, "Poppins-Regular.ttf")

PAPER = (244, 242, 237); INK = (17, 17, 19); MUTE = (150, 147, 140)
DARK = (13, 13, 15); LIGHT = (245, 243, 238); MUTE_D = (140, 138, 133)
BYLINE = "BHAVYA VAGHANI  /  VERON LAB"
LABEL = "KAIRO"
_d = ImageDraw.Draw(Image.new("RGB", (8, 8)))
SS = 2  # supersample for crisp edges


def F(path, size):
    return ImageFont.truetype(path, int(size))


def track(d, xy, t, f, fill, tr=0):
    x, y = xy
    for c in t:
        d.text((x, y), c, font=f, fill=fill)
        x += d.textlength(c, font=f) + tr
    return x


def wrap(d, t, f, mw):
    out, cur = [], ""
    for w in t.split():
        s = (cur + " " + w).strip()
        if d.textlength(s, font=f) <= mw:
            cur = s
        else:
            out.append(cur)
            cur = w
    if cur:
        out.append(cur)
    return out


def fit_block(t, mw, mh, lh=1.06, hi=200):
    lo = 30
    while lo < hi:
        m = (lo + hi + 1) // 2
        f = F(BOLD, m)
        ls = wrap(_d, t, f, mw)
        if len(ls) * int(m * lh) <= mh and all(_d.textlength(l, font=f) <= mw for l in ls):
            lo = m
        else:
            hi = m - 1
    return lo


def arrow(d, x, y, col, w=54, s=1):
    d.line([(x, y), (x + w * s, y)], fill=col, width=4 * s)
    d.line([(x + (w - 17) * s, y - 13 * s), (x + w * s, y), (x + (w - 17) * s, y + 13 * s)], fill=col, width=4 * s)


def orb(d, x, y, h, bars, text=None, font=None, bg=(28, 28, 31), edge=(60, 60, 64), bar=LIGHT, txt=LIGHT):
    """The product's voice orb: a capsule with rounded bars. bars = list of 0..1 heights."""
    bw, gap, pad = h * 0.09, h * 0.075, h * 0.42
    bars_w = len(bars) * bw + (len(bars) - 1) * gap
    tw = d.textlength(text, font=font) + h * 0.35 if text else 0
    w = pad * 2 + bars_w + tw
    d.rounded_rectangle([x, y, x + w, y + h], radius=h / 2, fill=bg, outline=edge, width=max(2, int(h * 0.03)))
    cx = x + pad
    for v in bars:
        bh = max(bw, (h * 0.62) * v)
        d.rounded_rectangle([cx, y + h / 2 - bh / 2, cx + bw, y + h / 2 + bh / 2], radius=bw / 2, fill=bar)
        cx += bw + gap
    if text:
        d.text((cx - gap + h * 0.3, y + h / 2), text, font=font, fill=txt, anchor="lm")
    return w


def keycap(d, x, y, s, label, fill=(30, 30, 33), edge=(70, 70, 74), ink=LIGHT):
    d.rounded_rectangle([x, y + s * 0.06, x + s, y + s * 1.06], radius=s * 0.18, fill=(8, 8, 9))
    d.rounded_rectangle([x, y, x + s, y + s], radius=s * 0.18, fill=fill, outline=edge, width=max(2, int(s * 0.025)))
    w = max(2, int(s * 0.022))
    if label == "control":
        # Mac control key: caret top right (drawn with lines, no glyph), word bottom left.
        cx, cy, c = x + s * 0.76, y + s * 0.2, s * 0.08
        d.line([(cx - c, cy + c * 0.7), (cx, cy - c * 0.3), (cx + c, cy + c * 0.7)], fill=ink, width=w, joint="curve")
        d.text((x + s * 0.14, y + s * 0.62), "control", font=F(MED, s * 0.17), fill=ink)
        return
    d.text((x + s * 0.16, y + s * 0.16), label, font=F(MED, s * 0.26), fill=ink)
    # globe glyph drawn with lines (no emoji)
    gx, gy, r = x + s * 0.72, y + s * 0.74, s * 0.12
    d.ellipse([gx - r, gy - r, gx + r, gy + r], outline=MUTE_D, width=w)
    d.ellipse([gx - r * 0.45, gy - r, gx + r * 0.45, gy + r], outline=MUTE_D, width=w)
    d.line([(gx - r, gy), (gx + r, gy)], fill=MUTE_D, width=w)


VOICE = [0.25, 0.45, 0.75, 0.95, 1.0, 0.8, 0.55, 0.35, 0.22]


def hero(path, W=1280, H=640):
    """GitHub social preview + README banner. DARK ground."""
    S = SS
    im = Image.new("RGB", (W * S, H * S), DARK)
    d = ImageDraw.Draw(im)
    M = round(W * 0.07) * S
    track(d, (M, M), LABEL, F(MED, 22 * S), MUTE_D, 6 * S)
    d.rectangle([M, M + 46 * S, M + 70 * S, M + 49 * S], fill=LIGHT)
    fh = F(BOLD, 74 * S)
    y = int(H * 0.30) * S
    d.text((M, y), "Talk to your Mac.", font=fh, fill=MUTE_D)
    d.text((M, y + int(74 * 1.06) * S), "It does the rest.", font=fh, fill=LIGHT)
    fs = F(REG, 24 * S)
    sy = y + int(74 * 2.12) * S + 26 * S
    d.text((M, sy), "Open-source voice control for macOS.", font=fs, fill=(205, 203, 198))
    d.text((M, sy + 36 * S), "Your keys. Free with Groq. AGPL-3.0.", font=fs, fill=MUTE_D)
    track(d, (M, H * S - M - 4 * S), BYLINE, F(MED, 18 * S), MUTE_D, 3 * S)
    # right side: fn keycap + orb
    k = 118 * S
    kx, ky = int(W * 0.665) * S, int(H * 0.28) * S
    keycap(d, kx, ky, k, "control")
    keycap(d, kx + k + 18 * S, ky, k, "control")
    track(d, (kx, ky + k + 28 * S), "DOUBLE-TAP AND TALK", F(MED, 17 * S), MUTE_D, 4 * S)
    orb(d, kx - 40 * S, ky + k + 80 * S, 58 * S, VOICE, "Opening Safari", F(MED, 21 * S))
    im.resize((W, H), Image.LANCZOS).save(path)
    print(path)


def carousel(heads, sub, outdir, prefix="launch"):
    """Family A: one sentence split across slides; last slide dark."""
    W, H, M = 1080, 1350, 96
    size = min(fit_block(h, W - 2 * M, 600) for h in heads)
    FH = F(BOLD, size); LH = int(size * 1.06); n = len(heads)
    for i, head in enumerate(heads):
        dark = i == n - 1
        bg, ink, mute = (DARK, LIGHT, MUTE_D) if dark else (PAPER, INK, MUTE)
        im = Image.new("RGB", (W, H), bg); d = ImageDraw.Draw(im)
        track(d, (M, M + 4), LABEL, F(MED, 24), mute, 6)
        d.rectangle([M, M + 52, M + 86, M + 55], fill=ink)
        lines = wrap(d, head, FH, W - 2 * M)
        y = (H - len(lines) * LH) // 2 - 46
        for l in lines:
            d.text((M, y), l, font=FH, fill=ink); y += LH
        if dark and sub:
            fs = F(REG, 31)
            for j, l in enumerate(wrap(d, sub, fs, W - 2 * M - 60)):
                d.text((M, y + 38 + j * 44), l, font=fs, fill=mute)
        track(d, (M, H - M - 14), f"{i + 1:02d} / {n:02d}", F(MED, 22), mute, 3)
        if dark:
            track(d, (M, H - M - 58), BYLINE, F(MED, 22), mute, 3)
        else:
            arrow(d, W - M - 54, H - M - 2, mute)
        p = os.path.join(outdir, f"{prefix}_{i + 1}.png"); im.save(p); print(p)


def icon(path, size=1024):
    """App mark: dark rounded square with the voice bars."""
    S = 2; s = size * S
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=s * 0.225, fill=DARK)
    bars = [0.34, 0.62, 1.0, 0.62, 0.34]
    bw, gap = s * 0.085, s * 0.06
    total = len(bars) * bw + (len(bars) - 1) * gap
    x = (s - total) / 2
    for v in bars:
        h = s * 0.5 * v
        d.rounded_rectangle([x, s / 2 - h / 2, x + bw, s / 2 + h / 2], radius=bw / 2, fill=LIGHT)
        x += bw + gap
    im.resize((size, size), Image.LANCZOS).save(path); print(path)


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    hero(os.path.join(OUT, "social-preview.png"))
    icon(os.path.join(OUT, "icon.png"))
    carousel(
        ["Your Mac can finally listen.",
         "Big tech wants a subscription.",
         "So I open-sourced it."],
        sub="Kairo. Hold one key, talk, and your Mac does it. Free with your own keys.",
        outdir=OUT,
    )
