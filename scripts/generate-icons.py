#!/usr/bin/env python3
"""Generate ARJO Shot icons. Flat 2D, ARJO red dominant, glossy black, gold.
No white anywhere: the checker in tests/check-icons.py enforces it.
Owner: A.R.J."""
from PIL import Image, ImageDraw, ImageFilter
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SS = 4  # supersample factor for smooth edges


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def draw_icon(size, maskable=False):
    s = size * SS
    top, bottom = (255, 42, 60), (122, 0, 18)  # vivid glossy red gradient
    gradient = Image.new("RGB", (1, s))
    for y in range(s):
        gradient.putpixel((0, y), lerp(top, bottom, y / max(1, s - 1)))
    img = gradient.resize((s, s))
    # diagonal sheen band, kept red (never towards white)
    sheen = Image.new("L", (s, s), 0)
    sd = ImageDraw.Draw(sheen)
    sd.polygon([(0, s * 0.42), (s * 0.42, 0), (s * 0.78, 0), (0, s * 0.78)], fill=26)
    img = Image.composite(
        Image.new("RGB", (s, s), (255, 68, 86)), img,
        sheen.filter(ImageFilter.GaussianBlur(s * 0.06)).point(lambda v: v * 5))
    d = ImageDraw.Draw(img)
    pad = s * (0.20 if maskable else 0.16)
    # crop-corner brackets in gold
    arm, thick = s * 0.16, max(2, int(s * 0.035))
    gold = (245, 197, 66)
    for cx, cy, dx, dy in [(pad, pad, 1, 1), (s - pad, pad, -1, 1),
                           (pad, s - pad, 1, -1), (s - pad, s - pad, -1, -1)]:
        d.line([(cx, cy), (cx + dx * arm, cy)], fill=gold, width=thick)
        d.line([(cx, cy), (cx, cy + dy * arm)], fill=gold, width=thick)
    # camera body: glossy black rounded rectangle
    bx0, by0, bx1, by1 = s * 0.22, s * 0.34, s * 0.78, s * 0.72
    d.rounded_rectangle([bx0, by0, bx1, by1], radius=s * 0.07,
                        fill=(18, 6, 10), outline=gold, width=max(2, int(s * 0.016)))
    # viewfinder bump
    d.rounded_rectangle([s * 0.40, s * 0.27, s * 0.60, s * 0.36], radius=s * 0.03,
                        fill=(18, 6, 10), outline=gold, width=max(2, int(s * 0.014)))
    # lens: gold ring, black glass, red core, gold glint
    cx, cy = s * 0.50, s * 0.53
    for r, colour in [(0.145, gold), (0.118, (30, 10, 16)), (0.082, (227, 6, 19)), (0.040, (90, 0, 12))]:
        d.ellipse([cx - s * r, cy - s * r, cx + s * r, cy + s * r], fill=colour)
    d.ellipse([cx - s * 0.062, cy - s * 0.085, cx - s * 0.028, cy - s * 0.051], fill=gold)
    # shutter / flash dot
    d.ellipse([s * 0.665, s * 0.395, s * 0.715, s * 0.445], fill=(255, 42, 60))
    return img.resize((size, size), Image.LANCZOS)


def main():
    targets = [
        ("icon-1024.png", 1024, False),
        ("icon-512.png", 512, False),
        ("icon-192.png", 192, False),
        ("icon-maskable-512.png", 512, True),
        ("apple-touch-icon.png", 180, False),
    ]
    for name, size, maskable in targets:
        draw_icon(size, maskable).save(os.path.join(ROOT, name))
        print("wrote", name, size)


if __name__ == "__main__":
    main()
