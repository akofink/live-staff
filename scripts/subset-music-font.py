# /// script
# requires-python = ">=3.10"
# dependencies = ["fonttools[woff]==4.63.0"]
# ///
"""Regenerates the committed music font subset: `npm ci && uv run scripts/subset-music-font.py`.

The source is the Bravura font embedded in the installed VexFlow package (SIL OFL 1.1).
"Bravura" is a Reserved Font Name, so the subset is renamed.
"""

import base64
import hashlib
import io
import json
import re
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

FAMILY = "Live Staff Music"
POSTSCRIPT = "LiveStaffMusic"

root = Path(__file__).resolve().parent.parent
directory = root / "src" / "notation" / "musicFont"
glyphs = json.loads((directory / "glyphs.json").read_text())
codepoints = sorted(int(key.removeprefix("U+"), 16) for key in glyphs)

module = (root / "node_modules/vexflow/build/esm/src/fonts/bravura.js").read_text()
source = base64.b64decode(re.search(r"base64,([A-Za-z0-9+/=]+)", module).group(1))

font = TTFont(io.BytesIO(source), recalcTimestamp=False)
options = subset.Options()
options.flavor = "woff2"
options.layout_features = []
options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
options.drop_tables += ["FFTM"]
subsetter = subset.Subsetter(options)
subsetter.populate(unicodes=codepoints)
subsetter.subset(font)

missing = [f"U+{code:04X}" for code in codepoints if code not in font.getBestCmap()]
if missing:
    raise SystemExit(f"The source font has no glyph for: {', '.join(missing)}")

names = {1: FAMILY, 3: POSTSCRIPT, 4: FAMILY, 6: POSTSCRIPT}
for record in font["name"].names:
    if record.nameID in names:
        record.string = names[record.nameID]
if "CFF " in font:
    cff = font["CFF "].cff
    cff.fontNames = [POSTSCRIPT]
    cff.topDictIndex[0].FullName = FAMILY
    cff.topDictIndex[0].FamilyName = FAMILY

font.flavor = "woff2"
output = io.BytesIO()
font.save(output)
data = output.getvalue()
(directory / "live-staff-music.woff2").write_bytes(data)
(directory / "font.json").write_text(json.dumps({
    "codepoints": [f"U+{code:04X}" for code in codepoints],
    "sha256": hashlib.sha256(data).hexdigest(),
}, indent=2) + "\n")
print(f"Wrote {len(data)} bytes with {len(codepoints)} glyphs.")
