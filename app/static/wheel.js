// Draaibaar kleurenwiel in SVG (vanilla JS, geen build-stap).
//
// Model: een of meer concentrische ringen; elke ring is gelijk verdeeld over zijn eigen
// filamenten en heeft een eigen rotatie. De pijl staat vast op 12 uur; het segment van de
// actieve ring onder de pijl is de selectie.
//
// Hoeken in graden, met de klok mee, 0 = boven. Segment i van n beslaat
// [i*step, (i+1)*step) + rot. Het midden van segment i staat onder de pijl als
// rot = -(i + 0.5) * step.

const SVGNS = "http://www.w3.org/2000/svg";
const R_OUTER = 185;
const R_INNER = 64;
const RING_GAP = 3;
const DRAG_THRESHOLD_DEG = 3;
const SNAP_MS = 260;
const WHEEL_STEP_THRESHOLD = 50; // scroll-pixels per segment

export function hexToHsl(hex) {
  const v = hex.replace("#", "");
  const r = parseInt(v.slice(0, 2), 16) / 255;
  const g = parseInt(v.slice(2, 4), 16) / 255;
  const b = parseInt(v.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

// Zelfde regels als app/colors.py
export function isNeutral(hex) {
  const [, s, l] = hexToHsl(hex);
  return s < 0.15 || l < 0.10 || l > 0.95;
}

function el(name, attrs = {}, parent) {
  const e = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

function polar(r, deg) {
  const a = (deg * Math.PI) / 180;
  return [r * Math.sin(a), -r * Math.cos(a)];
}

function wedgePath(r0, r1, a0, a1) {
  if (a1 - a0 >= 359.999) {
    // Volle ring (één filament in de ring): twee cirkels, zonder naad naar het midden.
    const circle = (r, sweep) => `M0 ${-r}A${r} ${r} 0 1 ${sweep} 0 ${r}A${r} ${r} 0 1 ${sweep} 0 ${-r}Z`;
    return circle(r1, 1) + circle(r0, 0);
  }
  const large = a1 - a0 > 180 ? 1 : 0;
  const [x0, y0] = polar(r1, a0);
  const [x1, y1] = polar(r1, a1);
  const [x2, y2] = polar(r0, a1);
  const [x3, y3] = polar(r0, a0);
  const f = (n) => n.toFixed(2);
  return `M${f(x0)} ${f(y0)}A${r1} ${r1} 0 ${large} 1 ${f(x1)} ${f(y1)}` +
         `L${f(x2)} ${f(y2)}A${r0} ${r0} 0 ${large} 0 ${f(x3)} ${f(y3)}Z`;
}

const mod = (a, n) => ((a % n) + n) % n;
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

export class Wheel {
  constructor(svg, { onSelect, onPreview } = {}) {
    this.svg = svg;
    this.onSelect = onSelect || (() => {});
    this.onPreview = onPreview || (() => {});
    this.rings = [];
    this.active = 0;
    this.selectedId = null;
    this.anim = null;
    this.drag = null;
    this.wheelAcc = 0;

    svg.setAttribute("viewBox", "-205 -205 410 410");
    svg.setAttribute("tabindex", "0");
    svg.setAttribute("role", "listbox");
    svg.setAttribute("aria-label", "Kleurenwiel");
    this._buildStatic();

    svg.addEventListener("pointerdown", (e) => this._onDown(e));
    svg.addEventListener("pointermove", (e) => this._onMove(e));
    svg.addEventListener("pointerup", (e) => this._onUp(e));
    svg.addEventListener("pointercancel", (e) => this._onUp(e, true));
    svg.addEventListener("wheel", (e) => this._onWheel(e), { passive: false });
    svg.addEventListener("keydown", (e) => {
      if (e.key === "ArrowRight" || e.key === "ArrowDown") { this.step(1); e.preventDefault(); }
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") { this.step(-1); e.preventDefault(); }
    });
  }

  _buildStatic() {
    const defs = el("defs", {}, this.svg);
    // silk: glanzend verloop over de basiskleur
    const silk = el("linearGradient", { id: "fx-silk", x1: "0", y1: "0", x2: "1", y2: "1" }, defs);
    el("stop", { offset: "0", "stop-color": "#fff", "stop-opacity": "0.0" }, silk);
    el("stop", { offset: "0.45", "stop-color": "#fff", "stop-opacity": "0.55" }, silk);
    el("stop", { offset: "0.55", "stop-color": "#fff", "stop-opacity": "0.55" }, silk);
    el("stop", { offset: "1", "stop-color": "#000", "stop-opacity": "0.25" }, silk);
    // transparent: schuine strepen (in combinatie met een halfdoorzichtige basis)
    const stripes = el("pattern", { id: "fx-transparent", width: "8", height: "8",
      patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, defs);
    el("rect", { width: "3", height: "8", fill: "#fff", "fill-opacity": "0.45" }, stripes);
    // glitter: stippen
    const dots = el("pattern", { id: "fx-glitter", width: "9", height: "9", patternUnits: "userSpaceOnUse" }, defs);
    el("circle", { cx: "2", cy: "2", r: "1.3", fill: "#fff", "fill-opacity": "0.9" }, dots);
    el("circle", { cx: "6.5", cy: "6", r: "1", fill: "#fff", "fill-opacity": "0.7" }, dots);
    el("circle", { cx: "6", cy: "1.5", r: "0.7", fill: "#000", "fill-opacity": "0.35" }, dots);
    // checkerboard achter transparante segmenten
    const checker = el("pattern", { id: "fx-checker", width: "10", height: "10", patternUnits: "userSpaceOnUse" }, defs);
    el("rect", { width: "10", height: "10", fill: "#ddd" }, checker);
    el("rect", { width: "5", height: "5", fill: "#999" }, checker);
    el("rect", { x: "5", y: "5", width: "5", height: "5", fill: "#999" }, checker);

    this.ringLayer = el("g", { class: "rings" }, this.svg);
    this.hlLayer = el("g", { class: "hl-layer" }, this.svg);
    this.hl = el("path", { class: "seg-highlight", d: "" }, this.hlLayer);

    // Midden: ID van de selectie
    el("circle", { class: "hub", r: R_INNER - 6 }, this.svg);
    el("circle", { class: "hub-ring", r: R_INNER - 12 }, this.svg);
    this.hubId = el("text", { class: "hub-id", "text-anchor": "middle", y: "4" }, this.svg);
    this.hubSub = el("text", { class: "hub-sub", "text-anchor": "middle", y: "24" }, this.svg);

    // Vaste pijl op 12 uur
    el("path", { class: "pointer", d: `M0 ${-R_OUTER + 8}L-12 ${-R_OUTER - 15}Q0 ${-R_OUTER - 20} 12 ${-R_OUTER - 15}Z` }, this.svg);

    this.emptyText = el("text", { class: "wheel-empty", "text-anchor": "middle", y: "-100" }, this.svg);
  }

  // rings: [{ key, label, items: [filament] }] — items al in wielvolgorde
  setRings(rings) {
    this._cancelAnim();
    this.ringLayer.replaceChildren();
    const m = rings.length;
    const band = R_OUTER - R_INNER;
    const thick = m ? (band - RING_GAP * (m - 1)) / m : band;
    const prevRot = new Map(this.rings.map((r) => [r.key, r.rot]));

    this.rings = rings.map((ring, idx) => {
      const r1 = R_OUTER - idx * (thick + RING_GAP);
      const r0 = r1 - thick;
      const n = ring.items.length;
      const step = 360 / n;
      const g = el("g", { class: "ring", "data-ring": idx }, this.ringLayer);
      const segs = ring.items.map((f, i) => this._segment(g, f, r0, r1, i * step, (i + 1) * step, idx, i));
      // Dunne contour zodat zwart (donker thema) en wit (licht thema) niet in de achtergrond opgaan.
      el("circle", { class: "ring-outline", r: r1 }, g);
      el("circle", { class: "ring-outline", r: r0 }, g);
      // Eigen sector voor neutralen: scheidingslijnen aan beide kanten.
      const k = ring.items.findIndex((f) => isNeutral(f.color_hex));
      if (k > 0) {
        for (const a of [k * step, 0]) {
          const [xa, ya] = polar(r0 - 1, a), [xb, yb] = polar(r1 + 1, a);
          el("line", { class: "neutral-sep", x1: xa, y1: ya, x2: xb, y2: yb }, g);
        }
      }
      return { ...ring, idx, r0, r1, n, step, g, segs, rot: prevRot.get(ring.key) ?? -0.5 * step };
    });
    this.emptyText.textContent = this.rings.length ? "" : "Geen filamenten";
    if (this.active >= this.rings.length) this.active = 0;
    for (const r of this.rings) this._applyRot(r);
    // Selectie behouden als het filament nog in het wiel staat.
    if (this.selectedId && this.locate(this.selectedId)) {
      this.select(this.selectedId, { animate: false, silent: true });
    } else {
      this.selectedId = null;
      this._renderSelection();
    }
  }

  _segment(g, f, r0, r1, a0, a1, ringIdx, i) {
    const out = f.stock && f.stock.state === "empty";
    const seg = el("g", { class: out ? "seg out" : "seg", "data-ring": ringIdx, "data-i": i, role: "option" }, g);
    const d = wedgePath(r0, r1, a0, a1);
    const title = el("title", {}, seg);
    const marks = [out && "op", f.stock?.state === "low" && "bijna op", f.stock?.dry > 0 && "moet drogen"].filter(Boolean);
    title.textContent = `${f.id} · ${f.brand} ${f.material} ${f.color_name}${marks.map((m) => ` · ${m}`).join("")}`;
    const finish = f.finish || "";
    if (finish === "multicolor" && f.extra_colors && f.extra_colors.length) {
      const colors = [f.color_hex, ...f.extra_colors];
      const w = (a1 - a0) / colors.length;
      colors.forEach((c, j) => el("path", { class: "seg-fill", d: wedgePath(r0, r1, a0 + j * w, a0 + (j + 1) * w), fill: c }, seg));
      el("path", { class: "seg-edge", d, fill: "none" }, seg);
    } else if (finish === "transparent") {
      el("path", { d, fill: "url(#fx-checker)" }, seg);
      el("path", { class: "seg-fill", d, fill: f.color_hex, "fill-opacity": "0.6" }, seg);
      el("path", { d, fill: "url(#fx-transparent)" }, seg);
      el("path", { class: "seg-edge", d, fill: "none" }, seg);
    } else {
      el("path", { class: "seg-fill seg-edge", d, fill: f.color_hex }, seg);
      if (finish === "silk") el("path", { d, fill: "url(#fx-silk)", "pointer-events": "none" }, seg);
      if (finish === "glitter") el("path", { d, fill: "url(#fx-glitter)", "pointer-events": "none" }, seg);
    }
    // Voorraadmarkeringen: oranje rand langs de buitenkant = bijna op; blauwe stip = moet drogen.
    const st = f.stock || {};
    if (st.state === "low") {
      const r = r1 - 2.4;
      const pad = Math.min(1, (a1 - a0) * 0.1);
      const arc = a1 - a0 >= 359.999
        ? `M0 ${-r}A${r} ${r} 0 1 1 0 ${r}A${r} ${r} 0 1 1 0 ${-r}`
        : (() => {
          const [x0, y0] = polar(r, a0 + pad), [x1, y1] = polar(r, a1 - pad);
          return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${a1 - a0 - 2 * pad > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
        })();
      el("path", { class: "seg-low-bg", d: arc }, seg); // witte onderlaag: zichtbaar op oranje/gele segmenten
      el("path", { class: "seg-low", d: arc }, seg);
    }
    if (st.dry > 0) {
      const [x, y] = polar(r1 - Math.min(7, (r1 - r0) / 2), (a0 + a1) / 2);
      el("circle", { class: "seg-dry", cx: x.toFixed(2), cy: y.toFixed(2), r: 3.3 }, seg);
    }
    seg._d = d;
    return seg;
  }

  // ---------- selectie & rotatie ----------
  locate(id) {
    for (const r of this.rings) {
      const i = r.items.findIndex((f) => f.id === id);
      if (i >= 0) return { ring: r, i };
    }
    return null;
  }

  indexUnderPointer(r) {
    return mod(Math.round(-r.rot / r.step - 0.5), r.n);
  }

  select(id, { animate = true, silent = false } = {}) {
    const hit = this.locate(id);
    if (!hit) return false;
    this.active = hit.ring.idx;
    this.selectedId = id;
    this._rotateTo(hit.ring, hit.i, animate);
    this._renderSelection();
    if (!silent) this.onSelect(hit.ring.items[hit.i]);
    return true;
  }

  clearSelection() {
    this.selectedId = null;
    this._renderSelection();
  }

  step(delta) {
    const r = this.rings[this.active];
    if (!r) return;
    let base = r.items.findIndex((f) => f.id === this.selectedId);
    if (base < 0) base = this.indexUnderPointer(r);
    this.select(r.items[mod(base + delta, r.n)].id);
  }

  _rotateTo(r, i, animate) {
    let target = -(i + 0.5) * r.step;
    // kortste weg vanaf de huidige rotatie
    target += Math.round((r.rot - target) / 360) * 360;
    if (!animate) { this._cancelAnim(); r.rot = target; this._applyRot(r); return; }
    this._animate(r, target);
  }

  _animate(r, target) {
    this._cancelAnim();
    const from = r.rot, t0 = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - t0) / SNAP_MS);
      r.rot = from + (target - from) * easeOut(t);
      this._applyRot(r);
      this.anim = t < 1 ? requestAnimationFrame(tick) : null;
    };
    this.anim = requestAnimationFrame(tick);
  }

  _cancelAnim() {
    if (this.anim) cancelAnimationFrame(this.anim);
    this.anim = null;
  }

  _applyRot(r) {
    r.g.setAttribute("transform", `rotate(${r.rot.toFixed(3)})`);
    if (r.idx === this.active) this.hlLayer.setAttribute("transform", `rotate(${r.rot.toFixed(3)})`);
  }

  _renderSelection() {
    for (const r of this.rings) for (const s of r.segs) {
      s.classList.remove("selected");
      s.removeAttribute("aria-selected");
    }
    const hit = this.selectedId && this.locate(this.selectedId);
    if (!hit) {
      this.hl.setAttribute("d", "");
      this._hub(null);
      return;
    }
    const seg = hit.ring.segs[hit.i];
    seg.classList.add("selected");
    seg.setAttribute("aria-selected", "true");
    this.hl.setAttribute("d", seg._d);
    this.hlLayer.setAttribute("transform", `rotate(${hit.ring.rot.toFixed(3)})`);
    this._hub(hit.ring.items[hit.i]);
  }

  _hub(f) {
    this.hubId.textContent = f ? f.id : "";
    this.hubSub.textContent = f ? f.material : "";
  }

  // ---------- invoer ----------
  _point(e) {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(this.svg.getScreenCTM().inverse());
    return { x: p.x, r: Math.hypot(p.x, p.y), a: (Math.atan2(p.x, -p.y) * 180) / Math.PI };
  }

  _ringAt(radius) {
    return this.rings.find((r) => radius >= r.r0 - RING_GAP / 2 && radius <= r.r1 + RING_GAP / 2);
  }

  _onDown(e) {
    if (!this.rings.length || e.button > 0) return;
    const p = this._point(e);
    const ring = this._ringAt(p.r) || this.rings[this.active];
    if (!ring) return;
    this._cancelAnim();
    this.svg.setPointerCapture(e.pointerId);
    const segEl = e.target.closest && e.target.closest(".seg");
    // Touch: horizontaal vegen draait het wiel (verticaal scrolt de pagina, via touch-action: pan-y).
    // Muis/pen: rond slepen, het wiel volgt de hoek van de cursor.
    const swipe = e.pointerType === "touch";
    this.drag = { id: e.pointerId, ring, lastA: p.a, lastX: p.x, moved: 0, segEl, swipe };
  }

  _onMove(e) {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    const p = this._point(e);
    let delta;
    if (d.swipe) {
      // Booglengte → hoek op de middenstraal van de ring: de bovenkant van het wiel volgt de vinger.
      delta = ((p.x - d.lastX) / ((d.ring.r0 + d.ring.r1) / 2)) * (180 / Math.PI);
    } else {
      delta = p.a - d.lastA;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
    }
    d.lastA = p.a;
    d.lastX = p.x;
    d.moved += Math.abs(delta);
    if (d.moved < DRAG_THRESHOLD_DEG) return;
    d.ring.rot += delta;
    this._applyRot(d.ring);
    // Live meekijken in het midden; selecteren gebeurt pas bij loslaten.
    const under = d.ring.items[this.indexUnderPointer(d.ring)];
    this._hub(under);
    this.onPreview(under);
  }

  _onUp(e, cancelled = false) {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    this.drag = null;
    if (d.moved < DRAG_THRESHOLD_DEG) {
      // Klik: draai het aangeklikte segment naar de pijl.
      if (!cancelled && d.segEl) {
        const r = this.rings[+d.segEl.dataset.ring];
        this.select(r.items[+d.segEl.dataset.i].id);
      }
      return;
    }
    // Sleep: snap naar het dichtstbijzijnde segment en selecteer het.
    const i = this.indexUnderPointer(d.ring);
    this.select(d.ring.items[i].id);
  }

  _onWheel(e) {
    if (!this.rings.length) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    this.wheelAcc += (Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX) * unit;
    // Eén segment per muisklik (deltaY ≈ 100); touchpad-deltas worden opgeteld.
    if (Math.abs(this.wheelAcc) >= WHEEL_STEP_THRESHOLD) {
      this.step(Math.sign(this.wheelAcc));
      this.wheelAcc = 0;
    }
  }
}
