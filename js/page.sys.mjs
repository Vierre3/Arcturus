/* What Arcturus does inside web pages. Loaded once for all windows. */

import { ScreenshotsUtils } from "moz-src:///browser/components/screenshots/ScreenshotsUtils.sys.mjs";

let calls = 0;

/** Runs a function in the page of a tab and gives back what it returns. */
export function runInPage({ messageManager }, run, ...args) {
  const name = `Arcturus:Page${++calls}`;
  const script = `{
    let result = null;
    try {
      result = (${run})(this, ...${JSON.stringify(args)}) ?? null;
    } finally {
      sendAsyncMessage("${name}", result);
    }
  }`;
  return new Promise((resolve) => {
    messageManager.addMessageListener(name, function done({ data }) {
      messageManager.removeMessageListener(name, done);
      resolve(data);
    });
    messageManager.loadFrameScript(
      `data:,${encodeURIComponent(script)}`,
      false,
    );
  });
}

/* ------------------ Link addresses that stay on screen ------------------ */

/**
 * Runs in every tab. Firefox shows the address of a focused link as if the
 * mouse were on it, and sites such as GitHub focus a link again after you close
 * what it opened. Only keep it for the mouse and the keyboard.
 */
function clearFocusedLink(frame) {
  const chrome = frame.docShell.treeOwner
    .QueryInterface(Ci.nsIInterfaceRequestor)
    .getInterface(Ci.nsIWebBrowserChrome);
  frame.addEventListener(
    "focus",
    ({ composedTarget: link }) => {
      if (link.matches?.(":any-link:not(:hover, :focus-visible)"))
        chrome.setLinkStatus("");
    },
    true,
  );
}
Services.mm.loadFrameScript(
  `data:,${encodeURIComponent(`(${clearFocusedLink})(this)`)}`,
  true,
);

/* ------------------ Is the music playing or still loading? ------------------ */

/**
 * Runs in every tab: tells the media player when what is playing has to load,
 * after a skip or a jump, and when it is back. Only the page knows it: the
 * browser says "playing" all along.
 */
function followMedia(frame) {
  let current = null;
  let loading = false;
  let previewed = false;
  frame.arcturusMusic = {
    // YouTube's previews under the mouse take the title and the buttons of
    // paused music, for good.
    isCovered: () =>
      previewed && !!current && !Cu.isDeadWrapper(current) && current.paused,
    play: () => current.play(),
    pause: () => current.pause(),
    seekTo: (time) => (current.currentTime = time),
  };
  const onMedia = ({ type, target }) => {
    // Left over from the page before.
    if (current && Cu.isDeadWrapper(current)) current = null;
    // Silent videos, such as previews under the mouse, are not the music.
    // The next song can also start in another video, once this one has stopped.
    const next =
      type === "play" && !target.muted && target !== current && current?.paused;
    if (next || (type === "playing" && !target.muted)) current = target;
    if (type === "play") previewed = target.muted && target !== current;
    if (target !== current) return;
    const skipped = next || type === "emptied";
    const now =
      skipped || target.seeking || target.readyState < (target.paused ? 1 : 3);
    if (now === loading && !skipped) return;
    loading = now;
    frame.sendAsyncMessage("Arcturus:Media", { loading, skipped });
  };
  for (const type of [
    "emptied",
    "play",
    "playing",
    "seeked",
    "seeking",
    "waiting",
  ])
    frame.addEventListener(type, onMedia, true);
}
Services.mm.loadFrameScript(
  `data:,${encodeURIComponent(`(${followMedia})(this)`)}`,
  true,
);

/**
 * Runs in every tab, on macOS. Firefox takes the picture out of the system's
 * player whenever a site sets its song again, as YouTube does, and only puts
 * back one with another address. Skip the repeats and change the address.
 */
function keepPicture(frame) {
  frame.addEventListener("DOMWindowCreated", ({ target }) => {
    const window = target.defaultView;
    if (!window.location.protocol.startsWith("http")) return;
    let last;
    const set = (song) => {
      const { title, artist, album, artwork } = song ?? {};
      const now = JSON.stringify([title, artist, album, artwork]);
      if (now === last) return;
      last = now;
      if (song)
        song.artwork = artwork.map((image) => ({
          ...image,
          src: `${image.src}#${Date.now()}`,
        }));
      window.navigator.mediaSession.metadata = song;
    };
    window.MediaSession.prototype.wrappedJSObject.__defineSetter__(
      "metadata",
      Cu.exportFunction(set, window),
    );
  });
}
if (Services.appinfo.OS === "Darwin")
  Services.mm.loadFrameScript(
    `data:,${encodeURIComponent(`(${keepPicture})(this)`)}`,
    true,
  );

/**
 * Runs in the page: which of the next and previous buttons its player has. They
 * sit beside a play button, unlike those of a gallery or a list of pages.
 * Presses the one asked for, and announces those missing from the browser's.
 */
export function skipButtons({ content }, press, missing = []) {
  const { document } = content;
  const clickable = ":is(button, a, [role=button], [tabindex])";
  const names = ["aria-label", "title", "data-testid", "id", "class"];
  const find = (root, word) =>
    [...root.querySelectorAll(`${clickable}, ${clickable} *`)].filter(
      (element) =>
        names.some((name) => word.test(element.getAttribute(name))) &&
        !element.closest(":disabled, [aria-disabled=true]"),
    );
  const play = /(?<![a-z])(play|pause)(?!er|list)|(Play|Pause)(?!er|list)/;
  const besidePlay = (button) => {
    let box = button.parentElement;
    for (let i = 0; i < 4 && box && box !== document.body; i++) {
      if (/carousel|gallery|slide|swiper/i.test(box.getAttribute("class")))
        return false;
      if (find(box, play).length) return true;
      box = box.parentElement;
    }
    return false;
  };
  // YouTube hides its button on some videos, but it still works: only prefer
  // one that shows. Take the innermost element, where some sites wait for the
  // click.
  const pick = (word) => {
    const buttons = find(document, word).filter(besidePlay);
    const first = buttons.find((button) => button.checkVisibility()) ?? buttons[0];
    return buttons.findLast((button) => first.contains(button));
  };
  const buttons = {
    nexttrack: pick(/(?<![a-z])next(?!js)|Next/),
    previoustrack: pick(/(?<![a-z])prev(?!iew)|Prev(?!iew)/),
  };
  // An icon cannot be clicked, only what holds it.
  buttons[press]?.closest(":not(svg, svg *)").click();
  for (const key of missing)
    if (buttons[key])
      content.navigator.mediaSession.setActionHandler(key, () =>
        skipButtons({ content }, key),
      );
  return {
    nexttrack: !!buttons.nexttrack,
    previoustrack: !!buttons.previoustrack,
  };
}

/* ------------------ Screenshots cut to the element's shape ------------------ */

/**
 * Runs in the page: the radii of the selected area's corners, or null when all
 * are square. Each follows the outermost box drawn in that corner, which can be
 * the element itself or, for a group of cards, the first or last card.
 */
function findCorners({ content }, region) {
  const { document, scrollX, scrollY } = content;

  const near = (a, b) => Math.abs(a - b) <= 1;
  const pixels = (value, side) =>
    value.endsWith("%")
      ? (parseFloat(value) / 100) * side
      : parseFloat(value) || 0;
  const corners = [
    ["TopLeft", "left", "top"],
    ["TopRight", "right", "top"],
    ["BottomRight", "right", "bottom"],
    ["BottomLeft", "left", "bottom"],
  ];
  const radii = [];
  const look = (root) => {
    for (const element of root.querySelectorAll("*")) {
      const box = element.getBoundingClientRect();
      const left = box.left + scrollX;
      const top = box.top + scrollY;
      const right = left + box.width;
      const bottom = top + box.height;
      // This runs for the whole page as the mouse moves: most stop here.
      if (
        (near(left, region.left) || near(right, region.right)) &&
        (near(top, region.top) || near(bottom, region.bottom)) &&
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      ) {
        const sides = { left, top, right, bottom };
        const touched = corners.map(
          ([, x, y], i) =>
            !radii[i] && near(sides[x], region[x]) && near(sides[y], region[y]),
        );
        const style = content.getComputedStyle(element);
        const paints =
          style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
          style.backgroundImage !== "none" ||
          style.borderTopStyle !== "none" ||
          element.matches("img, video, canvas, iframe");
        const clips = style.overflowX !== "visible";
        const inside =
          box.width <= region.right - region.left + 2 &&
          box.height <= region.bottom - region.top + 2;
        const own = corners.map(([corner]) => {
          const [x, y = x] = style[`border${corner}Radius`].split(" ");
          return { x: pixels(x, box.width), y: pixels(y, box.height) };
        });
        // Radii too big for the box shrink together, as the browser draws them.
        const [a, b, c, d] = own;
        const shrink = Math.min(
          1,
          box.width / Math.max(a.x + b.x, c.x + d.x),
          box.height / Math.max(b.y + c.y, a.y + d.y),
        );
        own.forEach(({ x, y }, i) => {
          if (!touched[i]) return;
          // A square corner counts only if it is drawn by the selection itself.
          if (x && y ? paints || clips : paints && inside)
            radii[i] = { x: x * shrink, y: y * shrink };
        });
      }
      if (element.openOrClosedShadowRoot) look(element.openOrClosedShadowRoot);
    }
  };
  look(document);

  const found = corners.map((_, i) => radii[i] ?? { x: 0, y: 0 });
  return found.some(({ x }) => x) ? found : null;
}

/** Runs in the page: adds a style sheet to the screenshot tool. */
function styleTool({ content }, css) {
  const { overlay } = content.windowGlobalChild.getActor("ScreenshotsComponent");
  const { adoptedStyleSheets } = overlay.content.root;
  if (adoptedStyleSheets.length) return;
  const sheet = new content.CSSStyleSheet();
  sheet.replaceSync(css);
  adoptedStyleSheets.push(sheet);
}

/** The look of the tool, with the current glass, corners and light or dark. */
async function toolStyle({ documentGlobal: window }) {
  const file = await fetch(
    "chrome://sine/content/arcturus/arcturus/content/screenshot-tool.css",
  );
  const css = await file.text();
  const style = window.getComputedStyle(window.document.documentElement);
  const values = [...new Set(css.match(/--arcturus-[\w-]+/g))].map(
    (name) => `${name}: ${style.getPropertyValue(name)};`,
  );
  return `:host { ${values.join(" ")} } ${css}`;
}

/**
 * Runs in the page: gives the outlines of the screenshot tool, while hovering
 * and once selected, the corners that the picture will have.
 */
function matchOutlines({ content }) {
  const { overlay } = content.windowGlobalChild.getActor("ScreenshotsComponent");
  const round = (outline, { dimensions }) => {
    const radii = findCorners({ content }, dimensions);
    const list = (axis) => radii.map((radius) => `${radius[axis]}px`).join(" ");
    outline.style.borderRadius = radii ? `${list("x")} / ${list("y")}` : "0";
    // Moves each corner's handle from the corner of the box onto the curve.
    radii?.forEach(({ x, y }, i) => {
      const [right, down] = [[1, 1], [-1, 1], [-1, -1], [1, -1]][i];
      outline.style.setProperty(
        `--corner-${i}`,
        `${x * right * 0.29}px ${y * down * 0.29}px`,
      );
    });
  };
  // The page keeps its overlay from one screenshot to the next.
  delete overlay.drawHoverElementRegion;
  delete overlay.drawSelectionContainer;
  const { drawHoverElementRegion, drawSelectionContainer } = overlay;
  overlay.drawHoverElementRegion = function () {
    drawHoverElementRegion.call(this);
    round(this.hoverElementContainer, this.hoverElementRegion);
  };
  overlay.drawSelectionContainer = function () {
    drawSelectionContainer.call(this);
    if (this.state === "selected") round(this.highlightEl, this.selectionRegion);
  };
}

const { createCanvas, setPerBrowserState } = ScreenshotsUtils;

ScreenshotsUtils.createCanvas = async function (region, browser) {
  const { left, top, right, bottom } = region;
  const radii = await runInPage(browser, findCorners, region);
  const canvas = await createCanvas.call(this, region, browser);
  if (radii) {
    const scale = region.devicePixelRatio;
    const context = canvas.getContext("2d");
    context.globalCompositeOperation = "destination-in";
    context.beginPath();
    context.roundRect(
      (left - region.left) * scale,
      (top - region.top) * scale,
      (right - left) * scale,
      (bottom - top) * scale,
      radii.map(({ x, y }) => ({ x: x * scale, y: y * scale })),
    );
    context.fill();
  }
  return canvas;
};

// "crosshairs" is the tool's first state, before anything is selected.
ScreenshotsUtils.setPerBrowserState = function (browser, state) {
  setPerBrowserState.call(this, browser, state);
  if (state.overlayState !== "crosshairs") return;
  runInPage(browser, `(page) => { ${findCorners} (${matchOutlines})(page); }`);
  toolStyle(browser).then((css) => runInPage(browser, styleTool, css));
};
