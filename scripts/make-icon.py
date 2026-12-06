#!/usr/bin/env python3
"""Erzeugt das App-Icon (zwei schwarze Kätzchen vor dem Mond) als SVG und als Android-Vektor.

Aufruf: python3 scripts/make-icon.py
Schreibt: public/icon.svg, scripts/native/ic_launcher_{background,foreground,monochrome}.xml
(Die PNGs public/icon-192.png / icon-512.png werden aus icon.svg gerendert.)
"""
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
SKY_TOP, SKY_BOTTOM = "#33256a", "#120d26"
MOON, CRATER, GLOW = "#f7e9bd", "#e6d29a", "#f7e9bd"
GROUND = "#221a45"
FUR, EYE, PUPIL, NOSE = "#0a0812", "#ffd23f", "#1b1300", "#f19bb8"


def f(n):
    return ("%.1f" % n).rstrip("0").rstrip(".")


def ellipse(cx, cy, rx, ry):
    return "M%s,%s a%s,%s 0 1,0 %s,0 a%s,%s 0 1,0 %s,0 Z" % (f(cx - rx), f(cy), f(rx), f(ry), f(2 * rx), f(rx), f(ry), f(-2 * rx))


def kitten(cx, by, s, tail_left=False, look=0.0):
    """Sitzendes Kätzchen. by = Unterkante, s = Größe, look = Blickrichtung (-1 links … 1 rechts)."""
    k = -1 if tail_left else 1
    X = lambda dx: cx + dx * s
    Y = lambda dy: by - dy * s
    body = ellipse(X(0), Y(60), 56 * s, 64 * s)
    head = ellipse(X(0), Y(140), 52 * s, 45 * s)
    # Ohren (leicht abgerundete Spitzen)
    ear = lambda m: "M%s,%s L%s,%s Q%s,%s %s,%s L%s,%s Z" % (f(X(m * 49)), f(Y(146)), f(X(m * 45)), f(Y(198)), f(X(m * 43)), f(Y(206)), f(X(m * 37)), f(Y(201)), f(X(m * 9)), f(Y(178)))
    tail = "M%s,%s C%s,%s %s,%s %s,%s" % (f(X(k * 40)), f(Y(12)), f(X(k * 108)), f(Y(8)), f(X(k * 118)), f(Y(78)), f(X(k * 86)), f(Y(110)))
    ex = look * 5
    eyes = ellipse(X(-19 + ex), Y(142), 11 * s, 12.5 * s) + " " + ellipse(X(19 + ex), Y(142), 11 * s, 12.5 * s)
    pupils = ellipse(X(-19 + ex * 1.6), Y(142), 3.2 * s, 9 * s) + " " + ellipse(X(19 + ex * 1.6), Y(142), 3.2 * s, 9 * s)
    shine = ellipse(X(-15 + ex), Y(147), 2.6 * s, 2.6 * s) + " " + ellipse(X(23 + ex), Y(147), 2.6 * s, 2.6 * s)
    nose = "M%s,%s L%s,%s L%s,%s Z" % (f(X(-5 + ex)), f(Y(126)), f(X(5 + ex)), f(Y(126)), f(X(ex)), f(Y(120)))
    return {
        "fur": [body, ellipse(X(-21), Y(7), 17 * s, 9 * s), ellipse(X(21), Y(7), 17 * s, 9 * s), head, ear(-1), ear(1)],
        "tail": tail, "tail_w": 16 * s,
        "eyes": eyes, "pupils": pupils, "shine": shine, "nose": nose,
    }


CATS = [kitten(194, 452, 1.0, tail_left=True, look=0.35), kitten(322, 456, 0.84, look=-0.45)]
MOON_C = (256, 236, 168)
CRATERS = [(196, 150, 24), (318, 182, 15), (292, 118, 10), (172, 228, 11), (352, 278, 9)]
STARS = [(64, 92, 4), (444, 66, 3.5), (470, 176, 2.5), (54, 214, 2.5), (408, 120, 2), (112, 42, 2.2), (474, 300, 2)]
GROUND_D = "M-20,422 Q256,372 532,422 L532,532 L-20,532 Z"


def circle(cx, cy, r):
    return ellipse(cx, cy, r, r)


def svg():
    o = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">',
         '  <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="%s"/><stop offset="1" stop-color="%s"/></linearGradient></defs>' % (SKY_TOP, SKY_BOTTOM),
         '  <rect width="512" height="512" rx="112" fill="url(#sky)"/>']
    o += fg_paths_svg()
    o.append("</svg>")
    return "\n".join(o) + "\n"


def layers():
    """(Art, Farbe, Pfad, Deckkraft, Strichbreite) in Zeichenreihenfolge – für SVG und Android gleich."""
    L = [("fill", GLOW, circle(MOON_C[0], MOON_C[1], MOON_C[2] + 44), 0.05, None),
         ("fill", GLOW, circle(MOON_C[0], MOON_C[1], MOON_C[2] + 22), 0.08, None),
         ("fill", MOON, circle(*MOON_C), 1, None),
         ("fill", CRATER, " ".join(circle(*c) for c in CRATERS), 1, None),
         ("fill", "#fff4cc", " ".join(circle(*c) for c in STARS), 1, None),
         ("fill", GROUND, GROUND_D, 1, None)]
    for c in CATS:
        L += [("stroke", FUR, c["tail"], 1, c["tail_w"])] + [("fill", FUR, d, 1, None) for d in c["fur"]] + [("fill", EYE, c["eyes"], 1, None),
              ("fill", PUPIL, c["pupils"], 1, None), ("fill", "#ffffff", c["shine"], 1, None), ("fill", NOSE, c["nose"], 1, None)]
    return L


def fg_paths_svg():
    out = []
    for kind, col, d, op, w in layers():
        a = ' opacity="%s"' % f(op) if op != 1 else ""
        if kind == "fill":
            out.append('  <path fill="%s"%s d="%s"/>' % (col, a, d))
        else:
            out.append('  <path fill="none" stroke="%s" stroke-width="%s" stroke-linecap="round"%s d="%s"/>' % (col, f(w), a, d))
    return out


def argb(col, op=1.0):
    return "#%02X%s" % (round(op * 255), col.lstrip("#").upper())


def vector(paths, scale):
    o = ['<?xml version="1.0" encoding="utf-8"?>',
         '<vector xmlns:android="http://schemas.android.com/apk/res/android"',
         '    android:width="108dp" android:height="108dp" android:viewportWidth="512" android:viewportHeight="512">',
         '    <group android:scaleX="%s" android:scaleY="%s" android:pivotX="256" android:pivotY="256">' % (scale, scale)]
    o += paths
    o += ["    </group>", "</vector>", ""]
    return "\n".join(o)


def android_fg():
    out = []
    for kind, col, d, op, w in layers():
        if kind == "fill":
            out.append('        <path android:fillColor="%s" android:pathData="%s"/>' % (argb(col, op), d))
        else:
            out.append('        <path android:strokeColor="%s" android:strokeWidth="%s" android:strokeLineCap="round" android:pathData="%s"/>' % (argb(col, op), f(w), d))
    return vector(out, "0.78")


def android_mono():
    # Themen-Icon (Android 13+): nur Umriss von Mond (Sichel) und Kätzchen
    out = ['        <path android:fillColor="#FFFFFFFF" android:fillType="evenOdd" android:pathData="%s %s"/>' % (circle(*MOON_C), circle(MOON_C[0], MOON_C[1], MOON_C[2] - 22))]
    for c in CATS:
        out.append('        <path android:strokeColor="#FFFFFFFF" android:strokeWidth="%s" android:strokeLineCap="round" android:pathData="%s"/>' % (f(c["tail_w"]), c["tail"]))
        out += ['        <path android:fillColor="#FFFFFFFF" android:pathData="%s"/>' % d for d in c["fur"]]
    return vector(out, "0.78")


def android_bg():
    return """<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:pathData="M0,0h108v108h-108z">
        <aapt:attr xmlns:aapt="http://schemas.android.com/aapt" name="android:fillColor">
            <gradient android:type="linear" android:startX="54" android:startY="0" android:endX="54" android:endY="108">
                <item android:offset="0" android:color="#FF%s"/>
                <item android:offset="1" android:color="#FF%s"/>
            </gradient>
        </aapt:attr>
    </path>
</vector>
""" % (SKY_TOP.lstrip("#").upper(), SKY_BOTTOM.lstrip("#").upper())


if __name__ == "__main__":
    (ROOT / "public/icon.svg").write_text(svg())
    (ROOT / "scripts/native/ic_launcher_foreground.xml").write_text(android_fg())
    (ROOT / "scripts/native/ic_launcher_background.xml").write_text(android_bg())
    (ROOT / "scripts/native/ic_launcher_monochrome.xml").write_text(android_mono())
    print("Icon geschrieben")
