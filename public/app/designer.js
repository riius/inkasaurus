/* Inkasaurus online designer: customers place artwork and text inside a product's print area.
   Positions are stored as fractions of the print area, so a design looks the same at any screen size,
   and the print file is drawn on a canvas at up to 2400 pixels wide. */
(function () {
  "use strict";
  const FONTS = ["Archivo", "Bebas Neue", "Anton", "Oswald", "Montserrat", "Playfair Display", "Permanent Marker", "Pacifico", "Graduate", "Space Mono", "Lobster", "Russo One"];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  let fontsLinked = false;
  function linkFonts() {
    if (fontsLinked) return; fontsLinked = true;
    const l = document.createElement("link"); l.rel = "stylesheet";
    l.href = "https://fonts.googleapis.com/css2?" + FONTS.map((f) => "family=" + f.replace(/ /g, "+") + (f === "Archivo" || f === "Montserrat" || f === "Oswald" || f === "Playfair Display" ? ":wght@400;800" : "")).join("&") + "&display=swap";
    document.head.appendChild(l);
  }
  function shrink(file, max) {
    return new Promise((res, rej) => {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return rej(new Error("Use a PNG, JPG or WebP image."));
      if (file.size > 25 * 1024 * 1024) return rej(new Error("That file is over 25 MB. Try a smaller one."));
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const out = () => {
          const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          let d = c.toDataURL(file.type === "image/jpeg" ? "image/jpeg" : "image/webp", 0.92);
          if (d.length > 1550000 && scale > 0.2) { scale *= 0.8; return out(); }
          res({ data: d, w: c.width, h: c.height });
        };
        out();
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("We couldn’t read that image.")); };
      img.src = url;
    });
  }

  function mount(stageHost, toolsHost, opts) {
    linkFonts();
    const box = opts.box, inches = opts.inches || 12;
    const aspect = box.h / box.w; // print area height / width (product photos are square)
    let layers = [], sel = -1, imgSrc = opts.image, busy = false;

    stageHost.innerHTML = `<div class="dz-stage"><img class="dz-shirt" alt=""><div class="dz-area" style="left:${box.x}%;top:${box.y}%;width:${box.w}%;height:${box.h}%"><div class="dz-clip"></div><span class="dz-tag">Print area · ${inches} in wide</span></div></div>`;
    const stage = stageHost.querySelector(".dz-stage"), area = stage.querySelector(".dz-area"), clip = area.querySelector(".dz-clip");
    const setImage = (src, alt) => { imgSrc = src; const im = stage.querySelector(".dz-shirt"); im.src = src; im.alt = alt || ""; };
    setImage(opts.image, opts.alt);

    toolsHost.innerHTML = `<div class="dz-tools">
      <div class="dz-head"><b>Make it yours</b><span>Add your artwork or text, then drag it into place.</span></div>
      <div class="dz-btns"><label class="dz-btn">Upload artwork<input type="file" accept="image/png,image/jpeg,image/webp" hidden></label><button type="button" class="dz-btn" data-addtext>Add text</button></div>
      <div class="dz-layers"></div><p class="dz-msg" role="status"></p></div>`;
    const list = toolsHost.querySelector(".dz-layers"), msg = toolsHost.querySelector(".dz-msg");
    const say = (t, bad) => { msg.textContent = t || ""; msg.classList.toggle("bad", !!bad); };

    const areaPx = () => { const r = area.getBoundingClientRect(); return { w: r.width || 1, h: r.height || 1 }; };
    const dpi = (l) => l.t === "img" ? Math.round(l.px / Math.max(0.01, l.w * inches)) : 999;

    function draw() {
      const a = areaPx();
      clip.innerHTML = layers.map((l, i) => {
        const pos = `left:${l.x * 100}%;top:${l.y * 100}%;`;
        if (l.t === "img") return `<div class="dz-l${i === sel ? " on" : ""}" data-i="${i}" style="${pos}width:${l.w * 100}%;height:${l.h * 100}%"><img src="${esc(l.url)}" alt="" draggable="false">${i === sel ? '<span class="dz-h" data-h></span>' : ""}</div>`;
        return `<div class="dz-l dz-t${i === sel ? " on" : ""}" data-i="${i}" style="${pos}font:${l.weight} ${l.s * a.h}px '${esc(l.font)}',sans-serif;color:${esc(l.color)}">${esc(l.text) || "&nbsp;"}${i === sel ? '<span class="dz-h" data-h></span>' : ""}</div>`;
      }).join("");
      area.classList.toggle("has", layers.length > 0);
      list.innerHTML = layers.map((l, i) => l.t === "img"
        ? `<div class="dz-row${i === sel ? " on" : ""}" data-i="${i}"><button type="button" class="dz-pick" data-pick="${i}"><img src="${esc(l.url)}" alt=""><span>Artwork ${i + 1}${dpi(l) < 150 ? `<em class="warn">May print blurry at this size</em>` : `<em>${dpi(l) > 600 ? "Sharp" : dpi(l) + " dpi"}</em>`}</span></button><button type="button" class="dz-x" data-del="${i}" aria-label="Remove artwork">Remove</button></div>`
        : `<div class="dz-row dz-trow${i === sel ? " on" : ""}" data-i="${i}"><input class="dz-text" data-text="${i}" value="${esc(l.text)}" maxlength="60" aria-label="Text"><select data-font="${i}" aria-label="Font">${FONTS.map((f) => `<option ${f === l.font ? "selected" : ""}>${f}</option>`).join("")}</select><input type="color" data-color="${i}" value="${esc(l.color)}" aria-label="Text color"><button type="button" class="dz-x" data-del="${i}" aria-label="Remove text">Remove</button></div>`).join("");
      if (opts.onChange) opts.onChange(layers.length);
    }
    // measure text boxes so the server and print file know their size
    function measure() {
      const a = areaPx();
      clip.querySelectorAll(".dz-t").forEach((el) => { const l = layers[+el.dataset.i]; if (!l) return; l.w = el.offsetWidth / a.w; l.h = el.offsetHeight / a.h; });
    }

    toolsHost.querySelector("input[type=file]").addEventListener("change", async (e) => {
      const f = e.target.files[0]; e.target.value = ""; if (!f || busy) return;
      if (layers.length >= 6) return say("You can add up to 6 pieces.", true);
      busy = true; say("Uploading your artwork…");
      try {
        const s = await shrink(f, 2400);
        const r = await opts.upload(s.data);
        if (r.error) throw new Error(r.error.message || r.error);
        const a = areaPx(), ratio = s.h / s.w;
        let w = 0.8, h = (w * a.w * ratio) / a.h;
        if (h > 0.8) { h = 0.8; w = (h * a.h) / (ratio * a.w); }
        layers.push({ t: "img", file: r.id, url: r.url, px: s.w, ratio, w, h, x: (1 - w) / 2, y: Math.max(0, (1 - h) / 2 - 0.05) });
        sel = layers.length - 1; draw(); say(dpi(layers[sel]) < 150 ? "This picture is small, so it may print blurry. Make it smaller on the shirt, or upload a bigger file." : "Drag it to move. Pull the corner to resize.", dpi(layers[sel]) < 150);
      } catch (err) { say(err.message, true); }
      busy = false;
    });
    toolsHost.querySelector("[data-addtext]").addEventListener("click", () => {
      if (layers.length >= 6) return say("You can add up to 6 pieces.", true);
      layers.push({ t: "text", text: "Your text", font: "Archivo", color: opts.dark ? "#ffffff" : "#111111", weight: 800, s: 0.14, x: 0.1, y: 0.42, w: 0.8, h: 0.17 });
      sel = layers.length - 1; draw(); measure();
      const inp = list.querySelector(`[data-text="${sel}"]`); if (inp) { inp.focus(); inp.select(); }
    });
    list.addEventListener("input", (e) => {
      const t = e.target;
      if (t.dataset.text !== undefined) { layers[+t.dataset.text].text = t.value; sel = +t.dataset.text; const el = clip.querySelector(`[data-i="${sel}"]`); if (el) { el.firstChild.textContent = t.value || "\u00a0"; } measure(); }
      if (t.dataset.color !== undefined) { layers[+t.dataset.color].color = t.value; drawKeepFocus(t); }
    });
    list.addEventListener("change", (e) => { const t = e.target; if (t.dataset.font !== undefined) { layers[+t.dataset.font].font = t.value; document.fonts && document.fonts.load(`800 40px '${t.value}'`).then(() => { drawKeepFocus(); measure(); }); drawKeepFocus(); } });
    list.addEventListener("click", (e) => {
      const d = e.target.closest("[data-del]"); if (d) { layers.splice(+d.dataset.del, 1); sel = -1; draw(); say(""); return; }
      const p = e.target.closest("[data-pick]"); if (p) { sel = +p.dataset.pick; draw(); }
    });
    function drawKeepFocus(el) { const id = el && (el.dataset.text ?? el.dataset.color ?? el.dataset.font); const kind = el && Object.keys(el.dataset)[0]; draw(); measure(); if (el) { const n = list.querySelector(`[data-${kind}="${id}"]`); if (n) n.focus(); } }

    // drag to move, corner to resize
    let drag = null;
    clip.addEventListener("pointerdown", (e) => {
      const el = e.target.closest(".dz-l"); if (!el) { if (sel !== -1) { sel = -1; draw(); } return; }
      const i = +el.dataset.i; if (i !== sel) { sel = i; draw(); }
      const l = layers[i], a = areaPx();
      drag = { i, mode: e.target.closest("[data-h]") ? "size" : "move", sx: e.clientX, sy: e.clientY, l0: { ...l }, a };
      clip.setPointerCapture(e.pointerId); e.preventDefault();
    });
    clip.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const l = layers[drag.i], dx = (e.clientX - drag.sx) / drag.a.w, dy = (e.clientY - drag.sy) / drag.a.h;
      if (drag.mode === "move") { l.x = clamp(drag.l0.x + dx, -l.w + 0.05, 0.95); l.y = clamp(drag.l0.y + dy, -l.h + 0.05, 0.95); }
      else if (l.t === "img") { l.w = clamp(drag.l0.w + dx, 0.05, 1.5); l.h = (l.w * drag.a.w * l.ratio) / drag.a.h; }
      else { l.s = clamp(drag.l0.s * (1 + dy / Math.max(0.05, drag.l0.h)), 0.04, 0.9); }
      const el = clip.querySelector(`[data-i="${drag.i}"]`);
      if (el) { el.style.left = l.x * 100 + "%"; el.style.top = l.y * 100 + "%"; if (l.t === "img") { el.style.width = l.w * 100 + "%"; el.style.height = l.h * 100 + "%"; } else el.style.fontSize = l.s * drag.a.h + "px"; }
    });
    const end = () => { if (!drag) return; drag = null; measure(); draw(); const l = layers[sel]; if (l && l.t === "img") say(dpi(l) < 150 ? "At this size the picture may print blurry. Make it smaller, or upload a bigger file." : "", dpi(l) < 150); };
    clip.addEventListener("pointerup", end); clip.addEventListener("pointercancel", end);
    stage.addEventListener("keydown", (e) => {
      if (sel < 0) return; const l = layers[sel], st = e.shiftKey ? 0.05 : 0.01;
      const k = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[e.key];
      if (k) { l.x += k[0]; l.y += k[1]; draw(); e.preventDefault(); }
      if (e.key === "Delete" || e.key === "Backspace") { layers.splice(sel, 1); sel = -1; draw(); }
    });
    stage.tabIndex = 0; stage.setAttribute("aria-label", "Design preview. Select a piece, then use the arrow keys to move it.");
    new ResizeObserver(() => { draw(); measure(); }).observe(area);

    async function exportPrint() {
      measure();
      const W = 2400, H = Math.round(W * aspect);
      const c = document.createElement("canvas"); c.width = W; c.height = H; const g = c.getContext("2d");
      for (const l of layers) {
        if (l.t === "img") {
          const im = await new Promise((res, rej) => { const x = new Image(); x.onload = () => res(x); x.onerror = () => rej(new Error("We couldn’t load your artwork. Try uploading it again.")); x.src = l.url; });
          g.drawImage(im, l.x * W, l.y * H, l.w * W, l.h * H);
        } else {
          if (document.fonts) await document.fonts.load(`${l.weight} 60px '${l.font}'`);
          g.font = `${l.weight} ${l.s * H}px '${l.font}', sans-serif`; g.fillStyle = l.color; g.textBaseline = "top";
          const el = clip.querySelector(`[data-i="${layers.indexOf(l)}"]`), padTop = el ? (el.offsetHeight - l.s * areaPx().h) / 2 / areaPx().h : 0;
          g.fillText(l.text, l.x * W, (l.y + Math.max(0, padTop)) * H);
        }
      }
      let scale = 1, data = c.toDataURL("image/webp", 0.92);
      while (data.length > 1550000 && scale > 0.3) { scale *= 0.8; const d2 = document.createElement("canvas"); d2.width = Math.round(W * scale); d2.height = Math.round(H * scale); d2.getContext("2d").drawImage(c, 0, 0, d2.width, d2.height); data = d2.toDataURL("image/webp", 0.9); }
      const r = await opts.upload(data);
      if (r.error) throw new Error(r.error.message || r.error);
      return { design: { layers: layers.map((l) => l.t === "img" ? { t: "img", file: l.file, px: l.px, x: l.x, y: l.y, w: l.w, h: l.h } : { t: "text", text: l.text, font: l.font, color: l.color, weight: l.weight, x: l.x, y: l.y, w: l.w, h: l.h }), print: r.id }, print_url: r.url };
    }
    draw();
    return { setImage, count: () => layers.length, exportPrint, clear: () => { layers = []; sel = -1; draw(); } };
  }
  window.InkaDesigner = { mount, FONTS };
})();
