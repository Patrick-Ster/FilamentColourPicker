// Verbindscherm van de app. Praat via window.FilamentSetup met MainActivity (alleen op deze pagina).
(function () {
  "use strict";
  var app = window.FilamentSetup;
  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  var mode = params.get("mode") || "form";
  var cfg = {};
  try { cfg = JSON.parse(app.config()); } catch (e) {}
  // Engels als dat gekozen is (in de webapp of met de knop onderaan). Nederlands is de brontaal.
  var EN = {
    "Verbinden…": "Connecting…",
    "Even kijken of je server thuis of via internet bereikbaar is.": "Checking whether your server is reachable at home or via the internet.",
    "Bezig met verbinden": "Connecting",
    "Server niet bereikbaar": "Server unreachable",
    "Thuis en via internet kwam er geen antwoord.": "There was no answer at home or via the internet.",
    "Opnieuw proberen": "Try again", "Adressen wijzigen": "Change addresses",
    "Waar staan je filamenten?": "Where are your filaments?",
    "Op deze telefoon": "On this phone",
    "Geen server nodig: filamenten, voorraad, foto's en back-ups staan in de app. Van je server overstappen? Download daar een back-up (Import/export → Back-ups) en zet die zip in de app terug.":
      "No server needed: filaments, stock, photos and backups are stored in the app. Moving from your server? Download a backup there (Import/export → Backups) and restore that zip in the app.",
    "Op deze telefoon bijhouden": "Keep on this phone", "Op deze telefoon blijven": "Stay on this phone",
    "Of: je eigen server": "Or: your own server",
    "De app praat dan met je eigen Filament-wiel-server. Thuis gaat dat direct via het netwerk, onderweg via je externe adres (cloudflared).":
      "The app then talks to your own Filament wheel server. At home directly over the network, on the go via your external address (cloudflared).",
    "Gevonden op dit netwerk": "Found on this network", "Zoeken…": "Searching…",
    "Thuisadres": "Home address", "Het adres in je eigen netwerk. Zonder poort neemt de app 8090.": "The address in your own network. Without a port the app uses 8090.",
    "Extern adres": "External address", "PUBLIC_URL of je cloudflared-adres. Onderweg log je daar één keer in.": "PUBLIC_URL or your cloudflared address. On the go you log in there once.",
    "Met server verbinden": "Connect to server", "Annuleren": "Cancel", "Controleren…": "Checking…",
    "Niets gevonden. Draait de server op een andere poort, of zit je niet op je thuiswifi? Vul het adres dan hieronder in.":
      "Nothing found. Does the server run on another port, or are you not on your home Wi-Fi? Then fill in the address below.",
    "Vul minstens één adres in.": "Fill in at least one address.",
    "Het thuisadres is geen geldig adres.": "The home address is not a valid address.",
    "Het externe adres is geen geldig adres.": "The external address is not a valid address.",
    "Geen van de adressen antwoordt. Thuis werkt het thuisadres alleen op je eigen wifi.": "None of the addresses answers. The home address only works on your own Wi-Fi.",
    "Bereikbaar": "Reachable", "Niet bereikbaar": "Unreachable", "Laatst verbonden met": "Last connected to",
    "Opslag · Filament-wiel": "Storage · Filament wheel"
  };
  var en = cfg.lang === "en";
  var T = function (t) { return en && EN[t] ? EN[t] : t; };
  if (en) {
    document.documentElement.lang = "en";
    document.title = T(document.title);
    var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (var n = w.nextNode(); n; n = w.nextNode()) { var k = n.nodeValue.trim(); if (EN[k]) n.nodeValue = n.nodeValue.replace(k, EN[k]); }
    document.querySelectorAll("[aria-label]").forEach(function (el) { el.setAttribute("aria-label", T(el.getAttribute("aria-label"))); });
  }
  if (cfg.app) $("version").textContent = (en ? "Filament wheel app " : "Filament-wiel app ") + cfg.app;
  // Taalknop onderaan: geldt voor de hele app.
  if (app.setLang) {
    var sw = document.createElement("button");
    sw.type = "button"; sw.className = "lang-switch"; sw.id = "lang-switch";
    sw.textContent = en ? "Nederlands" : "English";
    sw.addEventListener("click", function () { app.setLang(en ? "nl" : "en"); });
    $("version").after(sw);
  }

  var pending = {}, nextId = 1;
  function call(fn, arg) {
    var id = nextId++;
    return new Promise(function (resolve) {
      pending[id] = resolve;
      arg === undefined ? app[fn](id) : app[fn](id, arg);
    });
  }
  window.__setupTested = function (id, result) { var r = pending[id]; delete pending[id]; if (r) r(result); };
  window.__setupFound = window.__setupTested;

  function show(which) {
    ["connecting", "offline", "form-view"].forEach(function (s) { $(s).hidden = s !== which; });
  }

  if (mode === "connecting") {
    show("connecting");
    if (cfg.last) $("connecting-text").textContent = T("Laatst verbonden met") + " " + cfg.last + ".";
    return;
  }
  if (mode === "offline") {
    show("offline");
    $("offline-why").textContent = params.get("error") || "";
    $("retry").addEventListener("click", function () { $("retry").disabled = true; app.retry(); });
    $("edit").addEventListener("click", function () { location.replace("index.html?mode=form"); });
    return;
  }

  show("form-view");
  $("use-local").addEventListener("click", function () { $("use-local").disabled = true; app.useLocal(); });
  if (cfg.useLocal) $("use-local").textContent = T("Op deze telefoon blijven");
  $("local").value = cfg.local || "";
  $("remote").value = cfg.remote || "";
  if (app.hasConfig()) {
    $("cancel").hidden = false;
    $("cancel").addEventListener("click", function () { app.retry(); });
  }
  if (params.get("error")) $("form-error").textContent = params.get("error");

  function setResult(el, h) {
    el.className = "result " + (h.ok ? "ok" : "bad");
    el.textContent = h.ok ? T("Bereikbaar") + " · Filament-wiel " + (h.version || "") : h.error || T("Niet bereikbaar");
  }

  // Servers in het eigen wifi-netwerk zoeken (poort 8090).
  call("discover").then(function (list) {
    var box = $("found");
    if (!list || !list.length) {
      box.innerHTML = '<p class="muted">' + T("Niets gevonden. Draait de server op een andere poort, of zit je niet op je thuiswifi? Vul het adres dan hieronder in.") + '</p>';
      return;
    }
    box.innerHTML = "";
    list.forEach(function (h) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "server";
      b.innerHTML = '<span class="dot" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span><span><b></b><small></small></span>';
      b.querySelector("b").textContent = "Filament-wiel " + (h.version || "");
      b.querySelector("small").textContent = h.url.replace(/^https?:\/\//, "");
      b.addEventListener("click", function () {
        $("local").value = h.url;
        setResult($("local-result"), h);
        $("remote").focus();
      });
      box.appendChild(b);
    });
  });

  $("form").addEventListener("submit", function (e) {
    e.preventDefault();
    $("form-error").textContent = "";
    var local = $("local").value.trim(), remote = $("remote").value.trim();
    if (!local && !remote) { $("form-error").textContent = T("Vul minstens één adres in."); return; }
    var nl = local ? app.normalize(local) : "", nr = remote ? app.normalize(remote) : "";
    if (local && !nl) { $("form-error").textContent = T("Het thuisadres is geen geldig adres."); return; }
    if (remote && !nr) { $("form-error").textContent = T("Het externe adres is geen geldig adres."); return; }
    $("save").disabled = true;
    $("save").textContent = T("Controleren…");
    var checks = [];
    if (nl) checks.push(call("test", nl).then(function (h) { setResult($("local-result"), h); return h; }));
    if (nr) checks.push(call("test", nr).then(function (h) { setResult($("remote-result"), h); return h; }));
    Promise.all(checks).then(function (results) {
      $("save").disabled = false;
      $("save").textContent = T("Met server verbinden");
      if (!results.some(function (h) { return h.ok; })) {
        $("form-error").textContent = T("Geen van de adressen antwoordt. Thuis werkt het thuisadres alleen op je eigen wifi.");
        return;
      }
      // Een adres dat nu niet antwoordt (bv. thuis terwijl je onderweg bent) mag gewoon bewaard worden.
      app.save(nl, nr);
    });
  });
})();
