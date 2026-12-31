/* Arcturus settings page, from Nebula Nova. Rows are built from preferences.json, the same
 * manifest Sine's dialog and the core script read. Rows that depend on another
 * setting are hidden by arcturus/content/settings-visibility.css, which both
 * this page and Sine's dialog use. preview.css draws the small window beside
 * them. Opened by ArcturusSettingsPageModule. */

import { clockTime, greeting } from "../../js/clock.sys.mjs";
import { formatColor, hexToHsv, hsvToHex, parseColor } from "./color.mjs";

const { prefs, startup, appinfo } = Services;
const $ = (selector) => document.querySelector(selector);
const load = (path) => fetch(path).then((response) => response.json());
const canvas = document.createElement("canvas").getContext("2d");
const OS = { WINNT: "windows", Darwin: "macos", Linux: "linux" }[appinfo.OS];

const fields = new Map(); // property -> { entry, update }
const validators = new Map(); // property -> whether a text value is usable
let fonts; // names of the installed fonts

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name in node && name !== "list") node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

/* ---------------------------- Preferences ---------------------------- */

const KIND = { boolean: "Bool", number: "Int", string: "String" };
const kindOf = (entry) => KIND[typeof entry.defaultValue];

function read(entry) {
  // A pref saved with another type throws; show the default, as the core does.
  try {
    return prefs[`get${kindOf(entry)}Pref`](entry.property, entry.defaultValue);
  } catch {
    return entry.defaultValue;
  }
}

function write(entry, value) {
  if (value === read(entry)) return;
  // A pref saved with another type rejects the write until it is cleared.
  try {
    prefs[`set${kindOf(entry)}Pref`](entry.property, value);
  } catch {
    prefs.clearUserPref(entry.property);
    prefs[`set${kindOf(entry)}Pref`](entry.property, value);
  }
  play(PLAYS[entry.property]);
}

const isModified = (entry) =>
  prefs.prefHasUserValue(entry.property) && read(entry) !== entry.defaultValue;

/* ------------------------------- Preview ------------------------------ */

const preview = $("#preview");
const previewTabs = [...preview.querySelectorAll(".tab:not(.label)")];
// The pages of the made-up web: landscape, video, tab title, icon and its color.
const VIEWS = [
  ["dusk", "The last hour of light", "Moontube", "media-play", "#f04438"],
  ["night", "Under clear skies", "Tonight's sky", "selectable/star", "#3730a3"],
  ["lake", "Around the lake", "Ridge trails", "selectable/image", "#22a06b"],
  ["dawn", "Sunset over the ridge", "Slow bread", "selectable/cafe", "#d97706"],
  ["meadow", "Up the high meadow", "Color palette", "selectable/code", "#8b5cf6"],
  ["bay", "Along the cold bay", "Weekend map", "selectable/location", "#22b860"],
  ["rose", "Through the hills", "Playlist", "selectable/music", "#ec4899"],
  ["snow", "First snow", "Inbox", "selectable/mail", "#3b82f6"],
];
const art = (name) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add(name);
  svg
    .appendChild(document.createElementNS(svg.namespaceURI, "use"))
    .setAttribute("href", "#hills");
  return svg;
};
const iconURL = (name) =>
  `url("${name.includes(":") ? name : `chrome://browser/skin/zen-icons/${name}.svg`}")`;

// The button Zen shows on a hovered tab: close, or unload when pinned.
for (const tab of previewTabs)
  if (tab.matches(".tabs *"))
    tab.append(
      el(
        "span",
        { className: "close" },
        el("i", { "data-icon": tab.matches(".pinned") ? "unpin" : "close" }),
      ),
    );

for (const node of preview.querySelectorAll("[data-icon]")) {
  if (node.localName === "i") node.classList.add("icon");
  node.style.setProperty("--icon", iconURL(node.dataset.icon));
}
preview.querySelector(".site").append(
  ...Array.from({ length: 9 }, (_, index) => {
    const [name, title] = VIEWS[index % VIEWS.length];
    return el(
      "div",
      {},
      art(name),
      el("h4", {}, title),
      el("p", {}, `Slow Roads · ${9 + index * 4}K views`),
    );
  }),
);
const PLAYS = {
  "arcturus-tab-switch-animation": "switch",
  "arcturus-tab-loading-animation": "loading",
  "arcturus-urlbar-animation": "urlbar",
  "arcturus-default-sound-style": "sound",
  "arcturus-bookmarks-autohide": "urlbar",
  "zen.view.grey-out-inactive-windows": "inactive",
  "arcturus-essentials-border": "essential",
  "var-arcturus-essentials-border-width": "essential",
  "zen.theme.essentials-favicon-bg": "essential",
  "arcturus-active-tab-glow": "tab",
  "arcturus-active-tab-glow-style": "tab",
  "arcturus-active-tab-glow-still": "tab",
  "var-arcturus-active-tab-glow-color": "tab",
  "var-arcturus-active-tab-glow-color-2": "tab",
  "var-arcturus-active-tab-glow-color-3": "tab",
  "arcturus-glow-gradient": "hover",
  "arcturus-hover-glow-style": "hover",
  "arcturus-hover-glow-still": "hover",
  "var-arcturus-glow-color-1": "hover",
  "var-arcturus-glow-color-2": "hover",
  "var-arcturus-glow-color-3": "hover",
  "var-arcturus-tabs-hover-light": "hover",
  "var-arcturus-tabs-hover-dark": "hover",
};

let playTimer;
/** Shows, for a moment, something the preview does not show at rest. */
function play(name) {
  if (!name) return;
  // These show on the selected tab, so select one they apply to.
  if (name === "essential" || name === "tab")
    return preview
      .querySelector(name === "tab" ? ".tabs > .tab" : ".essentials .tab")
      .click();
  clearTimeout(playTimer);
  if (name === "switch") {
    // Start over, even while the last run is still going.
    delete preview.dataset.play;
    preview.getBoundingClientRect();
  }
  preview.dataset.play = name;
  const hovered = previewTabs.find(
    (tab) => !tab.matches(".essentials *, .pinned, .selected"),
  );
  for (const tab of previewTabs)
    tab.classList.toggle("hovered", name === "hover" && tab === hovered);
  playTimer = setTimeout(
    () => {
      delete preview.dataset.play;
      hovered.classList.remove("hovered");
    },
    ["hover", "sound", "inactive"].includes(name) ? 2500 : 1100,
  );
}

previewTabs.forEach((tab, index) =>
  tab.addEventListener("click", () => {
    if (tab.matches(".selected")) return;
    for (const other of previewTabs)
      other.classList.toggle("selected", other === tab);
    preview.style.setProperty("--tab", (index + 2) % previewTabs.length);
    play("switch");
  }),
);
preview.querySelector(".bar").addEventListener("click", () => play("urlbar"));

/** Shows the parts that go with a settings page. */
function scene(page) {
  preview.dataset.page = page;
  for (const part of preview.querySelectorAll("[data-for]"))
    part.hidden = !part.dataset.for.split(", ").includes(page);
  preview.querySelector(".sidebar .bar p").textContent =
    page === "Empty page" ? "Search with Google" : "moontube.example";
}

/** Fills in what CSS can't read from the settings: texts and numbers. */
function draw() {
  const value = (name) => read(fields.get(name).entry);

  const now = new Date();
  $("#preview-time").textContent = value("arcturus-empty-time")
    ? clockTime(value("arcturus-empty-time-format"), now)
    : "";
  $("#preview-greeting").textContent = value("arcturus-empty-text")
    ? greeting(now)
    : "";
  // An example: the real weather is only fetched on the empty page.
  $("#preview-weather").hidden =
    !value("arcturus-empty-location") && !value("arcturus-empty-city").trim();
  $("#preview-weather span").textContent = value("arcturus-empty-unit")
    ? "64°, partly cloudy. High 70°, low 54°"
    : "18°, partly cloudy. High 21°, low 12°";

  const tabs = value("arcturus-switcher-tabs");
  preview.querySelector(".switcher").replaceChildren(
    ...Array.from({ length: tabs }, (_, index) => {
      const [name, , title, glyph, color] = VIEWS[index % VIEWS.length];
      const style = `--icon: ${iconURL(glyph)}; --c: ${color}`;
      return el("div", {}, art(name), el("b", { style }), el("p", {}, title));
    }),
  );
  preview.style.setProperty(
    "--switcher",
    Math.min((tabs / 10) * (value("arcturus-switcher-size") / 100), 1),
  );
  preview.style.setProperty(
    "--switcher-title",
    value("arcturus-switcher-title-size") / 100,
  );

  for (const tab of preview.querySelectorAll("[data-keep]")) {
    const { keep } = tab.dataset;
    tab.classList.toggle(
      "unused",
      value("arcturus-sweep-enabled") &&
        !(keep && value(`arcturus-sweep-keep-${keep}`)),
    );
  }
  preview.style.setProperty("--skip", `"${value("arcturus-pip-skip")}"`);
}

// The scene is drawn 800px wide and scaled to the room the page gives it.
new ResizeObserver(([{ contentRect }]) =>
  preview.style.setProperty("--scale", contentRect.width / 800),
).observe(preview);

/* ------------------------------ Controls ------------------------------ */

function toggle(entry, id) {
  const input = el("input", { type: "checkbox", role: "switch", id });
  input.addEventListener("change", () => write(entry, input.checked));
  return { nodes: [input], sync: (value) => (input.checked = value) };
}

// Windows lists Segoe UI Variable by optical size only.
const hasFont = (name) => fonts.has(name) || fonts.has(`${name} Text`);

function dropdown(entry, id) {
  // A font that is not installed silently falls back, so say so up front.
  const missing = ({ label, value }) =>
    entry.property === "arcturus-ui-font" &&
    !["browser", "system-ui"].includes(value) &&
    !hasFont(label);
  const select = el(
    "select",
    { id },
    ...entry.options.map((option) =>
      el(
        "option",
        { value: option.value },
        option.label + (missing(option) ? " (not installed)" : ""),
      ),
    ),
  );
  select.addEventListener("change", () =>
    write(entry, entry.options[select.selectedIndex].value),
  );
  return { nodes: [select], sync: (value) => (select.value = String(value)) };
}

/** A short list of choices, all in view. */
function choices(entry, id) {
  const swatches = [
    "arcturus-glass-preset",
    "arcturus-glow-gradient",
    "arcturus-active-tab-glow",
  ];
  const inputs = entry.options.map(({ value }, index) =>
    el("input", {
      type: "radio",
      name: entry.property,
      value,
      id: index ? `${id}-${index}` : id,
    }),
  );
  const group = el(
    "div",
    {
      className: "choices",
      role: "radiogroup",
      "aria-labelledby": `${id}-name`,
    },
    ...entry.options.map(({ label }, index) =>
      el(
        "label",
        {},
        inputs[index],
        ...(swatches.includes(entry.property)
          ? [el("span", { className: "swatch" })]
          : []),
        label,
      ),
    ),
  );
  inputs.forEach((input, index) => {
    input.addEventListener("change", () =>
      write(entry, entry.options[index].value),
    );
  });
  return {
    nodes: [group],
    sync: (value) =>
      inputs.forEach((input, index) => {
        input.checked = entry.options[index].value === value;
      }),
  };
}

/** A text field that saves valid values only and says why it refused one. */
function textField(entry, id, { normalise = (v) => v, valid, hint }) {
  validators.set(entry.property, valid);
  const input = el("input", {
    type: "text",
    id,
    spellcheck: false,
    placeholder: entry.placeholder ?? "",
  });
  input.addEventListener("change", () => {
    const value = normalise(input.value.trim()) || entry.defaultValue;
    const ok = valid(value);
    input.setCustomValidity(ok ? "" : hint);
    input.reportValidity();
    if (!ok) return;
    write(entry, value);
    input.value = value;
  });
  input.addEventListener("input", () => input.setCustomValidity(""));
  return input;
}

/** Shows a saved value, unless the person is typing in the field. */
function fill(field, value) {
  if (document.activeElement !== field) field.value = value;
}

function size(entry, id) {
  const { min, max, unit, step = 1 } = entry;
  const amount = (value) =>
    new RegExp(`^(-?\\d*\\.?\\d+)${unit}$`).exec(value)?.[1];
  const slider = el("input", {
    type: "range",
    min,
    max,
    step,
    "aria-label": entry.label,
  });
  const text = textField(entry, id, {
    normalise: (value) => (/^-?\d*\.?\d+$/.test(value) ? value + unit : value),
    valid: (value) => amount(value) >= min && amount(value) <= max,
    hint: `Enter a size from ${min}${unit} to ${max}${unit}`,
  });
  slider.addEventListener("input", () => {
    text.value = slider.value + unit;
    text.setCustomValidity("");
    write(entry, text.value);
  });
  return {
    nodes: [slider, text],
    sync(value) {
      fill(text, value);
      slider.value = amount(value) ?? amount(entry.defaultValue);
    },
  };
}

/** A whole number, with a slider and its unit. */
function number(entry, id) {
  const { min, max, step = 1, suffix } = entry;
  const attributes = { min, max, step };
  const slider = el("input", {
    type: "range",
    ...attributes,
    "aria-label": entry.label,
  });
  const field = el("input", { type: "number", id, ...attributes, step: 1 });
  slider.addEventListener("input", () => {
    field.value = slider.value;
    write(entry, slider.valueAsNumber);
  });
  field.addEventListener("change", () => {
    const value = field.valueAsNumber;
    field.valueAsNumber = Number.isNaN(value)
      ? entry.defaultValue
      : clamp(Math.round(value), min, max);
    write(entry, field.valueAsNumber);
  });
  validators.set(entry.property, (value) => value >= min && value <= max);
  return {
    nodes: [slider, field, el("span", { className: "suffix" }, suffix)],
    sync(value) {
      fill(field, value);
      slider.value = value;
    },
  };
}

/** Any text, such as a list of sites. */
function freeText(entry, id) {
  const text = textField(entry, id, { valid: () => true });
  return {
    nodes: [text],
    sync(value) {
      fill(text, value);
    },
  };
}

/* One picker for every color, opened beside the swatch that was pressed. The
 * browser's own is the system dialog, which opens in the window's corner. */
const picker = $("#picker");
const pickerArea = $("#picker-area");
const [pickerHue, pickerAlpha] = picker.querySelectorAll("input");
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
let picked; // { swatch, pick, h, s, v } while the picker is open

function paintPicker() {
  const { h, s, v } = picked;
  const { style } = picker;
  style.setProperty("--hue", h);
  style.setProperty("--x", `${s * 100}%`);
  style.setProperty("--y", `${(1 - v) * 100}%`);
  style.setProperty("--solid", hsvToHex(picked));
  pickerArea.setAttribute("aria-valuenow", Math.round(s * 100));
  pickerArea.setAttribute(
    "aria-valuetext",
    `Saturation ${Math.round(s * 100)}%, brightness ${Math.round(v * 100)}%`,
  );
}

function pickColor(change) {
  Object.assign(picked, change);
  paintPicker();
  picked.pick(formatColor(hsvToHex(picked), pickerAlpha.value / 100));
}

/** Under the swatch, or above it when there is more room, always in view. */
function placePicker() {
  const at = picked.swatch.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = picker;
  const { clientWidth, clientHeight } = document.documentElement;
  const below = at.bottom + 8;
  const top =
    below + height + 8 > clientHeight && at.top > clientHeight - at.bottom
      ? at.top - height - 8
      : below;
  picker.style.top = `${clamp(top, 8, Math.max(8, clientHeight - height - 8))}px`;
  picker.style.left = `${clamp(at.left - 14, 8, Math.max(8, clientWidth - width - 8))}px`;
}

function openPicker(swatch, value, pick) {
  if (picker.matches(":popover-open")) picker.hidePopover();
  const { hex, alpha } = parseColor(canvas, value) ?? {
    hex: "#808080",
    alpha: 1,
  };
  picked = { swatch, pick, ...hexToHsv(hex) };
  pickerHue.value = picked.h;
  pickerAlpha.value = Math.round(alpha * 100);
  paintPicker();
  picker.showPopover({ source: swatch });
  placePicker();
  pickerArea.focus({ preventScroll: true });
}

function pickFromArea(event) {
  const box = pickerArea.getBoundingClientRect();
  pickColor({
    s: clamp((event.clientX - box.left) / box.width, 0, 1),
    v: 1 - clamp((event.clientY - box.top) / box.height, 0, 1),
  });
}
pickerArea.addEventListener("pointerdown", (event) => {
  if (event.button) return;
  pickerArea.setPointerCapture(event.pointerId);
  pickFromArea(event);
});
pickerArea.addEventListener("pointermove", (event) => {
  if (pickerArea.hasPointerCapture(event.pointerId)) pickFromArea(event);
});
pickerArea.addEventListener("keydown", (event) => {
  const [s, v] =
    {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, 1],
      ArrowDown: [0, -1],
    }[event.key] ?? [];
  if (s === undefined) return;
  event.preventDefault();
  const step = event.shiftKey ? 0.1 : 0.01;
  pickColor({
    s: clamp(picked.s + s * step, 0, 1),
    v: clamp(picked.v + v * step, 0, 1),
  });
});
pickerHue.addEventListener("input", () => pickColor({ h: +pickerHue.value }));
pickerAlpha.addEventListener("input", () => pickColor({}));
for (const type of ["scroll", "resize"])
  window.addEventListener(
    type,
    () => picker.matches(":popover-open") && placePicker(),
    { passive: true },
  );

function color(entry, id) {
  const swatch = el("button", {
    type: "button",
    className: "well",
    "aria-haspopup": "dialog",
    "aria-label": `${entry.label}: pick a color`,
  });
  const text = textField(entry, id, {
    valid: (value) => CSS.supports("color", value),
    hint: "Enter a color such as #4f8cff or rgba(0, 0, 0, 0.4)",
  });
  // Pressing the swatch closes its open picker before the click arrives.
  let closing = false;
  swatch.addEventListener("pointerdown", () => {
    closing = picker.matches(":popover-open") && picked.swatch === swatch;
  });
  swatch.addEventListener("click", () => {
    if (closing) picker.hidePopover();
    else
      openPicker(swatch, read(entry), (value) => {
        text.value = value;
        text.setCustomValidity("");
        write(entry, value);
      });
    closing = false;
  });
  return {
    nodes: [swatch, text],
    sync(value) {
      fill(text, value);
      swatch.style.setProperty("--color", value);
    },
  };
}

/** A font name, with the installed fonts offered as suggestions. */
const fontName = (entry, id) => {
  const text = textField(entry, id, {
    // Names such as 0xProto are only valid CSS in quotes.
    normalise: (value) =>
      fonts.has(value) && !CSS.supports("font-family", value)
        ? `"${value}"`
        : value,
    valid: (value) => !value || CSS.supports("font-family", value),
    hint: "Enter the name of a font installed on this computer",
  });
  text.setAttribute("list", "fonts");
  return {
    nodes: [
      text,
      el(
        "datalist",
        { id: "fonts" },
        ...[...fonts].map((name) => el("option", { value: name })),
      ),
    ],
    sync(value) {
      fill(text, value);
    },
  };
};

function control(entry, id) {
  if (entry.type === "checkbox") return toggle(entry, id);
  if (entry.type === "dropdown")
    return entry.property.startsWith("arcturus-ui-font")
      ? dropdown(entry, id)
      : choices(entry, id);
  if (entry.value === "number") return number(entry, id);
  if (entry.text) return freeText(entry, id);
  if (entry.unit) return size(entry, id);
  if (CSS.supports("color", entry.defaultValue)) return color(entry, id);
  return fontName(entry, id);
}

/* -------------------------------- Rows -------------------------------- */

const icon = (name) =>
  el("i", { className: "icon", style: `--icon: ${iconURL(name)}` });

const domId = (name) => name.replaceAll(".", "-");

function row(entry, label = entry.label) {
  const id = domId(entry.property);
  const { nodes, sync } = control(entry, `${id}-input`);
  const verb = entry.defaultValue === "" ? "Clear" : "Reset";
  const reset = el(
    "button",
    {
      type: "button",
      className: "reset",
      title: "Reset to default",
      "aria-label": `${verb} ${entry.label}`,
    },
    verb,
  );
  reset.addEventListener("click", () => {
    // A focused control keeps what is being typed, so take focus off it.
    document.activeElement.blur();
    prefs.clearUserPref(entry.property);
    update();
    if (listsChanged)
      requestAnimationFrame(() => listChanged(shownChanges() > 0));
  });
  // A group of choices is named as a whole; each choice has its own label.
  const grouped = nodes[0].matches(".choices");
  const node = el(
    "div",
    { id, className: "row", title: entry.property },
    grouped
      ? el("span", { className: "name", id: `${id}-input-name` }, label)
      : el("label", { className: "name", htmlFor: `${id}-input` }, label),
    el("div", { className: `control ${entry.type}` }, reset, ...nodes),
  );
  const update = () => {
    sync(read(entry));
    // Sine sets these for the browser window; the preview needs them here.
    if (entry.property.startsWith("var-"))
      document.documentElement.style.setProperty(
        `--${entry.property}`,
        read(entry),
      );
    // The field shows the saved value again, so an earlier refusal is moot.
    if (!nodes.includes(document.activeElement))
      node.querySelector(`#${id}-input`).setCustomValidity("");
    reset.classList.toggle("shown", isModified(entry));
  };
  fields.set(entry.property, { entry, update });
  update();
  return node;
}

/** Whether a setting's row shows, apart from the search: its parent can be off. */
function applies({ property }) {
  const node = document.getElementById(domId(property));
  const { hidden } = node;
  node.hidden = false;
  const { display } = getComputedStyle(node);
  node.hidden = hidden;
  return display !== "none";
}

const modified = () =>
  [...fields.values()].map(({ entry }) => entry).filter(isModified);
const shownChanges = () => modified().filter(applies).length;

function count() {
  const changed = shownChanges();
  $("#changed").textContent = listsChanged
    ? "Back to all settings"
    : changed === 0
      ? "Everything is at its default."
      : `Show ${changed} changed setting${changed === 1 ? "" : "s"}`;
  $("#changed").disabled = !changed && !listsChanged;
  $("#reset-all").disabled = $("#export").disabled = !modified().length;
}

let listsChanged = false;

/** Lists the changed settings of every page, as search results. */
function listChanged(on) {
  listsChanged = on;
  search();
  count();
}

const NAV_ICONS = {
  Appearance: "palette",
  "Tabs and sidebar": "sidebar",
  "Address bar": "search-glass",
  "Tab switcher": "duplicate-tab",
  "Unused tabs": "trash",
  "Window and toolbar": "window",
  "Media and video": "video",
  "Empty page": "home",
};
const plain = (label) => label.replace(/^\P{L}+/u, "");

/** Turns the flat manifest into groups > cards > rows. */
function build(entries) {
  let group, card;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.disabledOn?.includes(OS)) continue;
    if (entry.type === "text" && !entry.id) {
      const name = plain(entry.label);
      const glyph = NAV_ICONS[name];
      group = el(
        "section",
        { className: "group", "data-page": name },
        el("h2", {}, icon(glyph), name),
      );
      card = null;
      $("#groups").append(group);
      const button = el(
        "button",
        { type: "button" },
        icon(glyph),
        name,
      );
      const target = group;
      button.addEventListener("click", () => show(target, button));
      $("#nav").append(button);
      if ($("#nav").children.length === 1) show(group, button);
    } else if (entry.type === "separator") {
      card = el(
        "section",
        { className: "card" },
        el("h3", {}, plain(entry.label)),
      );
      group.append(card);
    } else if (entry.type === "text") {
      (card ?? $("#groups")).append(
        el("p", { id: entry.id, className: "note" }, entry.label),
      );
    } else if (entry.property.endsWith("-light")) {
      const dark = entries[++i];
      card.append(
        el(
          "div",
          { className: "pair" },
          el(
            "span",
            { className: "name" },
            entry.label.replace(/ in light mode$/, ""),
          ),
          el("div", {}, row(entry, "Light"), row(dark, "Dark")),
        ),
      );
    } else card.append(row(entry));
  }
}

function show(group, button) {
  for (const other of $("#groups").querySelectorAll(".group"))
    other.classList.toggle("current", other === group);
  $("#search").value = "";
  listChanged(false);
  for (const other of $("#nav").children)
    other.setAttribute("aria-pressed", other === button);
}

function search() {
  const query = $("#search").value.trim().toLowerCase();
  const filtered = !!query || listsChanged;
  document.body.classList.toggle("searching", filtered);
  if (!filtered) scene($(".group.current").dataset.page);
  const matches = (node) => {
    if (listsChanged) return !!node.querySelector(".reset.shown");
    const copy = node.cloneNode(true);
    // Every row has one, often hidden.
    for (const reset of copy.querySelectorAll(".reset")) reset.remove();
    return copy.textContent.toLowerCase().includes(query);
  };
  // Rows are measured below, and nothing inside a hidden card has a size.
  for (const node of document.querySelectorAll(".group, .card"))
    node.hidden = false;
  let found = false;
  for (const card of document.querySelectorAll(".card")) {
    const page = card.parentElement.querySelector("h2").textContent;
    const whole =
      !listsChanged &&
      (matches(card.querySelector("h3")) || page.toLowerCase().startsWith(query));
    let any = false;
    for (const item of card.querySelectorAll(":scope > .row, .pair, .note")) {
      item.hidden = !(whole || matches(item));
      // Rows hidden by a dependency do not count as results.
      any ||= item.getClientRects().length > 0;
    }
    card.hidden = filtered && !any;
    found ||= any;
  }
  for (const group of document.querySelectorAll(".group"))
    group.hidden = filtered && !group.querySelector(".card:not([hidden])");
  $("#empty").hidden = !filtered || found;
  scrollTo(0, 0);
}

/* ----------------------- Export, import and reset ----------------------- */

let toastTimer;
function toast(message, action, run) {
  const [text, button] = $("#toast").children;
  text.textContent = message;
  button.hidden = !action;
  button.textContent = action ?? "";
  button.onclick = run ?? null;
  $("#toast").classList.add("shown");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => $("#toast").classList.remove("shown"),
    action ? 12000 : 4000,
  );
}

function exportSettings() {
  const saved = {};
  for (const entry of modified()) saved[entry.property] = read(entry);
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(saved, null, 2)], { type: "application/json" }),
  );
  el("a", { href: url, download: "arcturus-settings.json" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function importSettings(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {}
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    toast("That file isn't an Arcturus settings file.");
    return;
  }
  const usable = Object.entries(data).filter(([name, value]) => {
    const entry = fields.get(name)?.entry;
    return (
      entry &&
      typeof value === typeof entry.defaultValue &&
      (!entry.options || entry.options.some((o) => o.value === value)) &&
      (validators.get(name)?.(value) ?? true)
    );
  });
  const skipped = Object.keys(data).length - usable.length;
  toast(
    `Settings imported: ${usable.length}.` +
      (skipped ? ` Skipped, not usable here: ${skipped}.` : ""),
  );
  for (const [name, value] of usable) write(fields.get(name).entry, value);
}

function resetAll() {
  toast("All settings are back to their defaults.");
  for (const name of fields.keys()) prefs.clearUserPref(name);
  for (const { update } of fields.values()) update();
  if (listsChanged) listChanged(false);
}

/* -------------------------------- Start -------------------------------- */

const [entries, theme, installed] = await Promise.all([
  load("../../preferences.json"),
  load("../../theme.json"),
  Cc["@mozilla.org/gfx/fontenumerator;1"]
    .createInstance(Ci.nsIFontEnumerator)
    .EnumerateAllFontsAsync(),
]);
fonts = new Set(installed);
$("#version").textContent = theme.version;
build(entries);
draw();
count();

// Settings can also change in about:config or another window.
const observer = {
  observe(_subject, _topic, name) {
    const { entry, update } = fields.get(name);
    update();
    if (entry.restart)
      toast("Restart Zen to apply this change.", "Restart now", () =>
        startup.quit(startup.eAttemptQuit | startup.eRestart),
      );
    // Colors and sizes reach the preview as CSS variables.
    if (!name.startsWith("var-")) draw();
    // Once the rows that depend on this setting have come or gone.
    requestAnimationFrame(count);
  },
};
for (const name of fields.keys()) prefs.addObserver(name, observer);

// An update can change the defaults while this page is open. The core saves them
// here once it has set them.
const SAVED = "arcturus-saved-defaults";
async function takeDefaults() {
  for (const { property, defaultValue } of await load("../../preferences.json")) {
    const field = fields.get(property);
    if (!field) continue;
    field.entry.defaultValue = defaultValue;
    field.update();
  }
  count();
}
prefs.addObserver(SAVED, takeDefaults);
addEventListener("unload", () => {
  for (const name of fields.keys()) prefs.removeObserver(name, observer);
  prefs.removeObserver(SAVED, takeDefaults);
});

$("#search").addEventListener("input", () => {
  if (listsChanged) listChanged(false);
  else search();
});
$("#changed").addEventListener("click", () => {
  $("#search").value = "";
  listChanged(!listsChanged);
});
// Search results come from every page: show the one a setting is from. On a
// Mac, a click does not focus every control.
for (const type of ["focusin", "click"])
  $("#groups").addEventListener(type, ({ target }) => {
    const group = target.closest(".group");
    if (group) scene(group.dataset.page);
  });
$("#export").addEventListener("click", exportSettings);
$("#import").addEventListener("click", () => $("#import-file").click());
$("#import-file").addEventListener("change", ({ target }) => {
  if (target.files[0]) importSettings(target.files[0]);
  target.value = "";
});
$("#reset-all").addEventListener("click", () => $("#confirm").showModal());
$("#confirm").addEventListener("close", ({ target }) => {
  if (target.returnValue === "reset") resetAll();
  target.returnValue = "";
});

// The logo and the "Zen color" choices show the color of the window the page
// is in. It may have changed whenever the page is back in use.
function takeWindowColor() {
  const outside = window.browsingContext.topChromeWindow;
  if (!outside) return;
  const color = outside
    .getComputedStyle(outside.document.documentElement)
    .getPropertyValue("--zen-primary-color");
  if (color) document.documentElement.style.setProperty("--window-color", color);
}
takeWindowColor();
window.addEventListener("focus", takeWindowColor);
document.addEventListener("visibilitychange", takeWindowColor);
