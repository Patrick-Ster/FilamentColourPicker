import { icon } from "./icons.js";
import { euro, leftText } from "./stock.js";
import { lang } from "./i18n.js";
// Bestellijst (Voorraad → Bestellijst, Vandaag, Meer): wat bijna op is plus wat je zelf op de lijst zet,
// met de vorige aankoop en de goedkoopste prijs per kg. Afvinken als besteld; zodra er een nieuwe spool
// bijkomt, verdwijnt het vinkje vanzelf. Kopiëren of delen als tekst, gegroepeerd per winkel.
// API: GET /api/shopping, GET /api/shopping.txt, PUT /api/shopping/{id} {ordered, manual}.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const grams = (n) => `${new Intl.NumberFormat("nl-NL").format(n)} g`;
const day = (iso) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("nl-NL", { day: "numeric", month: "short", year: "numeric" });
const STATE = { empty: "op", low: "bijna op", soon: "binnenkort op", manual: "zelf toegevoegd" };

export class Shopping {
  constructor({ toast, onPick, ballStyle, filaments }) {
    this.toast = toast;
    this.onPick = onPick;
    this.ballStyle = ballStyle;
    this.filaments = filaments;
    this.dialog = document.getElementById("shopping");
    this.dialog.addEventListener("click", (e) => this.click(e));
  }

  async open() {
    if (!this.dialog.open) {
      this.dialog.innerHTML = `<div class="editor"><div class="editor-body"><p class="hint-text">Laden…</p></div></div>`;
      this.dialog.showModal();
    }
    try {
      const r = await fetch("/api/shopping");
      if (!r.ok) throw new Error(`fout ${r.status}`);
      this.items = (await r.json()).items;
    } catch (e) {
      this.dialog.innerHTML = `<div class="editor"><div class="editor-body"><p class="form-error">Bestellijst niet te laden: ${esc(e.message)}</p></div>
        <footer class="editor-foot"><span class="spacer"></span><button type="button" class="btn" data-act="close">Sluiten</button></footer></div>`;
      return;
    }
    this.render();
  }

  // Filament met de hand op de lijst zetten (knop bij Voorraad op de kaart).
  async add(fid) {
    const r = await fetch(`/api/shopping/${encodeURIComponent(fid)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ manual: true }) });
    if (!r.ok) { this.toast(`Niet gelukt (${r.status})`); return; }
    this.toast(`${fid} staat op de bestellijst`, { action: "Bekijken", onAction: () => this.open() });
  }

  row(x) {
    const f = this.filaments().find((y) => y.id === x.filament_id);
    const swatch = f ? this.ballStyle(f) : `background:${x.color_hex}`;
    const status = [
      STATE[x.state],
      x.state !== "empty" && x.remaining != null ? `nog ${grams(x.remaining)}` : null,
      x.days_left != null && x.state !== "empty" ? leftText(x.days_left) : null,
    ].filter(Boolean).join(" · ");
    const last = x.last ? `Vorige keer ${euro(x.last.price)}${x.last.net_weight !== 1000 ? ` voor ${grams(x.last.net_weight)}` : ""}${x.last.shop ? ` bij ${esc(x.last.shop)}` : ""} (${day(x.last.date)})` : "Nog geen prijs bekend";
    const best = x.best ? `Goedkoopst: ${euro(x.best.price_per_kg)}/kg${x.best.shop ? ` bij ${esc(x.best.shop)}` : ""} (${day(x.best.date)})` : "";
    const ordered = Boolean(x.ordered_at);
    return `<li class="shop-item${ordered ? " ordered" : ""}" data-fid="${esc(x.filament_id)}">
      <label class="shop-check" title="${ordered ? "Besteld: verdwijnt als je een nieuwe spool toevoegt" : "Afvinken als besteld"}">
        <input type="checkbox" data-act="ordered"${ordered ? " checked" : ""} aria-label="${esc(x.filament_id)} besteld">
      </label>
      <button type="button" class="shop-main" data-act="pick">
        <span class="swatch" style="${esc(swatch)}"></span>
        <span class="shop-text">
          <span class="shop-name"><span class="rid">${esc(x.filament_id)}</span> ${esc(x.name)}</span>
          <small class="shop-state ${x.state}">${ordered ? `besteld ${day(x.ordered_at)} · ` : ""}${status}</small>
          <small>${last}</small>
          ${best ? `<small class="shop-best">${best}</small>` : ""}
        </span>
      </button>
      ${x.manual ? `<button type="button" class="btn small ghost icon-only" data-act="remove" aria-label="Van de lijst halen" title="Van de lijst halen">${icon("x")}</button>` : ""}
    </li>`;
  }

  render() {
    const items = this.items;
    const todo = items.filter((x) => !x.ordered_at);
    const done = items.filter((x) => x.ordered_at);
    const share = navigator.share || window.FilamentAndroid?.shareText;
    this.dialog.innerHTML = `
      <div class="editor">
        <header class="editor-head">
          <h2>Bestellijst${todo.length ? ` <span class="today-count">${todo.length}</span>` : ""}</h2>
          <button type="button" class="icon-btn" data-act="close" aria-label="Sluiten">${icon("x")}</button>
        </header>
        <div class="editor-body">
          <p class="hint-text">Wat op, bijna op of binnenkort op is, plus wat je zelf toevoegt (kaart → Voorraad → winkelwagentje). Vink af wat je besteld hebt; komt de nieuwe spool binnen, dan verdwijnt hij van de lijst.</p>
          ${items.length ? "" : `<p class="shop-empty">${icon("check")}<span>Niets te bestellen.</span></p>`}
          ${todo.length ? `<ul class="shop-list">${todo.map((x) => this.row(x)).join("")}</ul>` : ""}
          ${done.length ? `<h3 class="shop-sub">Besteld</h3><ul class="shop-list">${done.map((x) => this.row(x)).join("")}</ul>` : ""}
        </div>
        <footer class="editor-foot">
          ${todo.length ? `<button type="button" class="btn" data-act="copy">${icon("copy")}Kopiëren</button>
            ${share ? `<button type="button" class="btn" data-act="share">${icon("share-2")}Delen</button>` : ""}` : ""}
          <span class="spacer"></span>
          <button type="button" class="btn" data-act="close">Sluiten</button>
        </footer>
      </div>`;
  }

  async text() {
    const r = await fetch(`/api/shopping.txt?lang=${lang()}`);
    if (!r.ok) throw new Error(`fout ${r.status}`);
    return r.text();
  }

  async put(fid, body) {
    const r = await fetch(`/api/shopping/${encodeURIComponent(fid)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`fout ${r.status}`);
    this.items = (await r.json()).items;
    this.render();
  }

  async click(e) {
    if (e.target === this.dialog) { this.dialog.close(); return; }
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const fid = el.closest("[data-fid]")?.dataset.fid;
    try {
      switch (el.dataset.act) {
        case "close": this.dialog.close(); break;
        case "pick": this.dialog.close(); this.onPick(fid); break;
        case "ordered": await this.put(fid, { ordered: el.checked }); break;
        case "remove": await this.put(fid, { manual: false }); break;
        case "copy": {
          const t = await this.text();
          await navigator.clipboard.writeText(t);
          this.toast("Bestellijst gekopieerd");
          break;
        }
        case "share": {
          const t = await this.text();
          if (window.FilamentAndroid?.shareText) window.FilamentAndroid.shareText(t);
          else await navigator.share({ title: "Bestellijst", text: t }).catch(() => {});
          break;
        }
      }
    } catch (err) {
      this.toast(err.message === "Write permission denied." ? "Kopiëren lukte niet" : `Niet gelukt: ${err.message}`);
    }
  }
}
