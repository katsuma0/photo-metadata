// Run: python3 tests/make_fixtures.py tests/fixtures && node --test tests/metadata.test.js
// Needs Pillow for the fixture generator. SVG and TIFF/HEIC cleaning need a browser, so they're skipped here.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

globalThis.exifr = require("../vendor/exifr-7.1.3.min.js");
globalThis.fflate = require("../vendor/fflate-0.8.2.min.js");
const PM = require("../metadata.js");

const dir = path.join(__dirname, "fixtures");
const read = (n) => new Uint8Array(fs.readFileSync(path.join(dir, n)));
if (!fs.existsSync(path.join(dir, "photo.jpg"))) {
  throw new Error("Make the fixtures first: python3 tests/make_fixtures.py tests/fixtures");
}

test("reads the important facts from a JPEG", async () => {
  const r = await PM.analyse(read("photo.jpg"), "photo.jpg");
  const s = Object.fromEntries(r.summary);
  assert.equal(s.Camera, "Canon EOS R5");
  assert.equal(s["Camera serial"], "032021001234");
  assert.equal(s.Author, "Sample Photographer");
  assert.match(s.Settings, /1\/250 s, f\/2.8, ISO 400, 50 mm/);
  assert.ok(Math.abs(r.gps.lat - 48.8583) < 1e-3 && Math.abs(r.gps.lon - 2.2946) < 1e-3);
  assert.ok(r.hidden, "trailing data should be found");
  const xmp = r.sections.find((x) => x.title === "XMP");
  assert.ok(xmp.rows.some(([k, v]) => k === "dc:creator" && v === "Sample Photographer"));
  assert.ok(r.flags.some((f) => f.category === "Where it was taken"));
});

test("reads WebP and PNG metadata, including compressed PNG text", async () => {
  const w = await PM.analyse(read("image.webp"), "image.webp");
  assert.ok(w.gps && w.fieldCount > 20);
  const p = await PM.analyse(read("image.png"), "image.png");
  const text = p.sections.find((x) => x.title === "PNG text");
  assert.ok(text.rows.some(([k, v]) => k === "Comment" && v.startsWith("zipped text")));
});

test("warns when the extension doesn't match", async () => {
  const r = await PM.analyse(read("lies.jpg"), "lies.jpg");
  assert.ok(r.warnings.some((w) => /really a PNG/.test(w)));
  const c = await PM.clean(read("lies.jpg"), "lies.jpg");
  assert.equal(c.name, "lies.png");
});

for (const name of ["photo.jpg", "rotated.jpg", "image.png", "image.webp", "anim.gif", "clean.png"]) {
  test(`cleaning ${name} leaves no metadata and keeps the picture data`, async () => {
    const before = read(name);
    const c = await PM.clean(before, name);
    const after = await PM.analyse(c.bytes, c.name);
    assert.equal(after.fieldCount, 0, JSON.stringify(after.sections));
    assert.equal(after.gps, null);
    assert.equal(after.flags.length, 0);
    assert.ok(c.bytes.length <= before.length);
  });
}

test("a sideways photo keeps only its rotation setting", async () => {
  const c = await PM.clean(read("rotated.jpg"), "rotated.jpg");
  assert.equal(await exifr.orientation(c.bytes), 6);
  assert.ok(c.kept);
});

test("opens ZIPs, including nested ones, and skips junk", () => {
  const names = PM.unzipImages(read("holiday.zip")).map((x) => x.name).sort();
  assert.deepEqual(names, ["holiday/anim.gif", "holiday/image.webp", "holiday/logo.svg", "holiday/photo.jpg", "holiday/rotated.jpg", "more/deep.png"]);
});

test("builds ZIPs with unique names and no timestamps", () => {
  const z = PM.zip([{ name: "a.jpg", bytes: new Uint8Array([1]) }, { name: "a.jpg", bytes: new Uint8Array([2]) }, { name: "../x.png", bytes: new Uint8Array([3]) }]);
  assert.deepEqual(Object.keys(fflate.unzipSync(z)), ["a.jpg", "a (2).jpg", "x.png"]);
});

test("reports export as JSON and CSV", async () => {
  const r = await PM.analyse(read("photo.jpg"), "photo.jpg");
  assert.equal(JSON.parse(PM.reportJson([r])).file, "photo.jpg");
  assert.match(PM.reportCsv([r]), /"Canon EOS R5"/);
});

test("refuses RAW and non-images with a plain message", async () => {
  await assert.rejects(PM.clean(new TextEncoder().encode("hello"), "notes.txt"), /doesn't look like a picture/);
});
