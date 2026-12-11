// Klein uitklapmenu ("⋯") volgens het WAI-ARIA menu-button-patroon.
//
// HTML: een wrapper .menu-wrap met daarin
//   <button data-menu aria-haspopup="menu" aria-expanded="false">…</button>
//   <div class="menu" role="menu" hidden> <button role="menuitem">…</button> … </div>
// Eén keer menus.init() op document-niveau is genoeg: werkt ook voor later toegevoegde HTML.
// Een klik op een menu-item sluit het menu en laat de klik daarna gewoon doorgaan, zodat de
// bestaande handlers (bv. data-sp in de voorraad) het item afhandelen.

let openMenu = null; // { btn, menu }

function items(menu) { return [...menu.querySelectorAll('[role="menuitem"]:not([disabled])')]; }

export function closeMenu({ focus = false } = {}) {
  if (!openMenu) return;
  const { btn, menu } = openMenu;
  openMenu = null;
  menu.hidden = true;
  btn.setAttribute("aria-expanded", "false");
  menu.closest(".menu-wrap")?.classList.remove("open");
  document.querySelectorAll(".menu-host").forEach((h) => h.classList.remove("menu-host"));
  if (focus && btn.isConnected) btn.focus();
}

function open(btn, { focusLast = false } = {}) {
  const menu = btn.parentElement.querySelector('[role="menu"]');
  if (!menu) return;
  closeMenu();
  menu.hidden = false;
  btn.setAttribute("aria-expanded", "true");
  const wrap = menu.closest(".menu-wrap");
  wrap?.classList.add("open");
  // De kaartonderdelen hebben elk een eigen stapelcontext (animatie); het onderdeel met het open
  // menu moet boven de volgende onderdelen liggen, anders valt het menu eronder.
  let host = wrap;
  while (host?.parentElement && !host.parentElement.matches(".card, dialog, body")) host = host.parentElement;
  host?.classList.add("menu-host");
  // Naar boven openklappen als er onder te weinig ruimte is (bv. onderaan het onderblad).
  menu.classList.remove("up");
  const r = menu.getBoundingClientRect();
  // Grens: de onderbalk (telefoon) of de onderkant van de kaart (die knipt af met overflow: hidden).
  const nav = document.querySelector(".bottom-nav")?.getBoundingClientRect().top || innerHeight;
  const box = menu.closest(".card")?.getBoundingClientRect().bottom ?? innerHeight;
  const limit = Math.min(nav, box, innerHeight) - 8;
  if (r.bottom > limit && r.height < btn.getBoundingClientRect().top - (menu.closest(".card")?.getBoundingClientRect().top ?? 0) - 8) menu.classList.add("up");
  openMenu = { btn, menu };
  const list = items(menu);
  (focusLast ? list.at(-1) : list[0])?.focus();
}

export function initMenus(root = document) {
  root.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-menu]");
    if (btn) {
      e.preventDefault();
      if (openMenu?.btn === btn) closeMenu();
      else open(btn);
      return;
    }
    if (openMenu && e.target.closest('[role="menuitem"]')) {
      closeMenu(); // klik gaat door naar de eigen handler
      return;
    }
    if (openMenu && !e.target.closest('[role="menu"]')) closeMenu();
  });
  root.addEventListener("keydown", (e) => {
    const btn = e.target.closest?.("[data-menu]");
    if (btn && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      open(btn, { focusLast: e.key === "ArrowUp" });
      e.preventDefault();
      return;
    }
    if (!openMenu) return;
    const list = items(openMenu.menu);
    const i = list.indexOf(document.activeElement);
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) { list[(i + move + list.length) % list.length]?.focus(); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === "Home") { list[0]?.focus(); e.preventDefault(); }
    else if (e.key === "End") { list.at(-1)?.focus(); e.preventDefault(); }
    else if (e.key === "Escape") { closeMenu({ focus: true }); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === "Tab") closeMenu();
  }, true);
  // Bij scrollen in het onderblad of venstergrootte wijzigen: dicht.
  addEventListener("resize", () => closeMenu());
}
