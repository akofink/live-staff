import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const budgetBytes = 100 * 1024;
const distDirectory = resolve("dist");
const html = await readFile(resolve(distDirectory, "index.html"), "utf8");
const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) => match[1]);

if (scripts.length === 0) {
  throw new Error("The production entry HTML does not reference a JavaScript module.");
}

function getOutputPath(script) {
  const pathname = new URL(script, "https://live-staff.invalid").pathname;
  const assetsIndex = pathname.indexOf("/assets/");

  if (assetsIndex === -1) {
    throw new Error(`The production entry script is not a Vite asset: ${script}`);
  }

  return resolve(distDirectory, `.${pathname.slice(assetsIndex)}`);
}

const initialBytes = (
  await Promise.all(
    scripts.map(async (script) => gzipSync(await readFile(getOutputPath(script))).byteLength),
  )
).reduce((total, size) => total + size, 0);

console.log(`Initial JavaScript: ${(initialBytes / 1024).toFixed(1)} KB gzip (budget: 100 KB)`);

if (initialBytes > budgetBytes) {
  throw new Error(`Initial JavaScript exceeds the ${budgetBytes / 1024} KB gzip budget.`);
}

const musicFontBudgetBytes = 6 * 1024;
const musicFontDirectory = resolve("src/notation/musicFont");
const readJson = async (name) => JSON.parse(await readFile(resolve(musicFontDirectory, name), "utf8"));
const musicFont = await readFile(resolve(musicFontDirectory, "live-staff-music.woff2"));
const generated = await readJson("font.json");
const listed = Object.keys(await readJson("glyphs.json")).sort();

console.log(`Music font: ${musicFont.byteLength} bytes (budget: ${musicFontBudgetBytes})`);

if (musicFont.byteLength > musicFontBudgetBytes) {
  throw new Error(`The music font exceeds the ${musicFontBudgetBytes} byte budget.`);
}

if (
  JSON.stringify(generated.codepoints) !== JSON.stringify(listed)
  || generated.sha256 !== createHash("sha256").update(musicFont).digest("hex")
) {
  throw new Error("The music font does not match glyphs.json. Run `uv run scripts/subset-music-font.py`.");
}

const assetsDirectory = resolve(distDirectory, "assets");
const builtFonts = (
  await Promise.all(
    (await readdir(assetsDirectory)).map(async (name) =>
      /\.(woff2?|otf|ttf)$/.test(name)
        ? [name]
        : [...(await readFile(resolve(assetsDirectory, name), "utf8")).matchAll(/data:(?:application\/)?(?:x-)?font[^,]*,([A-Za-z0-9+/=]+)/g)]
          .map((match) => match[1]),
    ),
  )
).flat();

if (builtFonts.length !== 1 || builtFonts[0] !== musicFont.toString("base64")) {
  throw new Error("The build must ship exactly one font: the music font subset.");
}
