// Verbindscherm van de app. Praat via window.FilamentSetup met MainActivity (alleen op deze pagina).
(function () {
  "use strict";
  var app = window.FilamentSetup;
  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  var mode = params.get("mode") || "form";
  var cfg = {};
  try { cfg = JSON.parse(app.config()); } catch (e) {}
  if (cfg.app) $("version").textContent = "Filament-wiel app " + cfg.app;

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
    if (cfg.last) $("connecting-text").textContent = "Laatst verbonden met " + cfg.last + ".";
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
  if (cfg.useLocal) $("use-local").textContent = "Op deze telefoon blijven";
  $("local").value = cfg.local || "";
  $("remote").value = cfg.remote || "";
  if (app.hasConfig()) {
    $("cancel").hidden = false;
    $("cancel").addEventListener("click", function () { app.retry(); });
  }
  if (params.get("error")) $("form-error").textContent = params.get("error");

  function setResult(el, h) {
    el.className = "result " + (h.ok ? "ok" : "bad");
    el.textContent = h.ok ? "Bereikbaar · Filament-wiel " + (h.version || "") : h.error || "Niet bereikbaar";
  }

  // Servers in het eigen wifi-netwerk zoeken (poort 8090).
  call("discover").then(function (list) {
    var box = $("found");
    if (!list || !list.length) {
      box.innerHTML = '<p class="muted">Niets gevonden. Draait de server op een andere poort, of zit je niet op je thuiswifi? Vul het adres dan hieronder in.</p>';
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
    if (!local && !remote) { $("form-error").textContent = "Vul minstens één adres in."; return; }
    var nl = local ? app.normalize(local) : "", nr = remote ? app.normalize(remote) : "";
    if (local && !nl) { $("form-error").textContent = "Het thuisadres is geen geldig adres."; return; }
    if (remote && !nr) { $("form-error").textContent = "Het externe adres is geen geldig adres."; return; }
    $("save").disabled = true;
    $("save").textContent = "Controleren…";
    var checks = [];
    if (nl) checks.push(call("test", nl).then(function (h) { setResult($("local-result"), h); return h; }));
    if (nr) checks.push(call("test", nr).then(function (h) { setResult($("remote-result"), h); return h; }));
    Promise.all(checks).then(function (results) {
      $("save").disabled = false;
      $("save").textContent = "Met server verbinden";
      if (!results.some(function (h) { return h.ok; })) {
        $("form-error").textContent = "Geen van de adressen antwoordt. Thuis werkt het thuisadres alleen op je eigen wifi.";
        return;
      }
      // Een adres dat nu niet antwoordt (bv. thuis terwijl je onderweg bent) mag gewoon bewaard worden.
      app.save(nl, nr);
    });
  });
})();
