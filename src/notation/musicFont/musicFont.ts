/// <reference types="vite/client" />
import { Font, VexFlow } from "vexflow/core";
import fontUrl from "./live-staff-music.woff2?inline";

// A subset holding only the glyphs in glyphs.json. See scripts/subset-music-font.py.
const family = "Live Staff Music";

VexFlow.setFonts(family);

export const musicFontReady: Promise<unknown> = typeof FontFace === "undefined"
  ? Promise.resolve()
  : Font.load(family, fontUrl, { display: "block" });
