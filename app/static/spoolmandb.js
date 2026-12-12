// Filamentdatabase: compacte kopie van SpoolmanDB (github.com/Donkie/SpoolmanDB, MIT), gebouwd met
// scripts/spoolmandb.py naar /static/spoolmandb.json. Wordt pas geladen bij het eerste gebruik
// (~70 kB gezipt) en daarna in het geheugen gehouden. Zoeken gebeurt hier, niet op de server: zo werkt
// het ook in de app zonder server.

const version = document.querySelector('meta[name="asset-version"]')?.content;
const URL_ = `/static/spoolmandb.json${version ? `?v=${version}` : ""}`;

// Gangbare kleurnamen (Engels in de database) ↔ Nederlands. Zoeken op "rood" vindt "Red".
const NL = {
  black: "Zwart", white: "Wit", red: "Rood", blue: "Blauw", green: "Groen", yellow: "Geel", orange: "Oranje",
  grey: "Grijs", gray: "Grijs", purple: "Paars", pink: "Roze", brown: "Bruin", silver: "Zilver", gold: "Goud",
  transparent: "Transparant", clear: "Transparant", beige: "Beige", violet: "Violet", cyan: "Cyaan",
  "light blue": "Lichtblauw", "dark blue": "Donkerblauw", "light grey": "Lichtgrijs", "light gray": "Lichtgrijs",
  "dark grey": "Donkergrijs", "dark gray": "Donkergrijs", "dark green": "Donkergroen", "light green": "Lichtgroen",
  "sky blue": "Hemelsblauw", navy: "Marineblauw", "navy blue": "Marineblauw", bronze: "Brons", copper: "Koper",
  natural: "Naturel", "glow in the dark": "Glow-in-the-dark",
};
const EN = {};
for (const [en, nl] of Object.entries(NL)) {
  const k = nl.toLowerCase();
  if (!EN[k]) EN[k] = en;
}
const words = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[\s/,()-]+/).filter(Boolean);

let loading = null;
let db = null;

export function loadDb() {
  if (!loading) {
    loading = fetch(URL_).then((r) => {
      if (!r.ok) throw new Error(`database niet te laden (${r.status})`);
      return r.json();
    }).then((d) => {
      db = d;
      d.hay = d.items.map((it) => words(`${d.brands[it[0]]} ${d.materials[it[1]]} ${it[2]}`).join(" "));
      return d;
    }).catch((e) => { loading = null; throw e; });
  }
  return loading;
}

function entry(d, it) {
  const [b, m, name, hex, nozzle, bed, net, empty, finish, extra] = it;
  return {
    brand: d.brands[b], material: d.materials[m], name, hex: `#${hex}`,
    nozzle_temp: nozzle || null, bed_temp: bed || null, net_weight: net || null, tare_weight: empty || null,
    finish: finish || null, extra_colors: (extra || []).map((h) => `#${h}`),
  };
}

// Kleurnaam in het Nederlands als het een gangbare kleur is ("Red" → "Rood", "Basic Red" → "Basic Rood";
// "Silk Black Gold" blijft zoals het is).
export function colorNameNl(name) {
  const exact = NL[name.toLowerCase()];
  if (exact) return exact;
  // Laatste één of twee woorden vertalen (productlijn ervoor blijft staan).
  const parts = name.split(" ");
  for (const n of [2, 1]) {
    if (parts.length <= n) continue;
    const tail = parts.slice(-n).join(" ").toLowerCase();
    const head = parts.slice(0, -n);
    // "Silk Black Gold": niet half vertalen als er ervoor nog een kleur staat.
    if (NL[tail] && !head.some((w) => NL[w.toLowerCase()])) return `${head.join(" ")} ${NL[tail]}`;
  }
  return name;
}

// Zoeken op merk, materiaal en kleur, in willekeurige volgorde ("pla+ esun rood"). Elke zoekterm moet
// het begin van een woord zijn (Nederlandse kleurnamen worden ook in het Engels gezocht).
export async function search(q, limit = 8) {
  const d = await loadDb();
  const terms = words(q);
  if (!terms.length) return [];
  const alts = terms.map((t) => [t, EN[t]].filter(Boolean));
  const out = [];
  for (let i = 0; i < d.items.length && out.length < 400; i++) {
    const hay = ` ${d.hay[i]}`;
    if (alts.every((a) => a.some((t) => hay.includes(` ${t}`)))) out.push(i);
  }
  // Exacte woorden eerst, dan korte namen (de "gewone" kleur boven varianten).
  const score = (i) => {
    const w = d.hay[i].split(" ");
    return alts.reduce((s, a) => s + (a.some((t) => w.includes(t)) ? 2 : 0), 0) - w.length / 100;
  };
  out.sort((a, b) => score(b) - score(a));
  return out.slice(0, limit).map((i) => entry(d, d.items[i]));
}

// Gewicht van een lege spool en netto gewicht voor een merk (liefst hetzelfde materiaal):
// de meest voorkomende waarde. null als het merk niet bekend is.
export async function spoolFor(brand, material) {
  if (!brand) return null;
  const d = await loadDb().catch(() => null);
  if (!d) return null;
  const b = d.brands.findIndex((x) => x.toLowerCase() === brand.trim().toLowerCase());
  if (b < 0) return null;
  const m = d.materials.indexOf((material || "").trim().toUpperCase());
  const pick = (rows) => {
    const count = new Map();
    for (const it of rows) if (it[7]) count.set(`${it[7]}|${it[6]}`, (count.get(`${it[7]}|${it[6]}`) || 0) + 1);
    const best = [...count.entries()].sort((x, y) => y[1] - x[1])[0];
    if (!best) return null;
    const [tare, net] = best[0].split("|").map(Number);
    return { brand: d.brands[b], tare_weight: tare, net_weight: net || null };
  };
  const ofBrand = d.items.filter((it) => it[0] === b);
  return (m >= 0 && pick(ofBrand.filter((it) => it[1] === m))) || pick(ofBrand);
}

export const dbInfo = () => (db ? { colors: db.items.length, brands: db.brands.length, commit: db.commit } : null);
