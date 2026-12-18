(() => {
  "use strict";
  const PM = window.PhotoMeta;
  const $ = (s) => document.querySelector(s);
  const files = []; // { id, name, bytes, report, clean, cleanReport, error, url }
  let nextId = 1;

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "class") n.className = v;
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
    return n;
  }

  const status = (t) => { $("#status").textContent = t; };

  function save(bytes, name, type) {
    const a = el("a", { href: URL.createObjectURL(new Blob([bytes], { type })), download: name.split("/").pop() });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  /* ------------------------------------------------------------------ input */

  async function addFiles(list) {
    const queue = [];
    for (const f of list) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const name = f.relPath || f.name;
      if (PM.detect(bytes, name) === "zip") {
        try {
          const inside = PM.unzipImages(bytes);
          if (!inside.length) status(`${name} has no pictures in it.`);
          inside.forEach((x) => queue.push({ name: x.name, bytes: x.bytes, from: name }));
        } catch (e) { status(`${name}: ${e.message}`); }
      } else queue.push({ name, bytes });
    }
    if (!queue.length) return;
    $("#results").hidden = false;
    $("#pick-btn").classList.remove("primary");
    $("#pick-btn").textContent = "Add more photos";
    for (let i = 0; i < queue.length; i++) {
      status(queue.length > 1 ? `Reading ${i + 1} of ${queue.length}…` : "Reading…");
      const item = { id: nextId++, ...queue[i] };
      try { item.report = await PM.analyse(item.bytes, item.name.split("/").pop()); }
      catch (e) { item.error = "I couldn't read this file: " + e.message; }
      files.push(item);
      await cleanItem(item);
      render(item);
    }
    renderOverview();
    status(queue.length === 1 ? "" : `Read ${queue.length} files.`);
  }

  async function cleanItem(item) {
    item.clean = item.cleanReport = item.cleanError = null;
    if (!item.report) return;
    try {
      item.clean = await PM.clean(item.bytes, item.name.split("/").pop(), { keepColour: $("#keep-colour").checked });
      item.cleanReport = await PM.analyse(item.clean.bytes, item.clean.name);
    } catch (e) { item.cleanError = e.message; }
  }

  /* ------------------------------------------------------------------ rendering */

  function sentenceList(items) {
    const l = items.map((s) => s.charAt(0).toLowerCase() + s.slice(1));
    return l.length < 2 ? l.join("") : l.slice(0, -1).join(", ") + " and " + l[l.length - 1];
  }

  function render(item) {
    const old = document.getElementById("f" + item.id);
    const r = item.report;
    const art = el("article", { id: "f" + item.id });
    const base = item.name.split("/").pop();
    art.append(el("h2", {}, base));
    const where = [item.from, item.name.includes("/") ? item.name : ""].filter(Boolean).join(" › ");
    if (where) art.append(el("p", { class: "where" }, where));

    if (item.error) { art.append(el("p", { class: "note" }, item.error)); return place(art, old); }

    art.append(preview(item));

    // One plain sentence first: is there anything to worry about?
    if (r.flags.length) {
      art.append(el("p", { class: "lead" },
        `This ${r.kind === "svg" ? "file" : "photo"} gives away ${sentenceList(r.flags.map((x) => x.category))}. I found ${r.fieldCount} metadata field${r.fieldCount === 1 ? "" : "s"} in total.`));
    } else if (r.fieldCount) {
      art.append(el("p", { class: "lead" }, `I found ${r.fieldCount} metadata field${r.fieldCount === 1 ? "" : "s"}, none of them personal.`));
    } else {
      art.append(el("p", { class: "lead" }, "I found no metadata in this file. It's already clean."));
    }
    r.warnings.forEach((w) => art.append(el("p", { class: "note" }, w)));

    if (r.summary.length) {
      const rows = r.summary.map(([k, v]) => {
        const td = el("td", {}, v);
        if (k === "Location" && r.gps) {
          td.append(el("br"),
            el("a", { href: `https://www.openstreetmap.org/?mlat=${r.gps.lat}&mlon=${r.gps.lon}#map=17/${r.gps.lat}/${r.gps.lon}`, target: "_blank", rel: "noopener noreferrer" }, "Open in OpenStreetMap"),
            " · ",
            el("a", { href: `https://www.google.com/maps?q=${r.gps.lat},${r.gps.lon}`, target: "_blank", rel: "noopener noreferrer" }, "Google Maps"));
        }
        return el("tr", {}, el("th", { scope: "row" }, k), td);
      });
      art.append(el("div", { class: "table-wrap" }, el("table", { class: "facts" }, el("tbody", {}, rows))));
    }

    art.append(cleanBlock(item));

    if (r.flags.length) {
      art.append(el("h3", {}, "What it gives away"));
      art.append(el("ul", { class: "gives" }, r.flags.map((g) => {
        const ex = g.items.slice(0, 4).map(([k, v]) => `${k}: ${v.length > 90 ? v.slice(0, 90) + "…" : v}`).join(" · ");
        const li = el("li", {}, el("b", {}, g.category), el("span", { class: "ex" }, ex + (g.items.length > 4 ? ` · and ${g.items.length - 4} more` : "")));
        if (g.category === "A hidden preview image" && r.thumbnail) {
          li.append(el("img", { class: "thumb", alt: "The preview image stored inside the file", src: blobUrl(item, "thumb", r.thumbnail, "image/jpeg") }));
        }
        return li;
      })));
    }

    art.append(allFields(r, `Every field I found (${r.sections.reduce((a, s) => a + s.rows.length, 0)})`));
    place(art, old);
  }

  function place(art, old) {
    if (old) old.replaceWith(art); else $("#files").append(art);
  }

  function blobUrl(item, key, bytes, type) {
    item.urls = item.urls || {};
    if (!item.urls[key]) item.urls[key] = URL.createObjectURL(new Blob([bytes], { type }));
    return item.urls[key];
  }

  function preview(item) {
    const r = item.report;
    const box = el("div", { class: "shot" });
    const fallback = () => {
      if (r.thumbnail) {
        box.replaceChildren(el("img", { alt: "Preview taken from the file's embedded thumbnail", src: blobUrl(item, "thumb", r.thumbnail, "image/jpeg") }));
      } else box.replaceChildren(el("p", {}, `Your browser can't show ${r.format} files, but I can still read them.`));
    };
    if (PM.RAW_KEYS.has(r.kind)) { fallback(); return box; }
    const img = el("img", { alt: "Preview of " + item.name.split("/").pop(), src: blobUrl(item, "orig", item.bytes, r.mime), onerror: fallback });
    box.append(img);
    return box;
  }

  function cleanBlock(item) {
    const r = item.report, box = el("div", { class: "clean" });
    if (item.cleanError) {
      box.append(el("p", { class: "note" }, "I can't make a clean copy of this one. " + item.cleanError));
      box.append(el("div", { class: "actions" }, reportButton(item)));
      return box;
    }
    const c = item.clean, left = item.cleanReport.fieldCount;
    const sizeNote = `${PM.fmtBytes(c.bytes.length)}, down from ${PM.fmtBytes(item.bytes.length)}`;
    box.append(el("p", {}, c.bytes.length === item.bytes.length && !r.fieldCount ? "There was nothing to remove, so the clean copy is the same file." : left === 0
      ? `Clean copy ready (${sizeNote}). I read it again and found nothing left.`
      : `Clean copy ready (${sizeNote}). I read it again and ${left} field${left === 1 ? " is" : "s are"} still there; see below.`));
    box.append(el("p", { class: "secondary" }, c.how + (c.kept ? " " + c.kept : "") + (c.name !== item.name.split("/").pop() ? ` It will be saved as ${c.name}.` : "")));
    const single = files.length === 1;
    box.append(el("div", { class: "actions" },
      el("button", { type: "button", class: single ? "primary" : null, onclick: () => save(c.bytes, c.name, PM.FORMATS[PM.detect(c.bytes, c.name)][1]) }, "Download clean copy"),
      reportButton(item)));
    if (c.removed.length) {
      const d = el("details", {}, el("summary", {}, `What I removed (${c.removed.length})`), el("ul", {}, c.removed.map((x) => el("li", {}, x))));
      box.append(d);
    }
    if (left) box.append(allFields(item.cleanReport, "What's left in the clean copy", true));
    return box;
  }

  function reportButton(item) {
    return el("button", { type: "button", class: "quiet", onclick: () => save(PM.reportJson([item.report]), item.name.replace(/\.[^./]+$/, "") + "-metadata.json", "application/json") }, "Report (.json)");
  }

  function allFields(r, title, onlyMeta) {
    const skip = onlyMeta ? new Set(["File", "Picture", "File structure", "PNG header", "JFIF"]) : new Set();
    const d = el("details", {}, el("summary", {}, title));
    for (const s of r.sections) {
      if (skip.has(s.title)) continue;
      d.append(el("h3", {}, s.title));
      d.append(el("div", { class: "table-wrap" }, el("table", {}, el("tbody", {},
        s.rows.map(([k, v]) => el("tr", {}, el("td", {}, k), el("td", {}, v)))))));
    }
    return d;
  }

  function renderOverview() {
    const many = files.length > 1;
    $("#overview").hidden = !many;
    $("#zip-btn").hidden = !many;
    $("#csv-btn").hidden = !many;
    $("#json-btn").hidden = !many;
    // Only one main action per screen: the bulk download once there are several files.
    document.querySelectorAll("#files .clean .actions button:first-child").forEach((b) => b.classList.toggle("primary", !many));
    if (!many) return;
    $("#overview-rows").replaceChildren(...files.map((f) => el("tr", {},
      el("td", {}, el("a", { href: "#f" + f.id }, f.name)),
      el("td", {}, f.report ? f.report.format : "Unreadable"),
      el("td", { class: "num" }, f.report ? f.report.fieldCount : "–"),
      el("td", {}, f.report && f.report.gps ? "Yes" : "No"))));
  }

  /* ------------------------------------------------------------------ actions */

  $("#pick-btn").addEventListener("click", () => $("#pick").click());
  $("#pick").addEventListener("change", (e) => { addFiles([...e.target.files]); e.target.value = ""; });

  $("#zip-btn").addEventListener("click", () => {
    const ok = files.filter((f) => f.clean);
    const skipped = files.length - ok.length;
    const entries = ok.map((f) => ({ name: f.name.replace(/[^/]+$/, f.clean.name), bytes: f.clean.bytes }));
    save(PM.zip(entries), "clean-photos.zip", "application/zip");
    status(`Saved ${ok.length} clean cop${ok.length === 1 ? "y" : "ies"}.` + (skipped ? ` ${skipped} file${skipped === 1 ? "" : "s"} couldn't be cleaned and ${skipped === 1 ? "was" : "were"} left out.` : ""));
  });
  const readable = () => files.filter((f) => f.report).map((f) => ({ ...f.report, name: f.name }));
  $("#csv-btn").addEventListener("click", () => save(PM.reportCsv(readable()), "photo-metadata.csv", "text/csv"));
  $("#json-btn").addEventListener("click", () => save(PM.reportJson(readable()), "photo-metadata.json", "application/json"));
  $("#reset-btn").addEventListener("click", () => {
    for (const f of files) for (const u of Object.values(f.urls || {})) URL.revokeObjectURL(u);
    files.length = 0;
    $("#files").replaceChildren();
    $("#results").hidden = true;
    $("#pick-btn").classList.add("primary");
    $("#pick-btn").textContent = "Choose photos";
    status("");
    window.scrollTo(0, 0);
  });
  $("#keep-colour").addEventListener("change", async () => {
    status("Making new clean copies…");
    for (const f of files) { await cleanItem(f); render(f); }
    status("");
  });

  // Drag and drop anywhere on the page, including whole folders.
  const drop = $("#drop");
  let depth = 0;
  window.addEventListener("dragenter", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { depth++; drop.classList.add("over"); } });
  window.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; drop.classList.remove("over"); } });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", async (e) => {
    e.preventDefault(); depth = 0; drop.classList.remove("over");
    const entries = [...(e.dataTransfer.items || [])].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (entries.some((x) => x.isDirectory)) {
      const out = [];
      await Promise.all(entries.map((x) => walk(x, "", out)));
      addFiles(out);
    } else addFiles([...e.dataTransfer.files]);
  });

  function walk(entry, path, out) {
    return new Promise((done) => {
      if (entry.isFile) entry.file((f) => { f.relPath = path + f.name; out.push(f); done(); }, () => done());
      else if (entry.isDirectory) {
        const reader = entry.createReader(), kids = [];
        const more = () => reader.readEntries(async (batch) => {
          if (batch.length) { kids.push(...batch); more(); }
          else { await Promise.all(kids.map((k) => walk(k, path + entry.name + "/", out))); done(); }
        }, () => done());
        more();
      } else done();
    });
  }
})();
