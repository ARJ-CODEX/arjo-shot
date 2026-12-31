#!/usr/bin/env python3
"""Icon checks: sizes, no white / near-white pixels, red dominance."""
from PIL import Image
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXPECTED = {
    "icon-1024.png": 1024,
    "icon-512.png": 512,
    "icon-192.png": 192,
    "icon-maskable-512.png": 512,
    "apple-touch-icon.png": 180,
}

failures = []
for name, size in EXPECTED.items():
    path = os.path.join(ROOT, name)
    if not os.path.exists(path):
        failures.append(f"{name} missing")
        continue
    img = Image.open(path).convert("RGB")
    if img.size != (size, size):
        failures.append(f"{name} is {img.size}, expected {size}x{size}")
    pixels = list(img.getdata())
    near_white = sum(1 for r, g, b in pixels if r > 240 and g > 240 and b > 240)
    if near_white:
        failures.append(f"{name} has {near_white} near-white pixels")
    red_dominant = sum(1 for r, g, b in pixels if r > 110 and r > g + 40 and r > b + 40)
    if red_dominant < len(pixels) * 0.35:
        failures.append(f"{name} is not red-dominant ({red_dominant}/{len(pixels)})")
    print(f"{name}: {size}x{size}, near-white={near_white}, red-dominant={red_dominant}/{len(pixels)}")

if failures:
    print("ICON CHECK FAILED:")
    for failure in failures:
        print(" -", failure)
    sys.exit(1)
print("Icon check passed.")
