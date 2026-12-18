/*
 * Photo metadata core: reads every piece of metadata it can find in an image
 * and builds a clean copy without it. No DOM needed for reading or for the
 * lossless cleaners, so this file also runs under Node for tests.
 * Needs exifr (window.exifr or require('exifr')) and fflate for zTXt chunks.
 */
(function (root) {
  "use strict";

  const exifr = root.exifr || (typeof require === "function" ? require("exifr") : null);
  const fflate = root.fflate || (typeof require === "function" ? require("fflate") : null);

  /* ------------------------------------------------------------------ formats */

  const FORMATS = {
    jpeg: ["JPEG", "image/jpeg", "jpg"], png: ["PNG", "image/png", "png"], gif: ["GIF", "image/gif", "gif"],
    webp: ["WebP", "image/webp", "webp"], tiff: ["TIFF", "image/tiff", "tif"], heic: ["HEIC", "image/heic", "heic"],
    avif: ["AVIF", "image/avif", "avif"], bmp: ["BMP", "image/bmp", "bmp"], ico: ["Icon", "image/x-icon", "ico"],
    svg: ["SVG", "image/svg+xml", "svg"], psd: ["Photoshop", "image/vnd.adobe.photoshop", "psd"],
    jxl: ["JPEG XL", "image/jxl", "jxl"], jp2: ["JPEG 2000", "image/jp2", "jp2"],
    cr2: ["Canon RAW (CR2)", "image/x-canon-cr2", "cr2"], cr3: ["Canon RAW (CR3)", "image/x-canon-cr3", "cr3"],
    nef: ["Nikon RAW (NEF)", "image/x-nikon-nef", "nef"], arw: ["Sony RAW (ARW)", "image/x-sony-arw", "arw"],
    dng: ["Adobe DNG", "image/x-adobe-dng", "dng"], orf: ["Olympus RAW (ORF)", "image/x-olympus-orf", "orf"],
    rw2: ["Panasonic RAW (RW2)", "image/x-panasonic-rw2", "rw2"], raf: ["Fujifilm RAW (RAF)", "image/x-fuji-raf", "raf"],
    zip: ["ZIP archive", "application/zip", "zip"], unknown: ["Unknown", "application/octet-stream", ""],
  };
  const RAW_EXT = { cr2: "cr2", nef: "nef", nrw: "nef", arw: "arw", srf: "arw", sr2: "arw", dng: "dng", orf: "orf", rw2: "rw2", raf: "raf", pef: "dng", srw: "dng" };
  const EXT_OK = {
    jpeg: ["jpg", "jpeg", "jpe", "jfif"], png: ["png", "apng"], gif: ["gif"], webp: ["webp"], tiff: ["tif", "tiff"],
    heic: ["heic", "heif", "hif"], avif: ["avif"], bmp: ["bmp", "dib"], svg: ["svg", "svgz"],
  };
  const RAW_KEYS = new Set(["cr2", "cr3", "nef", "arw", "dng", "orf", "rw2", "raf"]);

  const ascii = (b, s, e) => { let o = ""; for (let i = s; i < e && i < b.length; i++) o += String.fromCharCode(b[i]); return o; };
  const ext = (name) => { const m = /\.([^./]+)$/.exec(name || ""); return m ? m[1].toLowerCase() : ""; };
  const u16be = (b, i) => (b[i] << 8) | b[i + 1];
  const u32be = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + ((b[i + 3] << 24) >>> 0);

  function detect(b, name) {
    const e = ext(name), h4 = ascii(b, 0, 4);
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
    if (b[0] === 0x89 && h4.slice(1) === "PNG") return "png";
    if (h4 === "GIF8") return "gif";
    if (h4 === "RIFF" && ascii(b, 8, 12) === "WEBP") return "webp";
    if (h4 === "PK\x03\x04" || h4 === "PK\x05\x06") return "zip";
    if (h4 === "FUJI") return "raf";
    if (h4 === "IIRO") return "orf";
    if (h4 === "IIU\x00") return "rw2";
    if (h4 === "II*\x00" || h4 === "MM\x00*") {
      if (ascii(b, 8, 10) === "CR") return "cr2";
      return RAW_EXT[e] || "tiff";
    }
    if (ascii(b, 4, 8) === "ftyp") {
      const brand = ascii(b, 8, 12), head = ascii(b, 8, 40);
      if (brand === "crx ") return "cr3";
      if (brand === "avif" || brand === "avis" || head.includes("avif")) return "avif";
      if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|heif)$/.test(brand)) return "heic";
    }
    if ((b[0] === 0xff && b[1] === 0x0a) || ascii(b, 4, 8) === "JXL ") return "jxl";
    if (ascii(b, 4, 8) === "jP  " || (b[0] === 0xff && b[1] === 0x4f && b[2] === 0xff && b[3] === 0x51)) return "jp2";
    if (h4 === "8BPS") return "psd";
    if (b[0] === 0x42 && b[1] === 0x4d) return "bmp";
    if (b[0] === 0 && b[1] === 0 && (b[2] === 1 || b[2] === 2) && b[3] === 0 && (e === "ico" || e === "cur")) return "ico";
    const start = ascii(b, 0, Math.min(b.length, 4096)).replace(/^\uFEFF|^\xEF\xBB\xBF/, "").trimStart();
    if (start.startsWith("<") && /<svg[\s>]/i.test(start)) return "svg";
    return "unknown";
  }

  /* ------------------------------------------------------------------ container parsers */

  const JPEG_NAMES = { 0xc0: "SOF0 baseline", 0xc1: "SOF1 extended", 0xc2: "SOF2 progressive", 0xc3: "SOF3 lossless",
    0xc4: "DHT Huffman table", 0xdb: "DQT quantisation table", 0xdd: "DRI restart interval", 0xda: "SOS start of scan",
    0xfe: "COM comment", 0xcc: "DAC" };
  const jpegName = (m) => JPEG_NAMES[m] || (m >= 0xe0 && m <= 0xef ? "APP" + (m - 0xe0) : m >= 0xc0 && m <= 0xcf ? "SOF" + (m - 0xc0) : "0xFF" + m.toString(16).toUpperCase());
  const isSOF = (m) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

  // Returns { segments: [{marker, start, end, dataStart, id}], scans: [[start,end]], eoi, trailerStart }
  function parseJpeg(b) {
    const segs = [];
    let p = 2, n = b.length;
    while (p < n) {
      if (b[p] !== 0xff) throw new Error("broken JPEG structure at byte " + p);
      while (p < n && b[p] === 0xff) p++;
      const m = b[p++];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
      if (m === 0xd9) return { segments: segs, end: p, trailerStart: p };
      const len = u16be(b, p);
      const seg = { marker: m, start: p - 2, dataStart: p + 2, end: p + len };
      if (m >= 0xe0 && m <= 0xef) {
        let z = seg.dataStart; while (z < seg.end && z < seg.dataStart + 80 && b[z] !== 0) z++;
        seg.id = ascii(b, seg.dataStart, z);
      }
      segs.push(seg);
      p = seg.end;
      if (m === 0xda) {
        // Entropy-coded data runs until a marker that is not a stuffed 0x00, RSTn or fill byte.
        let i = p;
        for (;;) {
          i = b.indexOf(0xff, i);
          if (i < 0 || i + 1 >= n) { seg.scanEnd = n; return { segments: segs, end: n, trailerStart: n, truncated: true }; }
          const nx = b[i + 1];
          if (nx === 0 || (nx >= 0xd0 && nx <= 0xd7) || nx === 0xff) { i++; continue; }
          break;
        }
        seg.scanEnd = i;
        p = i;
      }
    }
    return { segments: segs, end: n, trailerStart: n, truncated: true };
  }

  function parsePng(b) {
    const chunks = [];
    let p = 8;
    while (p + 8 <= b.length) {
      const len = u32be(b, p), type = ascii(b, p + 4, p + 8);
      if (p + 12 + len > b.length) throw new Error("PNG chunk " + type + " is cut short");
      chunks.push({ type, start: p, dataStart: p + 8, end: p + 12 + len, len });
      p += 12 + len;
      if (type === "IEND") break;
    }
    return { chunks, trailerStart: p };
  }

  function parseWebp(b) {
    const chunks = [], end = Math.min(b.length, 8 + u32le(b, 4));
    let p = 12;
    while (p + 8 <= end) {
      const len = u32le(b, p + 4);
      chunks.push({ type: ascii(b, p, p + 4), start: p, dataStart: p + 8, len, end: p + 8 + len + (len & 1) });
      p += 8 + len + (len & 1);
    }
    return { chunks, trailerStart: end };
  }

  function parseGif(b) {
    const blocks = [];
    let p = 13;
    if (b[10] & 0x80) p += 3 * (1 << ((b[10] & 7) + 1));
    blocks.push({ kind: "header", start: 0, end: p });
    const sub = (q) => { while (q < b.length) { const s = b[q++]; if (!s) return q; q += s; } throw new Error("GIF is cut short"); };
    while (p < b.length) {
      const c = b[p];
      if (c === 0x3b) { blocks.push({ kind: "trailer", start: p, end: p + 1 }); p++; break; }
      if (c === 0x21) {
        const label = b[p + 1], start = p;
        const appId = label === 0xff ? ascii(b, p + 3, p + 14) : "";
        p = sub(p + 2);
        const blk = { kind: "ext", label, appId, start, end: p };
        if (label === 0xfe) blk.text = subText(b, start + 2);
        blocks.push(blk);
      } else if (c === 0x2c) {
        const start = p, f = b[p + 9];
        p += 10;
        if (f & 0x80) p += 3 * (1 << ((f & 7) + 1));
        p = sub(p + 1);
        blocks.push({ kind: "image", start, end: p });
      } else throw new Error("unexpected GIF byte at " + p);
    }
    return { blocks, trailerStart: p };
  }
  function subText(b, q) {
    let out = "";
    while (q < b.length) { const s = b[q++]; if (!s) break; out += ascii(b, q, q + s); q += s; }
    return decodeUtf8(out);
  }
  function decodeUtf8(latin1) {
    try { return decodeURIComponent(escape(latin1)); } catch (_) { return latin1; }
  }
  const utf8 = (bytes) => new TextDecoder("utf-8").decode(bytes);
  const latin1 = (bytes) => new TextDecoder("latin1").decode(bytes);

  /* ------------------------------------------------------------------ formatting */

  function fmtBytes(n) {
    if (n < 1024) return n.toLocaleString("en") + " bytes";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    if (n < 1073741824) return (n / 1048576).toFixed(2) + " MB";
    return (n / 1073741824).toFixed(2) + " GB";
  }

  function fmtDate(d) {
    if (!(d instanceof Date) || isNaN(d)) return String(d);
    return d.toLocaleString("en-CA", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
  }

  function fmtValue(v) {
    if (v === null || v === undefined) return "";
    if (v instanceof Date) return fmtDate(v);
    if (v instanceof Uint8Array || v instanceof ArrayBuffer) {
      const a = v instanceof ArrayBuffer ? new Uint8Array(v) : v;
      if (a.length > 48) return "binary data, " + fmtBytes(a.length);
      let printable = true; for (const x of a) if ((x < 32 || x > 126) && x !== 0) printable = false;
      return printable ? ascii(a, 0, a.length).replace(/\0+$/, "") : Array.from(a, (x) => x.toString(16).padStart(2, "0")).join(" ");
    }
    if (Array.isArray(v)) {
      if (v.length > 40 && v.every((x) => typeof x === "number")) return v.length + " numbers";
      return v.map(fmtValue).join(", ");
    }
    if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(+v.toFixed(6));
    if (typeof v === "object") return Object.entries(v).map(([k, x]) => k + ": " + fmtValue(x)).join("; ");
    const s = String(v).replace(/\0/g, "").trim();
    return s.length > 3000 ? s.slice(0, 3000) + "… (" + (s.length - 3000).toLocaleString("en") + " more characters)" : s;
  }

  // Turn "DateTimeOriginal" / "dc:creator" into "Date time original" style labels.
  function label(key) {
    if (/[ :/[]/.test(key) && !/^[A-Za-z]+$/.test(key)) return key;
    const s = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/_/g, " ");
    return s.charAt(0).toUpperCase() + s.slice(1).replace(/\b([A-Z])([a-z]+)\b/g, (m, a, b) => a.toLowerCase() + b);
  }

  /* ------------------------------------------------------------------ the report */

  // Sections that describe how the file is built rather than anything about the picture.
  const STRUCTURAL = new Set(["File", "Picture", "File structure", "PNG header", "JFIF"]);
  const NOT_PERSONAL = new Set(["Colour profile (ICC)"]);

  const EXIFR_GROUPS = {
    ifd0: "Camera and file (EXIF)", exif: "Photo settings (EXIF)", gps: "Location (GPS)", interop: "EXIF interoperability",
    ifd1: "Embedded thumbnail (EXIF)", iptc: "Captions and credits (IPTC)", icc: "Colour profile (ICC)", jfif: "JFIF", ihdr: "PNG header",
    makerNote: "Manufacturer data", userComment: "User comment",
  };

  // Fields exifr reports that only describe the file layout.
  const LAYOUT_TAGS = new Set(["ImageWidth", "ImageHeight", "BitsPerSample", "Compression", "PhotometricInterpretation",
    "StripOffsets", "SamplesPerPixel", "RowsPerStrip", "StripByteCounts", "PlanarConfiguration", "ThumbnailOffset",
    "ThumbnailLength", "ExifIFDPointer", "GPSIFDPointer", "InteropIFDPointer", "TileWidth", "TileLength", "TileOffsets",
    "TileByteCounts", "SubIFDs", "ExtraSamples", "SampleFormat", "Predictor", "NewSubfileType", "JPEGTables"]);

  const PRIVACY = [
    ["Where it was taken", /gps|latitude|longitude|location|city|country|province|state\b|sub-?location|address/i],
    ["Serial numbers", /serial/i],
    ["Who took or owns it", /artist|author|creator(?!tool)|by-?line|owner|copyright|rights|credit|contact|writer|photographer/i],
    ["When it was taken", /date|^time$|time ?(created|original|digitized|stamp)|gps ?time|offset ?time|createdate|modif/i],
    ["Camera, phone and lens", /^(make|model)$|\bmake\b|\bmodel\b|lens|camera|body|device|hostcomputer/i],
    ["Software and edit history", /software|creatortool|history|processing|originating program|program version|firmware|derived|ingredients|photoshop/i],
    ["Unique IDs that can link files together", /uniqueid|documentid|instanceid|image ?unique|preservedfilename|originaldocument/i],
    ["Faces and people", /region|personinimage|face|people/i],
    ["Captions, titles and keywords", /comment|description|caption|title|headline|keywords|^dc:subject|label|instructions/i],
    ["File paths and document names", /docname|absref|filename|filepath|path/i],
  ];

  function newReport(name, bytes, kind) {
    const [fmt, mime] = FORMATS[kind] || FORMATS.unknown;
    return { name, size: bytes.length, kind, format: fmt, mime, sections: [], warnings: [], gps: null, thumbnail: null,
      orientation: 1, facts: {}, flags: [], summary: [], fieldCount: 0, hidden: null };
  }

  function addRow(r, section, key, value) {
    const v = fmtValue(value);
    if (v === "") return;
    let sec = r.sections.find((s) => s.title === section);
    if (!sec) { sec = { title: section, rows: [] }; r.sections.push(sec); }
    sec.rows.push([key, v]);
  }

  async function analyse(input, name) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const kind = detect(bytes, name);
    const r = newReport(name, bytes, kind);

    addRow(r, "File", "Name", name);
    addRow(r, "File", "Size", fmtBytes(bytes.length) + (bytes.length >= 1024 ? " (" + bytes.length.toLocaleString("en") + " bytes)" : ""));
    addRow(r, "File", "Real format", r.format + (kind === "unknown" ? "" : " (" + r.mime + ")"));
    const e = ext(name);
    if (EXT_OK[kind] && e && !EXT_OK[kind].includes(e)) {
      r.warnings.push(`The file is named .${e} but it is really a ${r.format} file.`);
    }
    await addHashes(r, bytes);

    let parsed = null;
    if (exifr && kind !== "svg" && kind !== "unknown") {
      // exifr does not read WebP, so its EXIF, XMP and ICC chunks are wrapped in a stand-in JPEG header.
      const source = kind === "webp" ? webpAsJpeg(bytes) : bytes;
      try {
        parsed = await exifr.parse(source, {
          tiff: true, ifd0: true, exif: true, gps: true, interop: true, ifd1: true, xmp: true, iptc: true, icc: true,
          jfif: true, ihdr: true, makerNote: true, userComment: true, multiSegment: true,
          mergeOutput: false, translateKeys: true, translateValues: true, reviveValues: true, sanitize: true,
        });
      } catch (err) { /* exifr throws on formats it does not know; the structure readers below still run */ }
      // In browsers exifr can't inflate a PNG's compressed colour profile, so do it here.
      if (kind === "png" && fflate && !(parsed && parsed.icc)) {
        const icc = pngIcc(bytes);
        if (icc) {
          try {
            const extra = await exifr.parse(wrapJpeg([[0xe2, "ICC_PROFILE\0", [1, 1], icc]]), { icc: true, tiff: false, mergeOutput: false, translateValues: true, reviveValues: true });
            if (extra && extra.icc) parsed = Object.assign(parsed || {}, { icc: extra.icc });
          } catch (_) {}
        }
      }
      try {
        const t = await exifr.thumbnail(source);
        if (t && t.length) r.thumbnail = t instanceof Uint8Array ? t : new Uint8Array(t);
      } catch (_) {}
    }
    if (parsed) addExifr(r, parsed);

    try {
      if (kind === "jpeg") jpegStructure(r, bytes);
      else if (kind === "png") pngStructure(r, bytes);
      else if (kind === "webp") webpStructure(r, bytes);
      else if (kind === "gif") gifStructure(r, bytes);
      else if (kind === "svg") svgInfo(r, bytes);
    } catch (err) {
      r.warnings.push("Part of the file's structure could not be read: " + err.message + ".");
    }
    if (r.thumbnail) {
      addRow(r, "Embedded thumbnail (EXIF)", "Preview image", "JPEG, " + fmtBytes(r.thumbnail.length));
    }

    finish(r);
    return r;
  }

  async function addHashes(r, bytes) {
    const subtle = root.crypto && root.crypto.subtle;
    if (!subtle) return;
    for (const alg of ["SHA-256", "SHA-1"]) {
      try {
        const h = new Uint8Array(await subtle.digest(alg, bytes));
        addRow(r, "File", alg, Array.from(h, (x) => x.toString(16).padStart(2, "0")).join(""));
      } catch (_) {}
    }
  }

  function addExifr(r, out) {
    const xmpParts = {};
    for (const [group, block] of Object.entries(out)) {
      if (!block || typeof block !== "object" || block instanceof Uint8Array) continue;
      const title = EXIFR_GROUPS[group];
      if (!title) { xmpParts[group] = block; continue; } // anything else is an XMP namespace
      for (const [k, v] of Object.entries(block)) {
        if (LAYOUT_TAGS.has(k)) continue;
        if (group === "gps" && (k === "latitude" || k === "longitude")) continue;
        if (k === "MakerNote" && (v instanceof Uint8Array || Array.isArray(v))) {
          addRow(r, title, "Maker note", "manufacturer-specific data, " + fmtBytes(v.length || v.byteLength || 0));
          continue;
        }
        if (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v) && !(v instanceof Uint8Array)) {
          flatten(r, title, label(k), v);
        } else addRow(r, title, label(k), v);
        r.facts[k] = v;
      }
    }
    if (out.xmp && typeof out.xmp === "string") addRow(r, "XMP", "Raw XMP", out.xmp);
    for (const [ns, block] of Object.entries(xmpParts)) {
      if (ns === "xmp" && typeof block === "string") continue;
      for (const [k, v] of Object.entries(block)) {
        const key = ns + ":" + k;
        if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) flatten(r, "XMP", key, v);
        else addRow(r, "XMP", key, v);
        if (!(k in r.facts)) r.facts[k] = v;
      }
    }
    const o = out.ifd0 && out.ifd0.Orientation;
    const raw = out.ifd0 && (typeof o === "number" ? o : ORIENT_NAMES.indexOf(o));
    if (raw > 1) r.orientation = raw;
    const g = out.gps;
    if (g && typeof g.latitude === "number" && typeof g.longitude === "number" && !(g.latitude === 0 && g.longitude === 0)) {
      r.gps = { lat: +g.latitude.toFixed(7), lon: +g.longitude.toFixed(7) };
      if (typeof g.GPSAltitude === "number") r.gps.alt = +(g.GPSAltitudeRef === 1 || /below/i.test(g.GPSAltitudeRef) ? -g.GPSAltitude : g.GPSAltitude).toFixed(1);
    }
  }

  const ORIENT_NAMES = ["", "Horizontal (normal)", "Mirror horizontal", "Rotate 180", "Mirror vertical",
    "Mirror horizontal and rotate 270 CW", "Rotate 90 CW", "Mirror horizontal and rotate 90 CW", "Rotate 270 CW"];

  function flatten(r, section, prefix, obj, depth = 0) {
    for (const [k, v] of Object.entries(obj)) {
      const key = prefix + " / " + k;
      if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Uint8Array) && depth < 4) flatten(r, section, key, v, depth + 1);
      else if (Array.isArray(v) && v.some((x) => x && typeof x === "object" && !(x instanceof Date))) {
        v.forEach((x, i) => (x && typeof x === "object" ? flatten(r, section, key + " " + (i + 1), x, depth + 1) : addRow(r, section, key + " " + (i + 1), x)));
      } else addRow(r, section, key, v);
    }
  }

  function jpegStructure(r, b) {
    const j = parseJpeg(b);
    const counts = new Map();
    let qTable = null;
    for (const s of j.segments) {
      const id = s.id ? `${jpegName(s.marker)} “${s.id.slice(0, 40)}”` : jpegName(s.marker);
      const c = counts.get(id) || [0, 0];
      counts.set(id, [c[0] + 1, c[1] + (s.end - s.dataStart)]);
      if (s.marker === 0xfe) {
        const text = utf8(b.subarray(s.dataStart, s.end)).replace(/\0+$/, "");
        addRow(r, "Comments", "JPEG comment", text);
      }
      if (isSOF(s.marker)) {
        r.picture = { w: u16be(b, s.dataStart + 3), h: u16be(b, s.dataStart + 1) };
        addRow(r, "Picture", "Size", `${r.picture.w} × ${r.picture.h} pixels (${(r.picture.w * r.picture.h / 1e6).toFixed(1)} megapixels)`);
        addRow(r, "Picture", "Encoding", (s.marker === 0xc2 ? "progressive" : s.marker === 0xc0 ? "baseline" : jpegName(s.marker)) + `, ${b[s.dataStart]}-bit, ${b[s.dataStart + 5]} colour channel${b[s.dataStart + 5] === 1 ? "" : "s"}`);
        const nc = b[s.dataStart + 5];
        if (nc === 3) {
          const y = b[s.dataStart + 7], h = y >> 4, v = y & 15;
          addRow(r, "Picture", "Colour subsampling", h === 1 && v === 1 ? "4:4:4 (full colour detail)" : h === 2 && v === 1 ? "4:2:2" : h === 2 && v === 2 ? "4:2:0 (usual for photos)" : `${h}×${v}`);
        }
      }
      if (s.marker === 0xdb && !qTable) {
        let p = s.dataStart;
        while (p < s.end) {
          const pq = b[p] >> 4, tq = b[p] & 15, size = pq ? 128 : 64;
          if (tq === 0) { qTable = []; for (let i = 0; i < 64; i++) qTable.push(pq ? u16be(b, p + 1 + i * 2) : b[p + 1 + i]); break; }
          p += 1 + size;
        }
      }
      if (s.marker === 0xeb) r.c2pa = true;
      if (s.marker === 0xe2 && s.id === "MPF") r.mpf = true;
      if (s.marker === 0xed) r.photoshopIrb = true;
    }
    if (qTable) {
      const q = jpegQuality(qTable);
      addRow(r, "Picture", "Estimated JPEG quality", "about " + q + " out of 100");
    }
    for (const [id, [n, size]] of counts) addRow(r, "File structure", id, (n > 1 ? n + " segments, " : "") + fmtBytes(size));
    if (r.mpf) addRow(r, "File structure", "Extra images", "This file holds more than one picture (for example a depth map or a large preview).");
    if (r.c2pa) addRow(r, "Content credentials", "C2PA manifest", "Present. It records how the image was made and edited, and may name the tool or person.");
    hiddenTail(r, b, j.trailerStart);
  }

  function jpegQuality(t) {
    const std = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
      18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
    const scale = t.reduce((a, x) => a + x, 0) / std.reduce((a, x) => a + x, 0) * 100;
    return Math.max(1, Math.min(100, Math.round(scale <= 100 ? (200 - scale) / 2 : 5000 / scale)));
  }

  function hiddenTail(r, b, start) {
    if (start >= b.length) return;
    const tail = b.subarray(start);
    if (tail.every((x) => x === 0)) return;
    let what = "unknown data";
    const head = ascii(tail, 0, 64);
    if (tail[0] === 0xff && tail[1] === 0xd8) what = "another JPEG picture";
    else if (head.includes("ftyp")) what = "a video (this is probably a Motion Photo or Live Photo)";
    else if (head.startsWith("PK")) what = "a ZIP archive";
    r.hidden = { size: tail.length, what };
    addRow(r, "Hidden data", "After the end of the picture", fmtBytes(tail.length) + " of " + what);
    r.warnings.push(`There are ${fmtBytes(tail.length)} hidden after the end of the picture: ${what}.`);
  }

  function pngStructure(r, b) {
    const { chunks, trailerStart } = parsePng(b);
    const counts = new Map();
    for (const c of chunks) {
      const cnt = counts.get(c.type) || [0, 0];
      counts.set(c.type, [cnt[0] + 1, cnt[1] + c.len]);
      const d = b.subarray(c.dataStart, c.dataStart + c.len);
      if (c.type === "IHDR") {
        r.picture = { w: u32be(d, 0), h: u32be(d, 4) };
        addRow(r, "Picture", "Size", `${r.picture.w} × ${r.picture.h} pixels`);
        const ct = { 0: "greyscale", 2: "colour", 3: "palette colour", 4: "greyscale with transparency", 6: "colour with transparency" }[d[9]];
        addRow(r, "Picture", "Encoding", `${ct}, ${d[8]}-bit${d[12] ? ", interlaced" : ""}`);
      } else if (c.type === "tEXt") {
        const z = d.indexOf(0);
        addRow(r, "PNG text", latin1(d.subarray(0, z)), latin1(d.subarray(z + 1)));
      } else if (c.type === "zTXt" && fflate) {
        const z = d.indexOf(0);
        try { addRow(r, "PNG text", latin1(d.subarray(0, z)), latin1(fflate.unzlibSync(d.subarray(z + 2)))); } catch (_) {}
      } else if (c.type === "iTXt") {
        const z = d.indexOf(0), key = latin1(d.subarray(0, z)), comp = d[z + 1];
        let p = z + 3; const l = d.indexOf(0, p); p = d.indexOf(0, l + 1) + 1;
        let text = d.subarray(p);
        if (comp && fflate) { try { text = fflate.unzlibSync(text); } catch (_) {} }
        if (key === "XML:com.adobe.xmp") continue; // shown in the XMP section
        addRow(r, "PNG text", key, utf8(text));
      } else if (c.type === "tIME") {
        addRow(r, "PNG text", "Last changed (tIME)", `${u16be(d, 0)}-${String(d[2]).padStart(2, "0")}-${String(d[3]).padStart(2, "0")} ${String(d[4]).padStart(2, "0")}:${String(d[5]).padStart(2, "0")} UTC`);
      } else if (c.type === "pHYs" && d[8] === 1) {
        addRow(r, "Picture", "Resolution", Math.round(u32be(d, 0) * 0.0254) + " dpi");
      } else if (c.type === "acTL") {
        addRow(r, "Picture", "Animated", `yes, ${u32be(d, 0)} frames`);
      } else if (c.type === "caBX") r.c2pa = true;
    }
    for (const [t, [n, size]] of counts) addRow(r, "File structure", t + " chunk", (n > 1 ? n + " chunks, " : "") + fmtBytes(size));
    if (r.c2pa) addRow(r, "Content credentials", "C2PA manifest", "Present. It records how the image was made and edited.");
    hiddenTail(r, b, trailerStart);
  }

  // Build a stand-in JPEG from [marker, identifier, extraBytes, body] segments so exifr can read them.
  function wrapJpeg(segs) {
    const parts = [new Uint8Array([0xff, 0xd8])], enc = new TextEncoder();
    for (const [marker, id, extra, body] of segs) {
      const head = new Uint8Array([...enc.encode(id), ...extra]), len = head.length + body.length + 2;
      if (len > 0xffff) continue;
      parts.push(new Uint8Array([0xff, marker, len >> 8, len & 255]), head, body);
    }
    parts.push(new Uint8Array([0xff, 0xd9]));
    return concat(parts);
  }

  function webpAsJpeg(b) {
    const segs = [];
    try {
      for (const c of parseWebp(b).chunks) {
        const d = b.subarray(c.dataStart, c.dataStart + c.len);
        if (c.type === "EXIF") segs.push([0xe1, ascii(d, 0, 4) === "Exif" ? "" : "Exif\0\0", [], d]);
        else if (c.type === "XMP ") segs.push([0xe1, "http://ns.adobe.com/xap/1.0/\0", [], d]);
        else if (c.type === "ICCP") segs.push([0xe2, "ICC_PROFILE\0", [1, 1], d]);
      }
    } catch (_) {}
    return wrapJpeg(segs);
  }

  function pngIcc(b) {
    try {
      const c = parsePng(b).chunks.find((x) => x.type === "iCCP");
      if (!c) return null;
      const d = b.subarray(c.dataStart, c.dataStart + c.len), z = d.indexOf(0);
      return fflate.unzlibSync(d.subarray(z + 2));
    } catch (_) { return null; }
  }

  function webpStructure(r, b) {
    const { chunks, trailerStart } = parseWebp(b);
    for (const c of chunks) {
      const d = b.subarray(c.dataStart, c.dataStart + c.len);
      if (c.type === "VP8X") {
        r.picture = { w: 1 + (d[4] | (d[5] << 8) | (d[6] << 16)), h: 1 + (d[7] | (d[8] << 8) | (d[9] << 16)) };
      } else if (c.type === "VP8 " && !r.picture) {
        r.picture = { w: (d[6] | (d[7] << 8)) & 0x3fff, h: (d[8] | (d[9] << 8)) & 0x3fff };
      } else if (c.type === "VP8L" && !r.picture) {
        const bits = d[1] | (d[2] << 8) | (d[3] << 16) | (d[4] << 24);
        r.picture = { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
      }
      addRow(r, "File structure", c.type.trim() + " chunk", fmtBytes(c.len));
    }
    if (r.picture) addRow(r, "Picture", "Size", `${r.picture.w} × ${r.picture.h} pixels`);
    const types = chunks.map((c) => c.type);
    addRow(r, "Picture", "Encoding", (types.includes("VP8L") ? "lossless" : "lossy") + (types.includes("ANIM") ? ", animated" : "") + (types.includes("ALPH") ? ", with transparency" : ""));
    hiddenTail(r, b, trailerStart);
  }

  function gifStructure(r, b) {
    const { blocks, trailerStart } = parseGif(b);
    r.picture = { w: b[6] | (b[7] << 8), h: b[8] | (b[9] << 8) };
    const frames = blocks.filter((x) => x.kind === "image").length;
    addRow(r, "Picture", "Size", `${r.picture.w} × ${r.picture.h} pixels`);
    addRow(r, "Picture", "Frames", frames);
    addRow(r, "File structure", "Version", ascii(b, 0, 6));
    for (const x of blocks) {
      if (x.kind !== "ext") continue;
      if (x.label === 0xfe) addRow(r, "Comments", "GIF comment", x.text);
      else if (x.label === 0xff) addRow(r, "File structure", "Application block", x.appId.trim());
    }
    hiddenTail(r, b, trailerStart);
  }

  const EDITOR_NS = /inkscape|sodipodi|ns\.adobe\.com|bohemiancoding|sketch|figma|purl\.org\/dc|creativecommons|22-rdf-syntax-ns|xmpmeta/;

  function svgInfo(r, b) {
    const text = utf8(b);
    for (const m of text.matchAll(/<!--([\s\S]*?)-->/g)) addRow(r, "Comments", "SVG comment", m[1].trim());
    const DP = root.DOMParser;
    if (!DP) return;
    const doc = new DP().parseFromString(text, "image/svg+xml");
    const svg = doc.documentElement;
    if (!svg || svg.nodeName.toLowerCase() !== "svg") { r.warnings.push("The SVG could not be read."); return; }
    for (const a of ["width", "height", "viewBox"]) if (svg.getAttribute(a)) addRow(r, "Picture", a === "viewBox" ? "View box" : label(a), svg.getAttribute(a));
    for (const el of svg.querySelectorAll("*")) {
      const local = el.localName;
      if ((local === "title" || local === "desc") && el.textContent.trim()) addRow(r, "SVG text", local === "title" ? "Title" : "Description", el.textContent.trim());
      if (local === "metadata" || (el.namespaceURI && EDITOR_NS.test(el.namespaceURI) && el.children.length === 0 && el.textContent.trim())) {
        if (local !== "metadata") addRow(r, "SVG metadata", (el.prefix ? el.prefix + ":" : "") + local, el.textContent.trim());
      }
      for (const at of el.attributes) {
        if (at.namespaceURI && EDITOR_NS.test(at.namespaceURI)) addRow(r, "Editor data", at.name, at.value);
      }
    }
    for (const at of svg.attributes) if (at.name.startsWith("xmlns:") && EDITOR_NS.test(at.value)) addRow(r, "Editor data", "Made with", at.value);
  }

  /* ------------------------------------------------------------------ summary and privacy */

  function finish(r) {
    const metaSections = r.sections.filter((s) => !STRUCTURAL.has(s.title));
    r.fieldCount = metaSections.reduce((a, s) => a + s.rows.filter(([k]) => k !== "Orientation").length, 0);

    // What it gives away
    const found = new Map();
    for (const s of metaSections) {
      if (NOT_PERSONAL.has(s.title)) continue;
      for (const [k, v] of s.rows) {
        if (/^subject (distance|area|location)/i.test(k)) continue;
        if (/^(GPS version ID|GPS map datum|GPS altitude ref|Orientation|Exif version|Flashpix version|Resolution unit|Y cb cr positioning|Color space|Components configuration)$/i.test(k)) continue;
        const hay = s.title === "Location (GPS)" ? "gps " + k : k;
        for (const [cat, re] of PRIVACY) {
          if (re.test(hay)) {
            if (!found.has(cat)) found.set(cat, []);
            found.get(cat).push([k, v]);
            break;
          }
        }
      }
    }
    if (r.thumbnail) found.set("A hidden preview image", [["Embedded thumbnail", "A small copy of the picture. Editing apps sometimes leave it uncropped."]]);
    if (r.hidden) found.set("Data hidden after the picture", [["Hidden data", fmtBytes(r.hidden.size) + " of " + r.hidden.what]]);
    if (r.c2pa) found.set("Content credentials", [["C2PA", "A signed record of how the image was made"]]);
    const order = [...PRIVACY.map((p) => p[0]), "A hidden preview image", "Data hidden after the picture", "Content credentials"];
    r.flags = order.filter((c) => found.has(c)).map((c) => ({ category: c, items: found.get(c) }));

    r.summary = summarise(r);
  }

  const f = (r, ...keys) => { for (const k of keys) if (r.facts[k] !== undefined && r.facts[k] !== null && r.facts[k] !== "") return r.facts[k]; return undefined; };
  const asText = (v) => (Array.isArray(v) ? v.join(", ") : v instanceof Date ? fmtDate(v) : String(v)).trim();

  function summarise(r) {
    const out = [];
    const when = f(r, "DateTimeOriginal", "CreateDate", "DateCreated", "DateTimeDigitized", "ModifyDate", "DateTime");
    const offset = f(r, "OffsetTimeOriginal", "OffsetTime");
    const make = f(r, "Make"), model = f(r, "Model");
    let camera = model ? asText(model) : "";
    if (make && camera && !camera.toLowerCase().startsWith(asText(make).toLowerCase().split(" ")[0])) camera = asText(make) + " " + camera;
    else if (make && !camera) camera = asText(make);

    if (when) out.push(["Taken", (when instanceof Date ? fmtDate(when) : asText(when)) + (offset ? " (UTC" + offset + ")" : "")]);
    if (camera) out.push(["Camera", camera]);
    const lens = f(r, "LensModel", "Lens", "LensInfo");
    if (lens) out.push(["Lens", asText(lens)]);
    const settings = [];
    const exp = f(r, "ExposureTime");
    if (typeof exp === "number") settings.push(exp < 1 ? "1/" + Math.round(1 / exp) + " s" : exp + " s");
    const fn = f(r, "FNumber"); if (fn) settings.push("f/" + fn);
    const iso = f(r, "ISO", "ISOSpeedRatings", "PhotographicSensitivity"); if (iso) settings.push("ISO " + asText(iso));
    const fl = f(r, "FocalLength"); if (fl) settings.push(fl + " mm" + (f(r, "FocalLengthIn35mmFormat") ? " (" + f(r, "FocalLengthIn35mmFormat") + " mm full-frame equivalent)" : ""));
    if (settings.length) out.push(["Settings", settings.join(", ")]);
    const flash = f(r, "Flash"); if (flash) out.push(["Flash", asText(flash)]);
    if (r.gps) out.push(["Location", `${r.gps.lat}, ${r.gps.lon}` + (r.gps.alt !== undefined ? `, ${r.gps.alt} m above sea level` : "")]);
    const dir = f(r, "GPSImgDirection"); if (r.gps && typeof dir === "number") out.push(["Facing", Math.round(dir) + "° (" + compass(dir) + ")"]);
    const serial = f(r, "BodySerialNumber", "SerialNumber", "InternalSerialNumber", "CameraSerialNumber");
    if (serial) out.push(["Camera serial", asText(serial)]);
    const lserial = f(r, "LensSerialNumber"); if (lserial) out.push(["Lens serial", asText(lserial)]);
    const who = f(r, "Artist", "creator", "Byline", "By-line", "OwnerName", "CameraOwnerName", "XPAuthor");
    if (who) out.push(["Author", asText(who)]);
    const copy = f(r, "Copyright", "rights", "CopyrightNotice"); if (copy) out.push(["Copyright", asText(copy)]);
    const sw = f(r, "Software", "CreatorTool", "ProcessingSoftware", "OriginatingProgram"); if (sw) out.push(["Software", asText(sw)]);
    const host = f(r, "HostComputer"); if (host) out.push(["Device", asText(host)]);
    const desc = f(r, "ImageDescription", "description", "Caption", "UserComment", "title"); if (desc) out.push(["Description", asText(desc)]);
    const kw = f(r, "subject", "Keywords"); if (kw) out.push(["Keywords", asText(kw)]);
    if (r.picture) out.push(["Picture", `${r.picture.w} × ${r.picture.h} pixels`]);
    if (r.orientation > 1) out.push(["Rotation", ORIENT_NAMES[r.orientation] + ". The camera saved it sideways and asks viewers to turn it."]);
    const icc = f(r, "ProfileDescription", "ICCProfileName"); if (icc) out.push(["Colour profile", asText(icc)]);
    return out;
  }

  function compass(d) { return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(((d % 360) + 360) % 360 / 45) % 8]; }

  /* ------------------------------------------------------------------ cleaning */

  function concat(parts) {
    const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n);
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  // A tiny EXIF block holding only the orientation tag, so sideways photos still display upright.
  function orientationExif(o) {
    const body = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0];
    const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...body];
    const len = payload.length + 2;
    return new Uint8Array([0xff, 0xe1, len >> 8, len & 255, ...payload]);
  }

  function cleanJpeg(b, opts, orientation) {
    const j = parseJpeg(b);
    const parts = [new Uint8Array([0xff, 0xd8])], removed = [];
    if (orientation > 1 && opts.keepRotation !== false) parts.push(orientationExif(orientation));
    for (const s of j.segments) {
      const m = s.marker;
      const keep = isSOF(m) || m === 0xc4 || m === 0xcc || m === 0xdb || m === 0xdd || m === 0xda ||
        (m === 0xee && (s.id || "").startsWith("Adobe")) || (opts.keepColour && m === 0xe2 && s.id === "ICC_PROFILE");
      if (keep) parts.push(b.subarray(s.start, m === 0xda ? s.scanEnd : s.end));
      else removed.push(jpegName(m) + (s.id ? ` “${s.id.slice(0, 40)}”` : "") + ", " + fmtBytes(s.end - s.dataStart));
    }
    parts.push(new Uint8Array([0xff, 0xd9]));
    if (j.trailerStart < b.length) removed.push("Hidden data after the picture, " + fmtBytes(b.length - j.trailerStart));
    return { bytes: concat(parts), removed, how: "Only the metadata was cut out. The picture data is untouched, so there is no loss in quality." };
  }

  const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "sBIT", "bKGD", "acTL", "fcTL", "fdAT"]);

  function cleanPng(b, opts) {
    const { chunks, trailerStart } = parsePng(b);
    const parts = [b.subarray(0, 8)], removed = [];
    for (const c of chunks) {
      const critical = c.type.charCodeAt(0) < 97;
      if (PNG_KEEP.has(c.type) || (opts.keepColour && c.type === "iCCP") || (critical && c.type !== "caBX")) parts.push(b.subarray(c.start, c.end));
      else removed.push(c.type + " chunk, " + fmtBytes(c.len));
    }
    if (trailerStart < b.length) removed.push("Hidden data after the picture, " + fmtBytes(b.length - trailerStart));
    return { bytes: concat(parts), removed, how: "Only the metadata was cut out. The picture data is untouched, so there is no loss in quality." };
  }

  const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"]);

  function cleanWebp(b, opts) {
    const { chunks } = parseWebp(b);
    const parts = [], removed = [];
    for (const c of chunks) {
      if (WEBP_KEEP.has(c.type) || (opts.keepColour && c.type === "ICCP")) {
        const raw = b.slice(c.start, c.end);
        if (c.type === "VP8X") raw[8] &= opts.keepColour ? ~0x0c : ~0x2c; // clear EXIF, XMP (and ICC) flags
        parts.push(raw);
      } else removed.push(c.type.trim() + " chunk, " + fmtBytes(c.len));
    }
    const body = concat(parts), size = body.length + 4;
    const head = new Uint8Array([0x52, 0x49, 0x46, 0x46, size & 255, (size >> 8) & 255, (size >> 16) & 255, (size >>> 24) & 255, 0x57, 0x45, 0x42, 0x50]);
    return { bytes: concat([head, body]), removed, how: "Only the metadata was cut out. The picture data is untouched, so there is no loss in quality." };
  }

  function cleanGif(b) {
    const { blocks, trailerStart } = parseGif(b);
    const parts = [], removed = [];
    for (const x of blocks) {
      const keep = x.kind !== "ext" || x.label === 0xf9 || x.label === 0x01 || (x.label === 0xff && /^(NETSCAPE2\.0|ANIMEXTS1\.0)/.test(x.appId));
      if (keep) parts.push(b.subarray(x.start, x.end));
      else removed.push((x.label === 0xfe ? "Comment" : x.label === 0xff ? `Application block “${x.appId.trim()}”` : "Extension block") + ", " + fmtBytes(x.end - x.start));
    }
    if (trailerStart < b.length) removed.push("Hidden data after the picture, " + fmtBytes(b.length - trailerStart));
    return { bytes: concat(parts), removed, how: "Comments and app data were cut out. Every frame is untouched." };
  }

  function cleanSvg(b) {
    const DP = root.DOMParser, XS = root.XMLSerializer;
    if (!DP || !XS) throw new Error("SVG cleaning needs a browser");
    const doc = new DP().parseFromString(utf8(b), "image/svg+xml");
    const removed = [], walker = doc.createTreeWalker(doc, 128 /* comments */);
    const comments = []; while (walker.nextNode()) comments.push(walker.currentNode);
    comments.forEach((c) => c.remove());
    if (comments.length) removed.push(comments.length + " comment" + (comments.length > 1 ? "s" : ""));
    for (const el of [...doc.documentElement.querySelectorAll("*")]) {
      if (!el.isConnected) continue;
      if (["metadata", "title", "desc"].includes(el.localName) || (el.namespaceURI && EDITOR_NS.test(el.namespaceURI))) {
        removed.push("<" + el.nodeName + "> element"); el.remove(); continue;
      }
    }
    for (const el of [doc.documentElement, ...doc.documentElement.querySelectorAll("*")]) {
      for (const at of [...el.attributes]) {
        if ((at.namespaceURI && EDITOR_NS.test(at.namespaceURI)) || (at.name.startsWith("xmlns:") && EDITOR_NS.test(at.value))) {
          if (!at.name.startsWith("xmlns:")) removed.push("editor attribute " + at.name);
          el.removeAttributeNode(at);
        }
      }
    }
    const out = new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?>\n' + new XS().serializeToString(doc.documentElement));
    const tally = new Map(); removed.forEach((x) => tally.set(x, (tally.get(x) || 0) + 1));
    return { bytes: out, removed: [...tally].map(([k, n]) => (n > 1 ? `${k} (${n})` : k)), how: "Comments, titles, editor data and metadata were taken out. The drawing is unchanged." };
  }

  // Formats a browser can only clean by drawing the pixels again.
  async function cleanByRedraw(b, kind, opts) {
    if (!root.createImageBitmap || !root.document) throw new Error("This kind of file can only be cleaned in a browser.");
    let bmp;
    try { bmp = await root.createImageBitmap(new Blob([b], { type: FORMATS[kind][1] }), { imageOrientation: "from-image" }); }
    catch (_) {
      const tip = kind === "heic" || kind === "tiff" ? ` Safari can open ${FORMATS[kind][0]} files, so try this page in Safari, or save the picture as JPEG first.` : " Save the picture as JPEG or PNG first, then clean that.";
      throw new Error(`Your browser can't open ${FORMATS[kind][0]} files, so I can't redraw it here.${tip}`);
    }
    const canvas = root.document.createElement("canvas");
    canvas.width = bmp.width; canvas.height = bmp.height;
    canvas.getContext("2d").drawImage(bmp, 0, 0);
    const lossless = !["heic", "avif", "jp2", "jxl"].includes(kind);
    const type = lossless ? "image/png" : "image/jpeg";
    const blob = await new Promise((res) => canvas.toBlob(res, type, 0.95));
    if (!blob) throw new Error("The browser could not save the cleaned picture.");
    return {
      bytes: new Uint8Array(await blob.arrayBuffer()), removed: ["All metadata (the picture was redrawn from its pixels)"],
      ext: lossless ? "png" : "jpg",
      how: lossless ? `Browsers can't edit ${FORMATS[kind][0]} files directly, so the picture was redrawn and saved as PNG with no loss in quality.`
        : `Browsers can't edit ${FORMATS[kind][0]} files directly, so the picture was redrawn and saved as a high-quality JPEG (95%).`,
    };
  }

  async function clean(input, name, opts = {}) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input);
    const kind = detect(b, name);
    if (RAW_KEYS.has(kind)) throw new Error("Camera RAW files can't be cleaned in a browser. Export the photo as JPEG from your photo app first, then clean that.");
    let orientation = 1;
    if (kind === "jpeg" && exifr) {
      try { orientation = (await exifr.orientation(b)) || 1; } catch (_) {}
    }
    let res;
    if (kind === "jpeg") res = cleanJpeg(b, opts, orientation);
    else if (kind === "png") res = cleanPng(b, opts);
    else if (kind === "webp") res = cleanWebp(b, opts);
    else if (kind === "gif") res = cleanGif(b);
    else if (kind === "svg") res = cleanSvg(b);
    else if (kind === "unknown" || kind === "zip") throw new Error("This doesn't look like a picture.");
    else res = await cleanByRedraw(b, kind, opts);
    if (orientation > 1 && opts.keepRotation !== false) res.kept = "The rotation setting was kept so the photo still shows the right way up. It says nothing about you.";
    const base = name.replace(/\.[^./]+$/, ""), e = ext(name);
    if (!res.ext && EXT_OK[kind] && !EXT_OK[kind].includes(e)) res.ext = FORMATS[kind][2]; // fix a misleading extension
    res.name = res.ext ? base + "." + res.ext : name;
    return res;
  }

  /* ------------------------------------------------------------------ zip */

  const JUNK = /(^|\/)(__MACOSX\/|\._|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;

  function unzipImages(bytes, prefix = "", depth = 0) {
    if (!fflate) throw new Error("ZIP support did not load.");
    let files;
    try { files = fflate.unzipSync(bytes, { filter: (f) => !JUNK.test(f.name) && !f.name.endsWith("/") && f.originalSize < 600 * 1048576 }); }
    catch (e) { throw new Error("This ZIP file could not be opened (" + e.message + ")."); }
    const out = [];
    for (const [name, data] of Object.entries(files)) {
      const path = safePath(prefix + name), kind = detect(data, name);
      if (kind === "zip") { if (depth < 3) out.push(...unzipImages(data, path.replace(/\.zip$/i, "") + "/", depth + 1)); }
      else if (kind !== "unknown") out.push({ name: path, bytes: data });
    }
    return out;
  }

  function safePath(p) { return p.replace(/\\/g, "/").split("/").filter((x) => x && x !== "." && x !== "..").join("/") || "file"; }

  function zip(entries) {
    const used = new Set(), tree = {};
    for (const { name, bytes } of entries) {
      let n = safePath(name), i = 2;
      const m = /^(.*?)(\.[^./]*)?$/.exec(n);
      while (used.has(n.toLowerCase())) n = `${m[1]} (${i++})${m[2] || ""}`;
      used.add(n.toLowerCase());
      tree[n] = [bytes, { level: /\.(json|csv|txt|svg)$/i.test(n) ? 6 : 0, mtime: new Date(1980, 0, 1) }];
    }
    return fflate.zipSync(tree);
  }

  /* ------------------------------------------------------------------ reports */

  function reportJson(reports) {
    const plain = reports.map((r) => ({
      file: r.name, format: r.format, size_bytes: r.size, metadata_fields: r.fieldCount,
      location: r.gps, warnings: r.warnings,
      gives_away: r.flags.map((x) => ({ category: x.category, fields: Object.fromEntries(x.items) })),
      summary: Object.fromEntries(r.summary),
      sections: Object.fromEntries(r.sections.map((s) => [s.title, Object.fromEntries(s.rows)])),
    }));
    return JSON.stringify(plain.length === 1 ? plain[0] : plain, null, 2);
  }

  function reportCsv(reports) {
    const q = (s) => '"' + String(s).replace(/"/g, '""') + '"';
    const lines = [["file", "section", "field", "value"].join(",")];
    for (const r of reports) for (const s of r.sections) for (const [k, v] of s.rows) lines.push([r.name, s.title, k, v].map(q).join(","));
    return lines.join("\r\n") + "\r\n";
  }

  const PM = { detect, analyse, clean, unzipImages, zip, reportJson, reportCsv, fmtBytes, FORMATS, RAW_KEYS };
  if (typeof module !== "undefined" && module.exports) module.exports = PM;
  else root.PhotoMeta = PM;
})(typeof globalThis !== "undefined" ? globalThis : this);
