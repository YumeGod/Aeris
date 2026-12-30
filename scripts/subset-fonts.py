"""Refresh the checked-in web fonts after a catalog change, outside npm builds.

Run with Python 3, fonttools 4.69.1 and brotli 1.2.1:
    python scripts/subset-fonts.py /path/to/original-fonts

Inputs are Nunito[wght].ttf from https://github.com/google/fonts/tree/main/ofl/nunito
and the CN/TW OpenType variable fonts from
https://github.com/CyanoHao/Resource-Han-Rounded/releases/tag/v1.910.
Keep their OFL notices in public/fonts alongside the distributed application.
"""
import json
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

source = Path(sys.argv[1])
src = Path(__file__).resolve().parents[1] / "src"
out = src / "assets" / "fonts"
out.mkdir(parents=True, exist_ok=True)


def web_font(path, name, characters, rounded=False):
    font = TTFont(source / path, recalcTimestamp=False)
    options = subset.Options()
    options.name_IDs += [13, 14]
    options.layout_features = ["kern", "liga", "calt", "tnum", "ccmp", "locl", "mark", "mkmk"]
    worker = subset.Subsetter(options)
    worker.populate(unicodes=characters)
    worker.subset(font)
    if rounded:
        # Keep continuous weight changes, without shipping a second axis.
        instantiateVariableFont(font, {"ROND": 94}, inplace=True)
    font.flavor = "woff2"
    font.save(out / (name + ".woff2"))


# Include the punctuation used in UI labels and interpolated dates.
catalog = (src / "locales/zh-TW.ts").read_text(encoding="utf-8")
labels = json.loads(catalog[catalog.index("{"):catalog.rindex("}") + 1])
extra = "简体中文繁體中文，。；？：！、（）《》「」【】星期一二三四五六日〇"
for region, entries in [("CN", labels.keys()), ("TW", labels.values())]:
    points = {ord(c) for c in "".join(entries) + extra if ord(c) > 0x2E00}
    web_font(f"ResourceHanRounded{region}-VF.otf", f"ResourceHanRounded{region}", points, True)

latin = [range(0x20, 0x250), range(0x300, 0x370), range(0x1E00, 0x1F00), range(0x2000, 0x2070)]
web_font("Nunito[wght].ttf", "Nunito", {c for group in latin for c in group} | {0x20AC, 0x2212})
