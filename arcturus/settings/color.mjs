/* Color helpers for the settings page. Kept apart from settings.js so
 * scripts/check-properties.mjs can test them outside a browser. */

/** Any CSS color to { hex, alpha }, using the canvas color parser. */
export function parseColor(ctx, value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith("#") &&
    !/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)
  )
    return null;
  // The canvas keeps its last color when a value does not parse, so an
  // invalid value reads back as whichever color was set before it.
  const read = (before) => {
    ctx.fillStyle = before;
    ctx.fillStyle = trimmed;
    return ctx.fillStyle;
  };
  const parsed = read("#000000");
  if (parsed !== read("#ffffff")) return null;
  return splitColor(parsed);
}

/** Canvas serialises colors as #rrggbb or rgba(r, g, b, a). */
function splitColor(serialised) {
  if (/^#[0-9a-f]{6}$/i.test(serialised))
    return { hex: serialised.toLowerCase(), alpha: 1 };
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(
    serialised,
  );
  if (!m) return null;
  const hex = `#${m
    .slice(1, 4)
    .map((n) => Number(n).toString(16).padStart(2, "0"))
    .join("")}`;
  return { hex, alpha: m[4] === undefined ? 1 : Number(m[4]) };
}

export function formatColor(hex, alpha) {
  const a = Math.min(1, Math.max(0, Number(alpha)));
  if (Number.isNaN(a) || a >= 1) return hex;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${Math.min(0.999, Number(a.toFixed(3)))})`;
}

/** #rrggbb to hue (0 to 360), saturation and brightness (0 to 1). */
export function hexToHsv(hex) {
  const [r, g, b] = [1, 3, 5].map(
    (i) => parseInt(hex.slice(i, i + 2), 16) / 255,
  );
  const v = Math.max(r, g, b);
  const range = v - Math.min(r, g, b);
  let h = 0;
  if (range) {
    if (v === r) h = ((g - b) / range + 6) % 6;
    else if (v === g) h = (b - r) / range + 2;
    else h = (r - g) / range + 4;
  }
  return { h: h * 60, s: v && range / v, v };
}

export function hsvToHex({ h, s, v }) {
  const channel = (n) => {
    const k = (n + h / 60) % 6;
    const value = v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
}
