#!/usr/bin/env python3
"""Generate PWA icons + iOS splash screens from the brand mark in
client/public/favicon.svg (indigo->purple gradient, white spark).

Drawn with Pillow at 4x and downscaled for clean edges.
Outputs into client/public/icons/ and client/public/splash/.
Re-run after any logo change:  python3 scripts/generate-pwa-icons.py
"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(__file__), "..", "client", "public")
ICONS = os.path.join(ROOT, "icons")
SPLASH = os.path.join(ROOT, "splash")
os.makedirs(ICONS, exist_ok=True)
os.makedirs(SPLASH, exist_ok=True)

TOP = (99, 102, 241)      # #6366f1 brand-500
BOTTOM = (168, 85, 247)   # #a855f7
SS = 4  # supersample factor


def gradient(size, top=TOP, bottom=BOTTOM):
    """Diagonal gradient matching the favicon (x1=0,y1=0 -> x2=1,y2=1)."""
    small = Image.new("RGB", (256, 256))
    px = small.load()
    for y in range(256):
        for x in range(256):
            t = (x + y) / 510
            px[x, y] = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
    return small.resize((size, size), Image.BILINEAR)


def spark(draw, cx, cy, r, fill=(255, 255, 255, 255)):
    """Four-point spark, same proportions as favicon path (r=14 in 64 box)."""
    inner = r * 0.229  # 3.2/14
    pts = [(cx, cy - r), (cx + inner, cy - inner), (cx + r, cy),
           (cx + inner, cy + inner), (cx, cy + r), (cx - inner, cy + inner),
           (cx - r, cy), (cx - inner, cy - inner)]
    draw.polygon(pts, fill=fill)


def mark(size, maskable=False, rounded=True):
    """App icon: gradient tile + spark + dot (favicon geometry, 64-box)."""
    s = size * SS
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    grad = gradient(s).convert("RGBA")
    if maskable or not rounded:
        img.paste(grad, (0, 0))
    else:
        mask = Image.new("L", (s, s), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 14 / 64), fill=255)
        img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    # Maskable safe zone is the center 80% circle: shrink the mark.
    scale = 0.78 if maskable else 1.0
    cx = cy = s / 2
    spark(d, cx, cy - s * 0.055 * scale, s * 14 / 64 * scale)
    dr = s * 4 / 64 * scale
    dx, dy = cx + s * 14 / 64 * scale, cy + s * 12 / 64 * scale
    d.ellipse([dx - dr, dy - dr, dx + dr, dy + dr], fill=(255, 255, 255, 217))
    return img.resize((size, size), Image.LANCZOS)


def font(px):
    for path in ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
                 "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                 "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
                 "/usr/share/fonts/dejavu/DejaVuSans.ttf"):
        if os.path.exists(path):
            return ImageFont.truetype(path, px)
    return ImageFont.load_default()


def splash(w, h):
    img = gradient(max(w, h)).crop((0, 0, w, h)).convert("RGBA")
    d = ImageDraw.Draw(img)
    icon = mark(512, rounded=True)
    iw = int(min(w, h) * 0.34)
    icon = icon.resize((iw, iw), Image.LANCZOS)
    img.paste(icon, ((w - iw) // 2, int(h * 0.40) - iw // 2), icon)
    text = "Social"
    f = font(int(min(w, h) * 0.085))
    bbox = d.textbbox((0, 0), text, font=f)
    d.text(((w - (bbox[2] - bbox[0])) / 2 - bbox[0], int(h * 0.40) + iw // 2 + int(min(w, h) * 0.05)),
           text, font=f, fill=(255, 255, 255, 255))
    return img.convert("RGB")


mark(192).save(os.path.join(ICONS, "icon-192.png"))
mark(512).save(os.path.join(ICONS, "icon-512.png"))
mark(512, maskable=True).save(os.path.join(ICONS, "icon-maskable-512.png"))
mark(180, rounded=False).save(os.path.join(ICONS, "apple-touch-icon.png"))

# Common iPhone/iPad portrait splash sizes (device px).
for w, h in [(750, 1334), (828, 1792), (1125, 2436), (1170, 2532),
             (1179, 2556), (1242, 2688), (1284, 2778), (1290, 2796),
             (1536, 2048)]:
    splash(w, h).save(os.path.join(SPLASH, f"splash-{w}x{h}.png"), optimize=True)

print("icons + splash written to", ROOT)
