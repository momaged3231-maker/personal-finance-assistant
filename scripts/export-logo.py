"""Procedural Sahby logo — drawn at 4x supersample, exported to every size.

Mark: a friendly chat bubble (the companion "صحبي") with a gold coin
overlapping its top-right corner and three chat dots inside.
Identity (design-system/sahby/MASTER.md): deep green #0E5C43, gold #A9812F,
ivory #FFFDF8, sand paper #F6F1E7.

Outputs into public/:
  favicon.ico (16/32/48), favicon-16.png, favicon-32.png
  apple-touch-icon.png (180), icon-192.png, icon-512.png
  icon-maskable-512.png (ivory, mark inside the 72% safe zone)
  logo-mark.png (transparent 512, for in-page use)
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"

GREEN = (14, 92, 67)
GREEN_DARK = (10, 68, 50)
GOLD = (169, 129, 47)
GOLD_DARK = (138, 106, 36)
IVORY = (255, 253, 248)

S = 2048  # supersample canvas


def draw_mark(bubble: tuple, dots: tuple) -> Image.Image:
    """Transparent RGBA mark: bubble + tail + coin + chat dots."""
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # Bubble body
    box = [int(S * 0.16), int(S * 0.24), int(S * 0.76), int(S * 0.62)]
    d.rounded_rectangle(box, radius=int(S * 0.11), fill=bubble + (255,))
    # Tail (bottom-left, pointing down-left like a chat bubble)
    x0, _y0, x1, y1 = box
    tail = [
        (int(S * 0.24), int(S * 0.60)),
        (int(S * 0.46), int(S * 0.60)),
        (int(S * 0.24), int(S * 0.80)),
    ]
    d.polygon(tail, fill=bubble + (255,))
    # Smooth the join: cover the seam with a matching ellipse.
    d.ellipse([int(S * 0.20), int(S * 0.54), int(S * 0.50), int(S * 0.66)], fill=bubble + (255,))
    # Coin overlapping top-right
    cx, cy, r = int(S * 0.74), int(S * 0.28), int(S * 0.165)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GOLD + (255,))
    ri = int(r * 0.72)
    d.ellipse([cx - ri, cy - ri, cx + ri, cy + ri], outline=GOLD_DARK + (255,), width=int(S * 0.012))
    # Center diamond (coin stamp)
    cr = int(r * 0.30)
    d.polygon(
        [(cx, cy - cr), (cx + cr, cy), (cx, cy + cr), (cx - cr, cy)],
        fill=GOLD_DARK + (255,),
    )
    # Chat dots inside bubble
    dy = int(S * 0.43)
    for frac in (0.33, 0.46, 0.59):
        dx = int(S * frac)
        dr = int(S * 0.038)
        d.ellipse([dx - dr, dy - dr, dx + dr, dy + dr], fill=dots + (255,))
    return img


def tile(mark: Image.Image, bg: tuple, size: int, scale: float) -> Image.Image:
    canvas = Image.new("RGB", (size, size), bg)
    m = mark.resize((int(size * scale), int(size * scale)), Image.LANCZOS)
    x = (size - m.width) // 2
    y = (size - m.height) // 2
    canvas.paste(m, (x, y), m)
    return canvas


def main() -> None:
    mark_on_green = draw_mark(IVORY, GREEN)
    mark_on_ivory = draw_mark(GREEN, IVORY)

    tile(mark_on_green, GREEN, 512, 0.84).save(PUBLIC / "icon-512.png")
    tile(mark_on_green, GREEN, 192, 0.84).save(PUBLIC / "icon-192.png")
    tile(mark_on_green, GREEN, 180, 0.84).save(PUBLIC / "apple-touch-icon.png")
    tile(mark_on_green, GREEN, 32, 0.88).save(PUBLIC / "favicon-32.png")
    tile(mark_on_green, GREEN, 16, 0.88).save(PUBLIC / "favicon-16.png")
    tile(mark_on_ivory, IVORY, 512, 0.66).save(PUBLIC / "icon-maskable-512.png")
    mark_on_green.resize((512, 512), Image.LANCZOS).save(PUBLIC / "logo-mark-512.png")
    mark_on_ivory.resize((512, 512), Image.LANCZOS).save(PUBLIC / "logo-mark-green-512.png")

    ico_base = tile(mark_on_green, GREEN, 48, 0.88)
    ico_base.save(PUBLIC / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
    print("logo exports done")


if __name__ == "__main__":
    main()
