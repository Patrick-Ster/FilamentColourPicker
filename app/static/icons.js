// Iconen uit /static/icons.svg (Lucide). Het adres krijgt het versienummer van de app mee
// (<meta name="asset-version">, gezet door de server), zodat browser en Cloudflare na een update
// nooit een oude sprite zonder nieuwe iconen gebruiken.
const version = document.querySelector('meta[name="asset-version"]')?.content;
export const ICONS = `/static/icons.svg${version ? `?v=${version}` : ""}`;
export const icon = (name) => `<svg class="i" aria-hidden="true"><use href="${ICONS}#i-${name}"/></svg>`;
