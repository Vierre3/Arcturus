// ==UserScript==
// @name           Arcturus
// @description    Nebula Nova 4.3.0 by ItsTatsuya, modified: see CHANGELOG.md
// @author         ItsTatsuya
// @version        1.0.0
// @include        main
// @grant          none
// ==/UserScript==

(function () {
  "use strict";

  // An update that needs a restart: the running version stays until then.
  if (window.Arcturus?.needsRestart) return;
  if (window.Arcturus) {
    try {
      window.Arcturus.destroy();
    } catch {}
  }

  const { runInPage, skipButtons } = ChromeUtils.importESModule(
    "chrome://sine/content/arcturus/js/page.sys.mjs",
  );
  const { clockTime, greeting } = ChromeUtils.importESModule(
    "chrome://sine/content/arcturus/js/clock.sys.mjs",
  );
  const { ON_SITE, SITE_SEARCH, ZenSiteSearch, domainOf } = ChromeUtils.importESModule(
    "chrome://sine/content/arcturus/js/sites.sys.mjs",
  );

  window.Arcturus = {
    _modules: [],
    _stop: new AbortController(),

    logger: {
      _prefix: "[Arcturus]",
      log(msg) {
        console.log(`${this._prefix} ${msg}`);
      },
      warn(msg) {
        console.warn(`${this._prefix} ${msg}`);
      },
      error(msg) {
        console.error(`${this._prefix} ${msg}`);
      },
    },

    /** Reads a setting; its default comes from preferences.json. */
    getPref(name) {
      const { prefs } = Services;
      const type = { 32: "String", 64: "Int", 128: "Bool" }[
        prefs.getPrefType(name)
      ];
      return prefs[`get${type}Pref`](name);
    },

    /** For listeners: removes them when Arcturus stops, as for an update. */
    get signal() {
      return this._stop.signal;
    },

    /** Runs a callback when Arcturus stops, to put Zen back as it was. */
    onStop(callback) {
      this.signal.addEventListener("abort", callback);
    },

    /** Runs a callback whenever one of the settings changes, and also now. */
    watch(names, callback, { now = true } = {}) {
      const observer = { observe: () => callback() };
      for (const name of names) Services.prefs.addObserver(name, observer);
      this.onStop(() => {
        for (const name of names) Services.prefs.removeObserver(name, observer);
      });
      if (now) callback();
    },

    runOnLoad(callback) {
      if (document.readyState === "loading")
        document.addEventListener("DOMContentLoaded", callback, {
          once: true,
          signal: this.signal,
        });
      else callback();
    },

    register(ModuleClass) {
      const { name } = ModuleClass;
      try {
        this._modules.push(Object.assign(new ModuleClass(), { _name: name }));
      } catch (err) {
        this.logger.error(`Module "${name}" failed to construct:\n${err}`);
      }
    },

    init() {
      this.logger.log("⏳ Initializing core...");
      this.runOnLoad(() => {
        // Settled once every module has started.
        this.started = Promise.all(
          this._modules.map(async (module) => {
            try {
              await module.init();
            } catch (err) {
              this.logger.error(
                `Module "${module._name}" failed to init:\n${err}`,
              );
            }
          }),
        );
      });
      window.addEventListener("unload", () => this.destroy(), {
        once: true,
        signal: this.signal,
      });
    },

    destroy() {
      this._stop.abort();
      this._modules.forEach((m) => {
        try {
          m.destroy?.();
        } catch (err) {
          this.logger.error(`Module "${m._name}" failed to destroy:\n${err}`);
        }
      });
      this.logger.log("🧹 All modules destroyed.");
      if (window.Arcturus === this) delete window.Arcturus;
    },
  };

  // Settled once every setting has its default.
  Arcturus.ready = new Promise((resolve) => {
    Arcturus._setReady = resolve;
  });

  const sheets = Cc["@mozilla.org/content/style-sheet-service;1"].getService(
    Ci.nsIStyleSheetService,
  );
  const MODS = PathUtils.join(
    Services.dirsvc.get("UChrm", Ci.nsIFile).path,
    "sine-mods",
  );
  const MODS_FILE = PathUtils.join(MODS, "mods.json");

  const iconCanvas = new OffscreenCanvas(32, 32).getContext("2d", {
    willReadFrequently: true,
  });
  /** The pixels (r, g, b, a…) of an icon drawn at a size, 32 at most. */
  function iconPixels(icon, size) {
    iconCanvas.clearRect(0, 0, size, size);
    iconCanvas.drawImage(icon, 0, 0, size, size);
    return iconCanvas.getImageData(0, 0, size, size).data;
  }

  // ========== ArcturusPolyfillModule ==========
  class ArcturusPolyfillModule {
    constructor() {
      this.root = document.documentElement;
      this._iconSites = new WeakMap(); // tab → the site its icon color is from
      this._configVariablesSheet = null;
      this._configSyncTimer = null;
      this._destroyed = false;
    }

    async init() {
      // Supply Arcturus's own defaults before Sine's settings are opened.
      await this.ensureRuntimePrefs();
      if (this._destroyed) return;
      this.registerPageSheet("better-pdf.css");
      Arcturus.watch(["arcturus-pip-button-position"], () => {
        this.syncConfigVariables();
        this.registerPageSheet(
          "video-button.css",
          Arcturus.getPref("arcturus-pip-button-position") !== 0,
        );
      });
      // Zen no longer notifies observers registered on a name prefix such as
      // "var-arcturus-", so watch each text setting by its full name.
      Arcturus.watch(
        [
          "arcturus-ui-font-custom",
          "arcturus-glass-preset",
          ...this._configPrefs
            .map((entry) => entry.property)
            .filter((name) => name.startsWith("var-arcturus-")),
        ],
        () => {
          // Text fields write on every keystroke; restyle once they settle.
          clearTimeout(this._configSyncTimer);
          this._configSyncTimer = setTimeout(
            () => this.syncConfigVariables(),
            150,
          );
        },
        { now: false },
      );

      Arcturus.watch(["arcturus-active-tab-glow"], () =>
        this.updateIconColor(gBrowser.selectedTab),
      );
      Arcturus.watch(["arcturus-tab-loading-animation"], () =>
        this.updateLoadingState(),
      );
      const { signal } = Arcturus;
      for (const type of ["TabSelect", "TabAttrModified"])
        gBrowser.tabContainer.addEventListener(
          type,
          (event) => {
            this.updateIconColor(event.target);
            this.updateLoadingState(event);
          },
          { signal },
        );
      gBrowser.tabContainer.addEventListener(
        "TabHoverStart",
        ({ target }) => this.updateIconColor(target),
        { signal },
      );
      gBrowser.tabContainer.addEventListener(
        "load",
        ({ target }) => {
          if (target.matches(".tab-icon-image"))
            this.updateIconColor(target.closest(".tabbrowser-tab"));
        },
        { capture: true, signal },
      );

      Arcturus.logger.log("✅ [Polyfill] Detection active.");
    }

    /** Mirrors the selected tab's busy state for the tab loading animation. */
    updateLoadingState(e) {
      if (
        e?.type === "TabAttrModified" &&
        (e.target !== gBrowser.selectedTab ||
          !e.detail?.changed?.includes("busy"))
      )
        return;
      this.root.toggleAttribute(
        "arcturus-page-loading",
        Arcturus.getPref("arcturus-tab-loading-animation") !== 0 &&
          gBrowser.selectedTab.hasAttribute("busy"),
      );
    }

    /** Read the same manifest used by Cosine Mods; never replace saved choices. */
    async ensureRuntimePrefs() {
      try {
        const folder = PathUtils.join(MODS, "arcturus");
        const config = await IOUtils.readJSON(
          PathUtils.join(folder, "preferences.json"),
        );
        const { lastModified } = await IOUtils.stat(folder);
        if (this._destroyed) return;
        this._configPrefs = config.filter((entry) => entry.property);
        const { prefs } = Services;
        const defaults = prefs.getDefaultBranch("");
        // Minus the width of the arrow in arcturus/modules/swipe-arrow.css, so
        // that it starts outside the page.
        defaults.setIntPref("browser.swipe.navigation-icon-start-position", -70);
        // The row with the site's own search would also hold Firefox's quick
        // actions, which Zen has in its own list. No search is this long.
        defaults.setIntPref("browser.urlbar.quickactions.minimumSearchString", 50);
        // Firefox leaves the sound icon on a tab for 3 seconds after a pause.
        // This is the shortest it allows, so loops do not make it flicker.
        defaults.setIntPref("browser.tabs.delayHidingAudioPlayingIconMS", 300);
        // An update that changes a default must not change anyone's settings:
        // whoever had the old default keeps it as their own choice.
        const SAVED = "arcturus-saved-defaults";
        // Versions up to 1.8.4 saved nothing. They cleaned up tabs and showed
        // the weather by default.
        // A new install arrives while the browser is already running.
        const updated =
          lastModified < Services.startup.getStartupInfo().process ||
          prefs.getPrefType("arcturus-sweep-enabled");
        const before = JSON.parse(
          prefs.getStringPref(
            SAVED,
            updated ? '{"sweep-enabled":true,"empty-location":true}' : "{}",
          ),
        );
        const now = {};
        const set = (branch, name, value) => {
          if (typeof value === "boolean") branch.setBoolPref(name, value);
          else if (typeof value === "number") branch.setIntPref(name, value);
          else if (typeof value === "string") branch.setStringPref(name, value);
        };
        for (const { property, defaultValue, setDefault } of this._configPrefs) {
          // Firefox and Zen own the other options; keep their native defaults,
          // unless the manifest asks for its own.
          if (!/^(?:var-)?arcturus-/.test(property) && !setDefault) continue;
          try {
            set(defaults, property, defaultValue);
            // Short names: Firefox warns about values over 4 KB. Versions up to
            // 1.9.0 saved the whole name.
            const name = property.replace("arcturus-", "");
            now[name] = defaultValue;
            const old = before[name] ?? before[property] ?? defaultValue;
            if (old !== defaultValue && !prefs.prefHasUserValue(property))
              set(prefs, property, old);
          } catch (err) {
            Arcturus.logger.warn(
              `[Config] Could not set default for ${property}: ${err}`,
            );
          }
        }
        prefs.setStringPref(SAVED, JSON.stringify(now));
      } catch (err) {
        Arcturus.logger.warn(
          `[Config] Could not load preference defaults: ${err}`,
        );
      } finally {
        Arcturus._setReady();
      }
    }

    /** Validate editable CSS values without overwriting the user's saved input. */
    configCssValue(entry) {
      let value = entry.defaultValue;
      try {
        value = Services.prefs.getStringPref(
          entry.property,
          entry.defaultValue,
        );
      } catch {}
      value = String(value ?? "").trim();
      let property = "color";
      let candidate = value;
      if (entry.property === "arcturus-ui-font-custom") property = "font-family";
      else if (entry.property.endsWith("glass-blur")) {
        property = "backdrop-filter";
        candidate = `blur(${value})`;
      } else if (entry.property.endsWith("glass-saturation")) {
        property = "backdrop-filter";
        candidate = `saturate(${value})`;
      } else if (entry.property.endsWith("border-radius"))
        property = "border-radius";
      else if (entry.property.endsWith("essentials-width")) property = "width";
      else if (entry.property.endsWith("workspace-grayscale")) {
        property = "filter";
        candidate = `grayscale(${value})`;
      } else if (entry.unit) {
        // A length that may be negative; translate rejects keywords like auto.
        property = "translate";
        candidate = `0 ${value}`;
      }
      if (
        value &&
        this._selfContained(value) &&
        CSS.supports(property, candidate)
      )
        return value;
      return entry.property === "arcturus-ui-font-custom"
        ? "system-ui"
        : entry.defaultValue;
    }

    /** The checked CSS value of the first setting whose name ends like this. */
    cssValueOf(suffix) {
      return this.configCssValue(
        this._configPrefs.find((entry) => entry.property.endsWith(suffix)),
      );
    }

    /**
     * CSS.supports() accepts a value that ends inside a comment, string or
     * function, because the parser closes them at the end of input. Pasted
     * into the shared sheet, such a value swallows every later declaration.
     */
    _selfContained(value) {
      if (/\/\*|\\|[\x00-\x1f]/.test(value)) return false;
      let quote = null;
      const stack = [];
      for (const char of value) {
        if (quote) {
          if (char === quote) quote = null;
        } else if (char === '"' || char === "'") quote = char;
        else if (char === "(" || char === "[") stack.push(char);
        else if (char === ")" && stack.pop() !== "(") return false;
        else if (char === "]" && stack.pop() !== "[") return false;
        else if (";{}!".includes(char)) return false;
      }
      return !quote && stack.length === 0;
    }

    /** Settings and Places are separate documents, so root variables must be bridged. */
    syncConfigVariables() {
      if (this._destroyed || !this._configPrefs) return;
      try {
        const declarations = this._configPrefs
          .filter((entry) => entry.type === "string" && !entry.text)
          .map(
            (entry) =>
              `--${entry.property}: ${this.configCssValue(entry)} !important;`,
          )
          .join("\n");
        // 1 right side, 2 left side, 3 top right, 4 top left, 0 Zen's own
        const position = Arcturus.getPref("arcturus-pip-button-position");
        const underlay = this._underlayDeclarations();
        const font = `--arcturus-ui-font-custom: ${this.cssValueOf("arcturus-ui-font-custom")} !important;`;
        // Every window builds the same sheet from the same prefs, so they
        // share one registration instead of restyling once per window.
        // pdf.js opens at the PDF's own URL, so its root is matched by the
        // attribute better-pdf.css also guards on.
        const css = `@-moz-document url("chrome://browser/content/browser.xhtml"),
            url("chrome://browser/content/places/bookmarksSidebar.xhtml"),
            url("chrome://browser/content/places/historySidebar.xhtml"),
            url("chrome://global/content/pictureinpicture/player.xhtml") {
            :root, :root#main-window { ${declarations} ${underlay} }
          }
          /* The settings page sets the rest itself, at once. */
          @-moz-document url-prefix("chrome://sine/content/arcturus/") {
            :root {
              ${font}
              ${underlay}
            }
          }
          html[mozdisallowselectionprint] {
            ${font}
          }
          .controlsOverlay > #pictureInPictureToggle {
            --arcturus-radius-inner: max(4px, calc(${this.cssValueOf("arcturus-border-radius")} - 4px));
            --arcturus-pip-button-inset: ${position === 2 || position === 4 ? "0 auto 0 0" : "0 0 0 auto"};
            --arcturus-pip-button-top: ${position >= 3 ? "var(--edge)" : "auto"};
          }`;
        const uri = Services.io.newURI(
          `data:text/css;charset=utf-8,${encodeURIComponent(css)}`,
        );
        if (this._configVariablesSheet?.spec === uri.spec) return;
        if (this._configVariablesSheet) {
          // Another window may already have replaced the shared sheet.
          try {
            sheets.unregisterSheet(
              this._configVariablesSheet,
              sheets.USER_SHEET,
            );
          } catch {}
          this._configVariablesSheet = null;
        }
        if (!sheets.sheetRegistered(uri, sheets.USER_SHEET)) {
          sheets.loadAndRegisterSheet(uri, sheets.USER_SHEET);
        }
        this._configVariablesSheet = uri;
      } catch (err) {
        Arcturus.logger.warn(`[Config] Could not sync visual variables: ${err}`);
      }
    }

    /**
     * Transparent pages need an opaque floor under the glass blur.
     * Gecko skips CSS filter functions after a url() filter, so the floor and
     * the user's blur and saturation are generated into one SVG filter.
     */
    _underlayDeclarations() {
      // Light and Strong replace the blur fields; keep in step with
      // config.css.
      const presets = {
        1: { "glass-blur": "14px", "glass-saturation": "120%" },
        3: { "glass-blur": "56px", "glass-saturation": "170%" },
      };
      const preset = presets[Arcturus.getPref("arcturus-glass-preset")];
      const value = (name) => preset?.[name] ?? this.cssValueOf(name);
      const blur = /^(\d*\.?\d+)px$/.exec(value("glass-blur"));
      const saturation = /^(\d*\.?\d+)(%?)$/.exec(value("glass-saturation"));
      // Other units cannot become SVG numbers; keep the bundled filter then.
      if (!blur || !saturation) return "";
      const amount = saturation[2]
        ? Number(saturation[1]) / 100
        : Number(saturation[1]);
      // The floor is clipped to the element: unclipped, it fills the blur's
      // inflated region and darkens the edges. Resetting alpha after the blur
      // renormalises the edges to pixels inside the element, so opaque pages
      // match plain blur(). The floor stands in for the system backdrop
      // behind the window. Zen's tints lie over it, so using Zen's own window
      // color tinted it twice and the glass went black.
      const filter = (id, color) =>
        `<filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">` +
        `<feFlood flood-color="${color}" x="0" y="0" width="100%" height="100%" result="floor"/>` +
        `<feMerge result="base"><feMergeNode in="floor"/><feMergeNode in="SourceGraphic"/></feMerge>` +
        `<feGaussianBlur in="base" stdDeviation="${blur[1]}" edgeMode="duplicate"/>` +
        `<feComponentTransfer><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer>` +
        `<feColorMatrix type="saturate" values="${amount}"/></filter>`;
      const svg = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg">${filter("dark", "#404040")}${filter("light", "#ebebeb")}</svg>`,
      )}`;
      return (
        `--arcturus-glass-underlay-dark: url("${svg}#dark") !important;` +
        `--arcturus-glass-underlay-light: url("${svg}#light") !important;`
      );
    }

    /**
     * Web pages, pdf.js included, run in content processes, where Firefox
     * refuses Sine's userContent actor (it lacks safeForUntrustedWebProcess),
     * so their styles are registered globally instead. The sheets are shared
     * by every window, so a closing window leaves them in place.
     */
    registerPageSheet(file, enabled = true) {
      try {
        const uri = Services.io.newURI(
          PathUtils.toFileURI(
            PathUtils.join(MODS, "arcturus", "arcturus", "content", file),
          ),
        );
        if (sheets.sheetRegistered(uri, sheets.USER_SHEET) === enabled) return;
        if (enabled) sheets.loadAndRegisterSheet(uri, sheets.USER_SHEET);
        else sheets.unregisterSheet(uri, sheets.USER_SHEET);
      } catch (err) {
        Arcturus.logger.warn(`Could not register ${file}: ${err}`);
      }
    }

    /** Gives a tab the main color of its icon, while a glow uses it. */
    updateIconColor(tab) {
      const wanted = tab.selected
        ? Arcturus.getPref("arcturus-active-tab-glow") === 2
        : Arcturus.getPref("arcturus-glow-gradient") === 5 &&
          tab.matches(":hover");
      if (!wanted) return;
      if (!tab.hasAttribute("image")) {
        tab.style.removeProperty("--arcturus-icon-color");
        return;
      }
      const img = tab.iconImage;
      if (!img?.complete || !img.naturalWidth) return; // once it has loaded
      const site = tab.linkedBrowser?.currentURI?.prePath;
      const sameSite = this._iconSites.get(tab) === site;
      this._iconSites.set(tab, site);

      const data = iconPixels(img, 16);
      const counts = new Map();

      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b, a] = data.subarray(i, i + 4);
        if (a < 128) continue;
        const key = `${r & 0xfc},${g & 0xfc},${b & 0xfc}`; // round to multiple of 4
        const color = counts.get(key);
        if (color) color.freq++;
        else counts.set(key, { r, g, b, freq: 1 });
      }

      let best = null;
      let brightCandidate = null;
      // Fully gray icons (black, white, gray) have no vibrancy; use the
      // first one so a monochrome favicon still gets a neutral glow.
      let grayFallback = null;

      for (const c of counts.values()) {
        const hsl = this.rgbToHsl(c.r, c.g, c.b);
        const vibrancy = hsl.s * (1 - Math.abs(0.5 - hsl.l) * 2);
        const brightness = (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) / 255;
        const score = c.freq * vibrancy * brightness;

        if (score > 0 && (!best || score > best.score))
          best = { ...c, score, hsl };
        else if (!grayFallback) grayFallback = { ...c, score, hsl };
        // White highlights should not replace a darker logo color.
        if (brightness > 0.5 && hsl.s > 0.15) {
          if (!brightCandidate || score > brightCandidate.score)
            brightCandidate = { ...c, score, hsl };
        }
      }

      if (best && best.r + best.g + best.b < 300 && brightCandidate)
        best = brightCandidate;
      // Some sites animate their icon (a progress ring on the logo): a frame
      // that is only gray keeps the last color.
      if (!best && !sameSite) best = grayFallback;

      if (best) {
        const { r, g, b, hsl } = best;
        let color = `rgb(${r}, ${g}, ${b})`;
        if (r + g + b < 180) {
          // very dark
          const lightness = Math.min(Math.max(hsl.l, 0.4) * 1.6, 0.8);
          const saturation = Math.min(hsl.s * 1.2, 1);
          color = `hsl(${hsl.h * 360} ${saturation * 100}% ${lightness * 100}%)`;
        }
        tab.style.setProperty("--arcturus-icon-color", color);
      }
    }

    // helper: convert RGB to HSL
    rgbToHsl(r, g, b) {
      r /= 255;
      g /= 255;
      b /= 255;
      const max = Math.max(r, g, b),
        min = Math.min(r, g, b);
      let h,
        s,
        l = (max + min) / 2;

      if (max === min) {
        h = s = 0;
      } else {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
          case r:
            h = (g - b) / d + (g < b ? 6 : 0);
            break;
          case g:
            h = (b - r) / d + 2;
            break;
          case b:
            h = (r - g) / d + 4;
            break;
        }
        h /= 6;
      }
      return { h, s, l };
    }

    destroy() {
      this._destroyed = true;
      clearTimeout(this._configSyncTimer);

      // The variables sheet is shared; only the last browser window drops it.
      const otherWindow = [
        ...Services.wm.getEnumerator("navigator:browser"),
      ].some((win) => win !== window && !win.closed);
      if (this._configVariablesSheet && !otherWindow) {
        try {
          sheets.unregisterSheet(this._configVariablesSheet, sheets.USER_SHEET);
        } catch {}
      }

      for (const tab of gBrowser.tabs)
        tab.style.removeProperty("--arcturus-icon-color");
      this.root.removeAttribute("arcturus-page-loading");
      Arcturus.logger.log("🧹 [Polyfill] Destroyed.");
    }
  }

  // ========== ArcturusGradientSliderModule ==========
  /** Lets the color opacity slider reach 0, and marks the window when it does.
   * Zen may have read the old minimum by then and light the wave up to the wrong
   * place, so the light part is set from the slider each time Zen draws it. */
  class ArcturusGradientSliderModule {
    init() {
      const slider = document.getElementById(
        "PanelUI-zen-gradient-generator-opacity",
      );
      if (!slider) return;
      slider.min = 0;
      const sync = () =>
        document.documentElement.toggleAttribute(
          "arcturus-zen-gradient-contrast-zero",
          +slider.value === 0,
        );
      slider.addEventListener("input", sync, { signal: Arcturus.signal });
      sync();

      const gradient = document.getElementById(
        "PanelUI-zen-gradient-generator-slider-wave-gradient",
      );
      // In the wave's own coordinates (its two ends), as a gradient sized by the
      // shape is not painted once the wave is a flat line.
      gradient.setAttribute("gradientUnits", "userSpaceOnUse");
      gradient.setAttribute("x1", 51);
      gradient.setAttribute("x2", 367);
      const [, light, dim] = gradient.children;
      const draw = () => {
        const offset = String(slider.value / slider.max);
        if (light.getAttribute("offset") === offset) return;
        for (const stop of [light, dim]) stop.setAttribute("offset", offset);
      };
      const observer = new MutationObserver(draw);
      observer.observe(light, { attributeFilter: ["offset"] });
      Arcturus.onStop(() => observer.disconnect());
      draw();
    }
  }

  // ========== ArcturusThemeModule ==========
  /** Zen fades workspace colors to white in light mode, and oversaturates the
   * accent made from them. Here the color and accent stay the same in both
   * modes, and light text takes more of the color, as pure white is harsh on it.
   * A choice in the theme panel keeps the text and icons light or dark. */
  class ArcturusThemeModule {
    async init() {
      await window.gZenWorkspaces?.promiseInitialized;
      const picker = window.gZenThemePicker;
      if (!picker?.promiseInitialized || window.Arcturus === undefined) return;
      this.picker = picker;
      Object.defineProperty(picker, "underlay", {
        value: [19, 19, 19],
        configurable: true,
      });
      // 0 lets Zen pick light or dark text from the color, 1 light, 2 dark
      const text = () => Services.prefs.getIntPref("arcturus-tab-text", 0);
      const { shouldBeDarkMode, toolbarTextStyles } = picker;
      picker.shouldBeDarkMode = (color) =>
        text() ? text() === 1 : shouldBeDarkMode.call(picker, color);
      picker.getAccentColorForUI = (color) => `rgb(${color.join(", ")})`;
      picker.toolbarTextStyles = (color, isLightText) => {
        const styles = toolbarTextStyles.call(picker, color, isLightText);
        const name = "--toolbox-textcolor";
        // The light choice is the white of the media player's icons
        if (text() === 1) styles[name] = "rgba(255, 255, 255, 0.7)";
        else if (text() === 2) styles[name] = "rgba(20, 20, 20, 0.9)";
        else if (isLightText)
          styles[name] =
            `rgba(${picker.blendColors(color, [255, 255, 255], 28).join(", ")}, 0.9)`;
        return styles;
      };
      this.addTextChoice();
      Arcturus.watch(["arcturus-tab-text"], () => {
        for (const [i, button] of this.buttons.entries())
          button.ariaPressed = i === text();
        this.refresh();
      });
    }

    addTextChoice() {
      const row = (this.row = document.createXULElement("hbox"));
      row.id = "arcturus-tab-text";
      const label = document.createXULElement("label");
      label.textContent = "Text and icons";
      this.buttons = ["Auto", "Light", "Dark"].map((name, i) => {
        const button = document.createElement("button");
        button.textContent = name;
        button.addEventListener("click", () =>
          Services.prefs.setIntPref("arcturus-tab-text", i),
        );
        return button;
      });
      const group = document.createXULElement("hbox");
      group.append(...this.buttons);
      row.append(label, group);
      document
        .getElementById("PanelUI-zen-gradient-generator-controls")
        .after(row);
    }

    refresh() {
      for (const { uuid } of gZenWorkspaces.getWorkspaces())
        this.picker.invalidateGradientCache(uuid);
      this.picker.onWorkspaceChange(gZenWorkspaces.getActiveWorkspace());
    }

    destroy() {
      if (!this.picker) return;
      for (const name of [
        "underlay",
        "shouldBeDarkMode",
        "getAccentColorForUI",
        "toolbarTextStyles",
      ])
        delete this.picker[name];
      this.row.remove();
      if (!window.closed) this.refresh();
    }
  }

  // ========== ArcturusColorDotsModule ==========
  /** Zen moves all the dots of the theme panel together, to keep them in harmony,
   * and only lets you take the first one. Here a click selects any dot, and only
   * the selected one moves. Zen's harmony button still arranges them all. */
  class ArcturusColorDotsModule {
    async init() {
      await window.gZenWorkspaces?.promiseInitialized;
      const picker = window.gZenThemePicker;
      if (!picker?.promiseInitialized || window.Arcturus === undefined) return;
      this.picker = picker;
      const pad = picker.panel.querySelector(".zen-theme-picker-gradient");
      const {
        calculateCompliments,
        onDotMouseDown,
        onThemePickerClick,
        updateCurrentWorkspace,
      } = picker;
      const find = (element) => picker.dots.find((dot) => dot.element === element);
      const main = () => picker.dots.find((dot) => dot.ID === 0);
      const selected = () =>
        picker.dots.find((dot) => dot.element.matches(".arcturus-selected"));
      const brightness = ({ element }) =>
        Math.max(
          ...element.style
            .getPropertyValue("--zen-theme-picker-dot-color")
            .match(/\d+/g),
        ) / 255;
      // Zen keeps one lightness for all the dots, and only sets it here.
      const setLightness = (lightness) =>
        picker.getGradient([{ c: [0, 0, 0], lightness, algorithm: picker.useAlgo }]);
      const select = (dot) => {
        for (const { element } of picker.dots)
          element.classList.toggle("arcturus-selected", element === dot?.element);
        // The colors behind the dots are those the selected one can take.
        if (dot)
          pad.style.setProperty("--arcturus-brightness", brightness(dot));
      };

      const arrange = calculateCompliments.bind(picker);
      picker.calculateCompliments = (dots, action, harmony) => {
        // One of Zen's ready-made themes, or nothing left.
        if (dots !== picker.dots || !dots.length)
          return arrange(dots, action, harmony);
        const dot = picker.dragging ? find(picker.draggedDot) : main();
        setLightness(brightness(dot) * 100);
        if (picker.dragging) return [dot];
        if (action === "update") return arrange(dots, action, harmony);
        const near = (a) => (b) =>
          Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y) < 2;
        // Dots still where Zen put them are Zen's to arrange.
        const places = arrange(dots, "update", picker.useAlgo);
        const untouched = dots.every((dot) => places.some(near(dot)));
        const all = arrange(dots, action, harmony);
        if (untouched) return all;
        if (action === "remove") return [];
        // Otherwise only the new color comes, in a free place.
        const added = all.slice(1).find((place) => !dots.some(near(place)));
        return [{ ...added, ID: dots.length }];
      };
      // Pressing anywhere brings the selected dot there, ready to be dragged.
      picker.onDotMouseDown = (event) => {
        const { target, clientX, clientY } = event;
        const dot = find(target) ?? (target === pad && selected());
        if (event.button || !dot) return;
        event.preventDefault();
        select(dot);
        onDotMouseDown.call(picker, {
          target: dot.element,
          clientX,
          clientY,
          preventDefault() {},
        });
        if (target === pad) picker.onDotMouseMove(event);
      };
      picker.onThemePickerClick = (event) => {
        const { id } = event.target;
        const dot = selected();
        // Zen removes the last dot.
        if (id.endsWith("-color-remove") && dot) dot.ID = picker.dots.length;
        onThemePickerClick.call(picker, event);
        if (/-color-(add|remove)$/.test(id)) select(picker.dots.at(-1));
      };
      // A ready-made color replaces the selected one, not the whole theme.
      picker.panel
        .querySelector("#PanelUI-zen-gradient-generator-color-pages")
        .addEventListener(
          "click",
          (event) => {
            const { numDots, position, color, lightness, type } =
              event.target.dataset;
            const dot = selected();
            if (numDots !== "1" || !dot) return;
            event.stopPropagation();
            const [x, y] = position.split(",").map(Number);
            setLightness(lightness);
            picker.handleColorPositions([
              { ID: dot.ID, position: { x, y }, type: type ?? "explicit-lightness" },
            ]);
            if (color)
              dot.element.style.setProperty(
                "--zen-theme-picker-dot-color",
                `rgb(${color})`,
              );
            picker.updateCurrentWorkspace();
          },
          { capture: true, signal: Arcturus.signal },
        );
      picker.updateCurrentWorkspace = (...args) => {
        updateCurrentWorkspace.apply(picker, args);
        select(selected() ?? main());
      };
      select(main());
    }

    destroy() {
      for (const name of [
        "calculateCompliments",
        "onDotMouseDown",
        "onThemePickerClick",
        "updateCurrentWorkspace",
      ])
        delete this.picker?.[name];
    }
  }

  // ========== ArcturusMediaCoverArtModule ==========
  class ArcturusMediaCoverArtModule {
    constructor() {
      this.OVERLAY_CLASS = "Arcturus-media-cover-art";
      this.toolbar = null;
      this.cardControllers = new Map();
      this.originalActivateMediaControls = null;
      this.patchedActivateMediaControls = null;
      this.cardObserver = null;
      this._destroyed = false;
      this.backgroundEnabled = false;
      this.backgroundStyle = "blur";
    }

    async init() {
      // Popup windows have no media toolbar.
      this.toolbar = document.querySelector("#zen-media-controls-toolbar");
      if (!this.toolbar) return;

      // Zen builds its media controller after the window's delayed startup,
      // which can come long after this script runs (a window opened in the
      // background, a slow session restore). Waiting on a timer gave up and
      // left the whole session without artwork. Watching the toolbar instead
      // hooks in no later than the first card Zen adds.
      this.cardObserver = new MutationObserver(() => this._onCardsChanged());
      this.cardObserver.observe(this.toolbar, { childList: true });
      this._onCardsChanged();
      await Arcturus.ready;
      if (this._destroyed) return;
      Arcturus.watch(
        ["arcturus-media-background-enabled", "arcturus-media-background-style"],
        () => this._syncPreferences(),
      );
    }

    _onCardsChanged() {
      if (this._destroyed) return;
      this._hookController();
      this._pruneCards();
      // Cards Zen added before the hook existed are matched to a tab here.
      this._bindExistingCards();
    }

    _hookController() {
      if (this.originalActivateMediaControls) return;
      const manager = window.gZenMediaController;
      if (typeof manager?.activateMediaControls !== "function") return;
      const original = manager.activateMediaControls;
      this.originalActivateMediaControls = original;
      this.patchedActivateMediaControls = (controller, browser) => {
        // Another mod may have wrapped this patch; stay inert after destroy().
        if (this._destroyed) return original.call(manager, controller, browser);
        const existingCards = new Set(this._getCards());
        const result = original.call(manager, controller, browser);
        const newCard = this._getCards().find(
          (card) =>
            !existingCards.has(card) && !card.hasAttribute("media-sharing"),
        );
        if (newCard) this._bindCard(newCard, controller, browser);
        return result;
      };
      manager.activateMediaControls = this.patchedActivateMediaControls;
      Arcturus.logger.log("✅ [MediaCoverArt] Hooked into MediaPlayer.");
    }

    _getCards() {
      return Array.from(
        this.toolbar?.querySelectorAll(".zen-media-card") || [],
      );
    }

    _syncPreferences() {
      this.backgroundEnabled = Arcturus.getPref("arcturus-media-background-enabled");
      this.backgroundStyle = Arcturus.getPref("arcturus-media-background-style");
      for (const [card, { controller, browser }] of this.cardControllers) {
        this._updateCardArtwork(card, controller, browser);
      }
    }

    _bindExistingCards() {
      const unbound = this._getCards().filter(
        (card) =>
          !card.hasAttribute("media-sharing") &&
          !this.cardControllers.has(card),
      );
      if (!unbound.length) return;
      const bound = new Set(
        [...this.cardControllers.values()].map((entry) => entry.controller),
      );
      const candidates = [];
      for (const browser of window.gBrowser?.browsers || []) {
        try {
          const controller = browser.browsingContext?.mediaController;
          if (typeof controller?.getMetadata !== "function") continue;
          if (bound.has(controller)) continue;
          let title = null;
          try {
            title = controller.getMetadata()?.title;
          } catch {
            // Inactive controllers can reject metadata requests.
          }
          candidates.push({ browser, controller, title });
        } catch {
          // A discarded tab may no longer expose its browsing context.
        }
      }

      for (const card of unbound) {
        const title = card.querySelector(".zen-media-title")?.textContent;
        let index = candidates.findIndex(
          (candidate) => candidate.title && candidate.title === title,
        );
        if (index < 0) {
          // A controller whose known title differs belongs to another card,
          // such as a second card showing the same title.
          const open = candidates.filter(
            (candidate) =>
              !candidate.title || !title || candidate.title === title,
          );
          const activeCandidates = open.filter(
            ({ controller }) => controller.isActive,
          );
          if (activeCandidates.length === 1) {
            index = candidates.indexOf(activeCandidates[0]);
          } else if (open.length === 1) {
            index = candidates.indexOf(open[0]);
          }
        }
        if (index >= 0) {
          const { controller, browser } = candidates.splice(index, 1)[0];
          this._bindCard(card, controller, browser);
        }
      }
    }

    // A silent preview can cover the music: keep the title of the music, and
    // have the buttons work on it rather than on the preview.
    _keepMusic(controller, browser, signal) {
      let covered = false;
      let checked = false;
      const pass = () => {
        covered = false;
        checked = true;
        controller.dispatchEvent(new Event("metadatachange"));
        checked = false;
      };
      // Capturing runs before Zen's own listener.
      controller.addEventListener(
        "metadatachange",
        async (event) => {
          if (checked) return;
          event.stopImmediatePropagation();
          // YouTube changes the title just before the preview starts.
          await new Promise((resolve) => setTimeout(resolve, 100));
          covered = await runInPage(browser, ({ arcturusMusic }) =>
            arcturusMusic.isCovered(),
          );
          if (!covered && !signal.aborted && controller.isActive) pass();
        },
        { capture: true, signal },
      );
      const actions = ["play", "pause", "seekTo"];
      for (const action of actions) {
        const original = controller[action];
        controller[action] = (...args) =>
          covered
            ? runInPage(
                browser,
                ({ arcturusMusic }, name, value) => {
                  arcturusMusic[name](value);
                },
                action,
                ...args,
              )
            : original.apply(controller, args);
      }
      signal.addEventListener("abort", () => {
        for (const action of actions) delete controller[action];
      });
      // Another song has its own title.
      return () => covered && pass();
    }

    _bindCard(card, controller, browser) {
      if (!controller?.getMetadata || this.cardControllers.has(card)) return;
      const listeners = new AbortController();
      const { signal } = listeners;
      this.cardControllers.set(card, { controller, browser, listeners });
      const uncover = this._keepMusic(controller, browser, signal);
      const update = () => {
        this._updateCardArtwork(card, controller, browser);
        card.querySelector(".zen-media-pip-button").disabled =
          !card.hasAttribute("can-pip");
      };
      update();
      controller.addEventListener("metadatachange", update, { signal });
      this._keepLabelsMoving(card, controller, signal);
      // On some sites a skip ends the media for an instant, and Zen removes the
      // player for good. Tell Zen only if the media does not come back.
      controller.addEventListener(
        "deactivated",
        (event) => {
          event.stopImmediatePropagation();
          setTimeout(() => {
            if (controller.isActive) return;
            listeners.abort();
            controller.dispatchEvent(new Event("deactivated"));
          }, 1000);
        },
        { capture: true, signal },
      );
      this._addSkipButtons(card, controller, browser, signal);

      // Zen counts the seconds by itself, even while the music is loading.
      // Hold the time until the page says that it plays: at the start after a
      // skip, where you dropped the handle after a drag.
      const find = (name) => card.querySelector(`.zen-media-${name}`);
      let held = null;
      let own = false;
      let { duration } = controller.getPositionState();
      let skipped = null;
      const show = (state) => {
        own = true;
        controller.dispatchEvent(
          new PositionStateEvent("positionstatechange", state),
        );
        own = false;
        // Zen leaves the old time when it does not know the new one.
        if (state.duration) return;
        find("current-time").textContent = "0:00";
        find("duration").textContent = "0:00";
        find("progress-bar").value = 0;
      };
      const START = { position: 0, duration: 0, playbackRate: 1 };
      const hold = ({ position, duration, playbackRate }) => {
        held = { position, duration, playbackRate };
        show({ ...held, playbackRate: 0 });
      };
      controller.addEventListener(
        "positionstatechange",
        (event) => {
          if (own) return;
          // YouTube can send the old video's time once more after a skip.
          if (held && event.duration === skipped) return hold(START);
          duration = event.duration;
          if (held) return hold(event);
          skipped = null;
          updateButton();
        },
        { signal },
      );
      // YouTube says "playing" as soon as you skip. Show a grayed out play button
      // until the next song is really there.
      let stopped = 0;
      const updateButton = () => {
        const { isPlaying, supportedKeys } = controller;
        if (!isPlaying) stopped = Date.now();
        const loading = isPlaying && skipped !== null;
        card.classList.toggle("playing", isPlaying && !loading);
        find("playpause-button").disabled =
          loading || !supportedKeys.includes("playpause");
      };
      for (const type of ["playbackstatechange", "supportedkeyschange"])
        controller.addEventListener(type, updateButton, { signal });
      const skip = () => {
        skipped = duration;
        show(START);
        updateButton();
      };
      // A skip stops the music, then changes the title: reset the time with it.
      // A radio changes its title while it plays.
      let title = find("title").textContent;
      controller.addEventListener(
        "metadatachange",
        () => {
          if (title === find("title").textContent) return;
          title = find("title").textContent;
          if (Date.now() - stopped < 1000) skip();
        },
        { signal },
      );
      const onMedia = ({ target, data }) => {
        if (target !== browser) return;
        if (data.skipped) {
          uncover();
          held = START;
          skip();
        } else if (data.loading) {
          hold(controller.getPositionState());
        } else if (held) {
          show(held);
          held = skipped = null;
          updateButton();
        }
      };
      window.messageManager.addMessageListener("Arcturus:Media", onMedia);
      signal.addEventListener("abort", () =>
        window.messageManager.removeMessageListener("Arcturus:Media", onMedia),
      );
    }

    // Zen measures the title and artist again whenever the site repeats them,
    // which sends a long one that scrolls back to its start. Put it back.
    _keepLabelsMoving(card, controller, signal) {
      const labels = [
        ...card.querySelectorAll(".zen-media-title, .zen-media-artist"),
      ];
      let before = [];
      // Capturing runs before Zen's own listener, the other one after it.
      controller.addEventListener(
        "metadatachange",
        () => {
          before = labels.map((label) => ({
            text: label.textContent,
            time: label.getAnimations()[0]?.currentTime,
          }));
        },
        { capture: true, signal },
      );
      controller.addEventListener(
        "metadatachange",
        () => {
          // YouTube drops the artist for a moment while a video loads, and the
          // player shrinks without that line. Same title: keep the artist.
          const [title, artist] = labels;
          if (title.textContent === before[0].text && !artist.textContent)
            artist.textContent = before[1].text;
          labels.forEach((label, i) => {
            const [animation] = label.getAnimations();
            const { text, time } = before[i];
            if (animation && time && text === label.textContent)
              animation.currentTime = time;
          });
        },
        { signal },
      );
    }

    // Sites do not always tell the browser about their next and previous
    // buttons, YouTube only now and then, which grays out the player's. Press
    // the page's own instead, when it has them, from macOS' player too.
    _addSkipButtons(card, controller, browser, signal) {
      const keys = ["nexttrack", "previoustrack"];
      const button = (key) => card.querySelector(`.zen-media-${key}-button`);
      const announced = (key) => controller.supportedKeys.includes(key);
      let found = {};
      const enable = () => {
        for (const key of keys)
          button(key).disabled = !announced(key) && !found[key];
      };
      const look = async () => {
        enable();
        const missing = keys.filter((key) => !announced(key));
        if (!missing.length) return;
        found = (await runInPage(browser, skipButtons, null, missing)) ?? {};
        if (!signal.aborted) enable();
      };
      look();
      for (const type of ["supportedkeyschange", "metadatachange"])
        controller.addEventListener(type, look, { signal });
      card.addEventListener("mouseenter", look, { signal });
      for (const key of keys) {
        button(key).addEventListener(
          "command",
          () => announced(key) || runInPage(browser, skipButtons, key),
          { signal },
        );
      }
    }

    _pruneCards() {
      for (const [card, entry] of this.cardControllers) {
        if (card.isConnected) continue;
        entry.listeners.abort();
        this.cardControllers.delete(card);
      }
    }

    _youtubeArtwork(browser) {
      try {
        const url = new URL(browser.currentURI.spec);
        const hostname = url.hostname.toLowerCase();
        let videoId = null;
        if (
          [
            "youtube.com",
            "www.youtube.com",
            "m.youtube.com",
            "music.youtube.com",
          ].includes(hostname)
        ) {
          videoId =
            url.pathname === "/watch"
              ? url.searchParams.get("v")
              : url.pathname.match(/^\/(?:shorts|live)\/([^/]+)/)?.[1];
        } else if (hostname === "youtu.be") {
          videoId = url.pathname.split("/")[1];
        }
        if (/^[a-zA-Z0-9_-]{11}$/.test(videoId || "")) {
          return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
        }
      } catch {}
      return null;
    }

    _updateCardArtwork(card, controller, browser) {
      if (!this.backgroundEnabled) {
        this._removeCardArtwork(card);
        return;
      }

      let metadata = null;
      try {
        metadata = controller?.getMetadata?.();
      } catch {
        // The URL fallback can still provide artwork for a YouTube tab.
      }
      const artwork = metadata?.artwork;
      const artworkSize = (sizes) => {
        if (typeof sizes !== "string") return 0;
        let max = 0;
        for (const token of sizes.trim().split(/\s+/)) {
          if (token.toLowerCase() === "any") return Infinity;
          const m = /^(\d+)x(\d+)$/i.exec(token);
          if (m) {
            const area = Number(m[1]) * Number(m[2]);
            if (area > max) max = area;
          }
        }
        return max;
      };
      const sorted = (Array.isArray(artwork) ? [...artwork] : []).sort(
        (a, b) => {
          const sa = artworkSize(a?.sizes);
          const sb = artworkSize(b?.sizes);
          return sb === sa ? 0 : sb > sa ? 1 : -1;
        },
      );

      const safeUrl = (candidate) => {
        try {
          const url = new URL(candidate);
          if (["http:", "https:", "data:", "blob:"].includes(url.protocol)) {
            return url.href;
          }
        } catch {}
        return null;
      };
      const coverUrl =
        sorted.map((item) => safeUrl(item?.src)).find(Boolean) ||
        safeUrl(this._youtubeArtwork(browser));
      if (!coverUrl) {
        this._removeCardArtwork(card);
        return;
      }

      let overlay = card.querySelector(`.${this.OVERLAY_CLASS}`);
      if (!overlay) {
        overlay = document.createElementNS(
          "http://www.w3.org/1999/xhtml",
          "div",
        );
        overlay.className = this.OVERLAY_CLASS;
        card.prepend(overlay);
      }
      // Keep the last picture until the next one is ready to be drawn.
      if (overlay.coverUrl !== coverUrl) {
        overlay.coverUrl = coverUrl;
        const image = new Image();
        image.src = coverUrl;
        const apply = () => {
          if (overlay.coverUrl !== coverUrl) return;
          overlay.style.setProperty(
            "--arcturus-media-cover-url",
            `url(${JSON.stringify(coverUrl)})`,
          );
        };
        image.decode().then(apply, apply);
      }
      overlay.classList.add("visible");
      card.setAttribute("arcturus-has-cover-art", "true");
      card.setAttribute("arcturus-media-background-style", this.backgroundStyle);
    }

    _removeCardArtwork(card) {
      card.removeAttribute("arcturus-has-cover-art");
      card.removeAttribute("arcturus-media-background-style");
      card.querySelector(`.${this.OVERLAY_CLASS}`)?.remove();
    }

    destroy() {
      this._destroyed = true;

      if (
        window.gZenMediaController?.activateMediaControls ===
        this.patchedActivateMediaControls
      ) {
        window.gZenMediaController.activateMediaControls =
          this.originalActivateMediaControls;
      }
      this.originalActivateMediaControls = null;
      this.patchedActivateMediaControls = null;
      this.cardObserver?.disconnect();
      this.cardObserver = null;
      for (const [card, entry] of this.cardControllers) {
        entry.listeners.abort();
        this._removeCardArtwork(card);
      }
      this.cardControllers.clear();
      this.toolbar = null;

      Arcturus.logger.log("🧹 [MediaCoverArt] Destroyed.");
    }
  }

  // ========== ArcturusMediaHeightModule ==========
  // Zen sizes the player box once, from the front card's height when the
  // player appears, and never again. Music that starts while the sidebar is
  // collapsed is measured at 0px, and any later change in card height (the
  // sidebar width, fonts, artwork) leaves the box shorter than the card, so
  // the card covers the tab above it. Keep Zen's measurement current.
  class ArcturusMediaHeightModule {
    constructor() {
      this.toolbar = null;
      this.resizeObserver = null;
      this.mutationObserver = null;
      this.cardHeights = new Map();
      this.toolbarHeight = 0;
      this.overflow = null; // not measured yet
      this._frame = 0;
      this._schedule = () => {
        if (!this._frame && this.toolbar)
          this._frame = window.requestAnimationFrame(() => this._sync());
      };
    }

    init() {
      // Popup windows have no media toolbar.
      this.toolbar = document.querySelector("#zen-media-controls-toolbar");
      if (!this.toolbar) return;
      // Border-box sizes from the observer ignore the stack's scale
      // transform, which a bounding rect would include mid-animation.
      this.resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const size = entry.borderBoxSize?.[0];
          if (!size) continue;
          if (entry.target === this.toolbar)
            this.toolbarHeight = size.blockSize;
          else this.cardHeights.set(entry.target, size.blockSize);
        }
        this._schedule();
      });
      this.resizeObserver.observe(this.toolbar);
      // Cards come and go, and Zen marks the new front card with attributes.
      this.mutationObserver = new MutationObserver(() => {
        this._observeCards();
        this._schedule();
      });
      this.mutationObserver.observe(this.toolbar, {
        childList: true,
        attributes: true,
        attributeFilter: ["hidden"],
      });
      // When the player opening makes the tab list overflow, Zen would scroll it
      // to the selected tab, and the tabs would shift for as long as it is open.
      // Hovering that tab would scroll too, while the player closes.
      const tabs = gBrowser.tabContainer;
      tabs._handleTabSelect = (instant) => {
        const covered =
          this.overflow > 0 ||
          gZenWorkspaces.activeWorkspaceElement?.getAnimations().length;
        if (covered && (instant || !this.toolbar.matches(":hover"))) return;
        Object.getPrototypeOf(tabs)._handleTabSelect.call(tabs, instant);
      };
      // Stacked cards fold back without changing size.
      this.toolbar.addEventListener("mouseleave", this._schedule, {
        signal: Arcturus.signal,
      });
      this._observeCards();
    }

    _observeCards() {
      for (const card of this.cardHeights.keys()) {
        if (card.isConnected) continue;
        this.resizeObserver.unobserve(card);
        this.cardHeights.delete(card);
      }
      for (const card of this.toolbar.querySelectorAll(".zen-media-card")) {
        if (this.cardHeights.has(card)) continue;
        this.cardHeights.set(card, 0);
        this.resizeObserver.observe(card);
        this.mutationObserver.observe(card, {
          attributes: true,
          attributeFilter: ["hidden", "stacked-behind", "zen-removing"],
        });
      }
    }

    _sync() {
      this._frame = 0;
      const toolbar = this.toolbar;
      if (!toolbar) return;
      // Read everything before writing: a write in between makes Gecko lay the
      // sidebar out twice. Only the tab list uses these two values.
      const { style } = gBrowser.tabContainer;
      const overflow = this._measureOverflow();
      const space = toolbar.hidden ? null : this._measureSpace();
      const height = toolbar.hidden ? 0 : this._measureCollapsed();
      if (overflow !== this.overflow) {
        this.overflow = overflow;
        style.setProperty("--arcturus-media-player-overflow", `${overflow}px`);
      }
      if (space !== null)
        style.setProperty("--arcturus-media-player-space", `${space}px`);
      // A collapsed sidebar can lay the card out at 0px; keep the last value.
      if (!(height > 0)) return;
      const current = parseFloat(
        toolbar.style.getPropertyValue("--zen-media-collapsed-height"),
      );
      // Whole pixels can be one off while the rows move.
      if (Math.abs(current - height) <= 1) return;
      toolbar.style.setProperty("--zen-media-collapsed-height", `${height}px`);
    }

    /** The front card's height without the rows that hovering reveals, also
     * while they are still closing: the box keeps its collapsed height. */
    _measureCollapsed() {
      const front =
        window.gZenMediaController?.frontCard?.element ??
        this.toolbar.querySelector(
          ".zen-media-card:not([hidden], [stacked-behind], [zen-removing])",
        );
      if (!front || front.hidden || front.hasAttribute("zen-removing"))
        return 0;
      let height = front.offsetHeight;
      for (const row of front.querySelectorAll(".show-on-hover"))
        height -= row.offsetHeight;
      return height;
    }

    /** How far the player reaches above its box: hovering opens the card and
     * fans out the ones stacked behind it. The tab list ends that much
     * higher. */
    _measureOverflow() {
      const { toolbar } = this;
      if (toolbar.hidden) return 0;
      const heights = [...this.cardHeights.values()].filter((h) => h > 0);
      const gap = parseFloat(window.getComputedStyle(toolbar).rowGap) || 0;
      const height = toolbar.matches(":hover")
        ? heights.reduce((sum, h) => sum + h + gap, -gap)
        : Math.max(0, ...heights);
      return Math.max(0, Math.round(height - this.toolbarHeight));
    }

    /** Room the player takes in the sidebar, for layouts that fix the tab
     * list's height (SuperPins' pinned extensions) and must leave it free. */
    _measureSpace() {
      if (!(this.toolbarHeight > 0)) return null;
      const style = window.getComputedStyle(this.toolbar);
      const gap = window.getComputedStyle(this.toolbar.parentElement).rowGap;
      const space =
        this.toolbarHeight +
        (parseFloat(style.marginTop) || 0) +
        (parseFloat(gap) || 0);
      return Math.round(space * 10) / 10;
    }

    destroy() {
      if (this._frame) window.cancelAnimationFrame(this._frame);
      this._frame = 0;
      this.resizeObserver?.disconnect();
      this.resizeObserver = null;
      this.mutationObserver?.disconnect();
      this.mutationObserver = null;
      const tabs = gBrowser.tabContainer;
      tabs.style.removeProperty("--arcturus-media-player-space");
      tabs.style.removeProperty("--arcturus-media-player-overflow");
      delete tabs._handleTabSelect;
      this.cardHeights.clear();
      this.toolbar = null;
    }
  }

  // ========== ArcturusMenuModule ==========
  class ArcturusMenuModule {
    static STAGGER_DELAY = 15;
    static MENU_STAGGER_DELAY = 50;
    static MAX_DELAY = 200;
    static ITEMS =
      'menuitem, menuseparator, .subviewbutton, .panel-subview-body > *, toolbarbutton[class*="subviewbutton"]';
    static POPUPS =
      "menupopup, #appMenu-popup, .panel-subview, .PanelUI-subView, #PanelUI-history, #PanelUI-bookmarks";

    constructor() {
      this.observers = new Map();
      this._menuTimers = new Map();
      this._listeners = null; // only while animations are on
    }

    async init() {
      await Arcturus.ready;
      Arcturus.watch(["arcturus-disable-menu-animations"], () =>
        Arcturus.getPref("arcturus-disable-menu-animations")
          ? this.stop()
          : this.start(),
      );
    }

    start() {
      if (this._listeners) return;
      this._listeners = new AbortController();
      const options = { capture: true, signal: this._listeners.signal };
      for (const type of ["popupshowing", "ViewShowing"])
        document.addEventListener(
          type,
          (event) => this.handlePopupShowing(event),
          options,
        );
      for (const type of ["popuphidden", "ViewHiding"])
        document.addEventListener(
          type,
          (event) => this.handlePopupHidden(event),
          options,
        );
      Arcturus.logger.log("✅ [MenuModule] Animations initialized.");
    }

    getMenuItems(popup) {
      const { ITEMS } = ArcturusMenuModule;
      const items =
        popup.localName === "menupopup"
          ? [...popup.children]
          : (
              popup.querySelector(".panel-subview-body") || popup
            ).querySelectorAll(ITEMS);
      const flattenedItems = [...items].flatMap((item) =>
        item.matches(".panel-subview-body, .panel-subview")
          ? [...item.children].filter((child) => child.matches(ITEMS))
          : item,
      );

      // Popup contents have no layout yet at popupshowing/ViewShowing, so
      // rects are 0 there. Filter on attributes; this also avoids a layout
      // flush per item.
      return flattenedItems.filter(
        (item) =>
          !item.hasAttribute("hidden") && !item.hasAttribute("collapsed"),
      );
    }

    animateMenuItems(popup) {
      const { STAGGER_DELAY, MENU_STAGGER_DELAY, MAX_DELAY } = ArcturusMenuModule;
      // Batch DOM updates for animation
      window.requestAnimationFrame(() => {
        // stop() may have run since popupshowing. It has already cleaned up,
        // and a late class would keep animating with animations turned off.
        if (!this._listeners || !popup.isConnected) return;
        let items = this.getMenuItems(popup);
        let step = STAGGER_DELAY;
        if (popup.localName === "menupopup") {
          // Collected here rather than at popupshowing: the context menu
          // hides most of its ~110 items in its own popupshowing handler,
          // and some are hidden by CSS only. Counting those spread the
          // stagger so thin it disappeared.
          items = items.filter((item) => item.checkVisibility?.() ?? true);
          // Rows start 50ms apart like the URL bar results, compressed so
          // a long menu's last row still starts within MAX_DELAY.
          step = Math.min(
            MENU_STAGGER_DELAY,
            MAX_DELAY / Math.max(1, items.length - 1),
          );
        }
        items.forEach((item, index) => {
          const delay = Math.min(Math.round(index * step), MAX_DELAY);
          item.style.animationDelay = `${delay}ms`;
          item.classList.add("arcturus-menu-anim");
        });
      });
    }

    cleanupMenuItems(root) {
      for (const item of root.querySelectorAll(".arcturus-menu-anim")) {
        item.classList.remove("arcturus-menu-anim");
        item.style.animationDelay = "";
      }
    }

    isTargetMenu(popup) {
      return (
        popup.matches?.(ArcturusMenuModule.POPUPS) ||
        !!popup.querySelector?.(".panel-subview-body")
      );
    }

    setupMutationObserver(popup) {
      if (this.observers.has(popup)) return;

      const observer = new MutationObserver((mutations) => {
        // A cancelled show never fires popuphidden; release the observer here.
        if (popup.state === "closed") {
          clearTimeout(this._menuTimers.get(popup));
          this._menuTimers.delete(popup);
          observer.disconnect();
          this.observers.delete(popup);
          return;
        }
        if (
          mutations.some(
            (m) =>
              (m.type === "childList" && m.addedNodes.length > 0) ||
              (m.type === "attributes" &&
                ["hidden", "collapsed"].includes(m.attributeName)),
          )
        ) {
          clearTimeout(this._menuTimers.get(popup));
          this._menuTimers.set(
            popup,
            setTimeout(() => {
              this._menuTimers.delete(popup);
              this.animateMenuItems(popup);
            }, 5),
          );
        }
      });

      observer.observe(popup, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["hidden", "collapsed"],
      });

      this.observers.set(popup, observer);
    }

    handlePopupShowing(event) {
      const popup = event.target;
      if (!this.isTargetMenu(popup)) return;
      this.animateMenuItems(popup);
      this.setupMutationObserver(popup);
    }

    handlePopupHidden(event) {
      const popup = event.target;
      if (!this.isTargetMenu(popup)) return;
      clearTimeout(this._menuTimers.get(popup));
      this._menuTimers.delete(popup);
      window.requestAnimationFrame(() => this.cleanupMenuItems(popup));

      this.observers.get(popup)?.disconnect();
      this.observers.delete(popup);
    }

    stop() {
      if (!this._listeners) return;
      this._listeners.abort();
      this._listeners = null;
      this.observers.forEach((observer) => observer.disconnect());
      this.observers.clear();
      this._menuTimers.forEach((timer) => clearTimeout(timer));
      this._menuTimers.clear();

      this.cleanupMenuItems(document);
      Arcturus.logger.log("🛑 [MenuModule] Animations disabled.");
    }

    destroy() {
      this.stop();
    }
  }

  // ========== ArcturusTabSwitcherModule ==========
  /** The Ctrl+Tab panel: see-through previews, size, position and shortcut. */
  class ArcturusTabSwitcherModule {
    async init() {
      await Arcturus.ready;
      void window.ctrlTab; // Zen loads its tab switcher code on first use
      this.keepTransparency();
      Arcturus.watch(
        [
          "arcturus-switcher-tabs",
          "arcturus-switcher-size",
          "arcturus-switcher-title-size",
        ],
        () => this.updateSize(),
      );
      this.centerOnWindow();
      this.addShortcut();
      this.shieldPage();
    }

    /** Capture pages with transparency instead of on white. */
    keepTransparency() {
      const { tabPreviews } = window;
      const originalCapture = tabPreviews.capture;
      tabPreviews.capture = async function (tab, shouldCache) {
        if (Arcturus.getPref("arcturus-switcher-transparent")) {
          const browser = tab.linkedBrowser;
          const uri = browser.currentURI.spec;
          const canvas = PageThumbs.createCanvas(window);
          canvas.mozOpaque = false;
          try {
            if (await PageThumbs.captureTabPreviewThumbnail(browser, canvas)) {
              if (shouldCache) {
                tab.__thumbnail = canvas;
                tab.__thumbnail_lastURI = uri;
              }
              return canvas;
            }
          } catch (err) {
            Arcturus.logger.warn(`[TabSwitcher] Could not capture a tab: ${err}`);
          }
        }
        return originalCapture.call(this, tab, shouldCache);
      };
      Arcturus.onStop(() => (tabPreviews.capture = originalCapture));
    }

    updateSize() {
      const tabs = Math.max(4, Arcturus.getPref("arcturus-switcher-tabs"));
      const { ctrlTab } = window;
      ctrlTab.previewsPerRow = tabs;
      Services.prefs
        .getDefaultBranch("")
        .setIntPref("browser.ctrlTab.maxPreviews", tabs);
      // Firefox makes previews smaller when more fit in a row. This cancels
      // that. At a scale of 1, the row is as wide as the screen.
      const size = Arcturus.getPref("arcturus-switcher-size") / 100;
      const { style } = ctrlTab.panel;
      style.setProperty(
        "--arcturus-switcher-scale",
        Math.min((tabs / 10) * size, 1),
      );
      style.setProperty(
        "--arcturus-switcher-title",
        Arcturus.getPref("arcturus-switcher-title-size") / 100,
      );
    }

    /** Center on the window instead of the screen, while it fits in it. */
    centerOnWindow() {
      const { panel } = window.ctrlTab;
      const open = panel.openPopupAtScreen;
      panel.openPopupAtScreen = function (...args) {
        this.style.translate = "";
        open.apply(this, args);
        const { width, height } = this.getBoundingClientRect(); // as seen, scaled
        if (
          !Arcturus.getPref("arcturus-switcher-center") ||
          width > innerWidth ||
          height > innerHeight
        )
          return;
        // The real, unscaled panel is wider and has to stay on the screen...
        const x = mozInnerScreenX + (innerWidth - this.offsetWidth) / 2;
        const max = screen.availLeft + screen.availWidth - this.offsetWidth;
        this.moveTo(
          Math.max(screen.availLeft, Math.min(x, max)),
          mozInnerScreenY + (innerHeight - this.offsetHeight) / 2,
        );
        // ...so shift what is drawn in it by whatever is still missing.
        const now = this.getBoundingClientRect();
        const dx = innerWidth / 2 - (now.left + now.width / 2);
        const dy = innerHeight / 2 - (now.top + now.height / 2);
        this.style.translate = `${dx}px ${dy}px`;
      };
      Arcturus.onStop(() => delete panel.openPopupAtScreen);
    }

    /** arcturus-switcher-shortcut: 0 Ctrl+Tab, 1 Option+Tab, 2 both. Windows and
     * Linux keep Alt+Tab for themselves. */
    addShortcut() {
      const { ctrlTab } = window;
      const shortcut = () =>
        AppConstants.platform === "macosx"
          ? Arcturus.getPref("arcturus-switcher-shortcut")
          : 0;
      const { onKeyDown } = ctrlTab;
      ctrlTab.onKeyDown = function (event) {
        if (shortcut() !== 1) onKeyDown.call(this, event);
      };
      Arcturus.onStop(() => (ctrlTab.onKeyDown = onKeyDown));
      const options = { capture: true, signal: Arcturus.signal };
      window.addEventListener(
        "keydown",
        (event) => {
          if (event.key !== "Tab" || shortcut() === 0) return;
          ctrlTab.init(); // off when Ctrl+Tab was set to show no previews
          if (!event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          event.stopImmediatePropagation();
          if (ctrlTab.isOpen) ctrlTab.advanceFocus(!event.shiftKey);
          else if (ctrlTab.tabCount > 1) ctrlTab.open();
        },
        options,
      );
      window.addEventListener(
        "keyup",
        (event) => {
          if (event.key === "Alt" && ctrlTab.isOpen && shortcut() !== 0)
            ctrlTab.pick();
        },
        options,
      );
    }

    /** Blur the page behind the scaled panel, and keep clicks off it. */
    shieldPage() {
      const { panel } = window.ctrlTab;
      const shield = document.createElement("div");
      shield.id = "arcturus-ctrltab-background-above";
      Object.assign(shield.style, {
        position: "absolute",
        zIndex: 2147483646,
        display: "none",
      });
      document.getElementById("browser").append(shield);
      const place = () => {
        const { top, left, width, height } = panel.getBoundingClientRect();
        Object.assign(shield.style, {
          top: `${top}px`,
          left: `${left}px`,
          width: `${width}px`,
          height: `${height}px`,
          display: panel.state === "open" ? "block" : "none",
        });
      };
      const { signal } = Arcturus;
      panel.addEventListener("popupshown", place, { signal });
      panel.addEventListener("popuphidden", place, { signal });
      const observer = new ResizeObserver(place);
      observer.observe(panel);
      Arcturus.onStop(() => {
        observer.disconnect();
        shield.remove();
      });
    }
  }

  // ========== ArcturusSteadyIconsModule ==========
  /** Keeps tab icons from vanishing or changing color while a page loads. */
  class ArcturusSteadyIconsModule {
    async init() {
      await Arcturus.ready;
      this.keepWhileLoading();
      this.waitForLastIcon();
    }

    /**
     * Zen clears the icon when the page finishes before the site has set its
     * own; put it back until the new one arrives. If there is still none after
     * 5 seconds, the site has no icon: clear it.
     */
    keepWhileLoading() {
      const timers = new WeakMap();
      const observer = new MutationObserver((records) => {
        for (const { target: tab, oldValue } of records) {
          if (!oldValue || tab.hasAttribute("image") || !tab.isConnected)
            continue;
          tab.setAttribute("image", oldValue);
          clearTimeout(timers.get(tab));
          const timer = setTimeout(() => {
            if (
              tab.getAttribute("image") === oldValue &&
              !tab.hasAttribute("pending") &&
              !tab.hasAttribute("busy") &&
              !tab.linkedBrowser?.mIconURL
            ) {
              tab.removeAttribute("image");
              observer.takeRecords(); // do not put it back this time
            }
          }, 5000);
          timers.set(tab, timer);
        }
      });
      Arcturus.watch(["arcturus-steady-icons"], () => {
        if (Arcturus.getPref("arcturus-steady-icons"))
          observer.observe(gBrowser.tabContainer, {
            subtree: true,
            attributeFilter: ["image"],
            attributeOldValue: true,
          });
        else observer.disconnect();
      });
      Arcturus.onStop(() => observer.disconnect());
    }

    /**
     * Some sites (GitHub) set a dark icon first and swap it for the white one
     * a moment later. Wait a little and use only the last icon the site sent.
     * Once it is known, show it as soon as a page of the site opens.
     */
    waitForLastIcon() {
      const originalSetIcon = gBrowser.setIcon;
      const waiting = new WeakMap();
      const settled = new WeakSet(); // tabs whose page has changed its icon
      const shown = new WeakMap(); // tab → its icon, as given to setIcon
      const known = new Map(); // site → its last icon

      gBrowser.setIcon = function (tab, ...args) {
        const browser = tab.linkedBrowser;
        const site = browser.currentURI?.prePath;
        const [icon] = args;
        const apply = () => {
          waiting.delete(tab);
          // Zen also gives a restored tab the icon it had.
          const isSiteIcon =
            args.length > 1 ||
            (icon && !tab.zenStaticIcon && site?.startsWith("http"));
          if (isSiteIcon && icon !== known.get(site)) {
            known.set(site, icon);
            settled.add(tab);
          }
          // Drawing the same icon again would make it blink.
          if (icon && icon === shown.get(tab) && tab.hasAttribute("image")) {
            browser.mIconURL = icon;
            return;
          }
          shown.set(tab, icon);
          originalSetIcon.call(this, tab, ...args);
          // Zen gives the border the site's raw file, which can be black. Use
          // the same icon as the tab.
          if (tab.hasAttribute("zen-essential"))
            gZenPinnedTabManager.setEssentialTabIcon(tab);
        };

        const previous = waiting.get(tab);
        // Set by Zen itself, not by a site, or already known: no need to wait.
        if (
          args.length < 2 ||
          icon === known.get(site) ||
          !Arcturus.getPref("arcturus-steady-icons")
        ) {
          clearTimeout(previous?.timer);
          apply();
          return;
        }
        if (previous) {
          previous.apply = apply;
          return;
        }
        const wait = Arcturus.getPref("arcturus-icon-wait");
        const entry = { apply };
        entry.timer = setTimeout(
          () => tab.isConnected && entry.apply(),
          // The site's icon is already showing. Firefox can take 3 seconds to
          // see that the site has changed the one it sent first.
          known.has(site) && !settled.has(tab) ? Math.max(wait, 4000) : wait,
        );
        waiting.set(tab, entry);
      };
      // Tabs that were there first, as after an update.
      for (const tab of gBrowser.tabs) {
        const { mIconURL, currentURI } = tab.linkedBrowser;
        if (!mIconURL || tab.zenStaticIcon) continue;
        shown.set(tab, mIconURL);
        if (currentURI.spec.startsWith("http"))
          known.set(currentURI.prePath, mIconURL);
      }
      const listener = {
        onLocationChange(browser, { isTopLevel }, _request, { prePath }, flags) {
          const tab = gBrowser.getTabForBrowser(browser);
          if (!tab || !isTopLevel) return;
          settled.delete(tab);
          if (flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT)
            return;
          // An icon still waiting was for the page before.
          clearTimeout(waiting.get(tab)?.timer);
          waiting.delete(tab);
          const icon = known.get(prePath);
          if (icon && Arcturus.getPref("arcturus-steady-icons"))
            gBrowser.setIcon(tab, icon);
        },
      };
      gBrowser.addTabsProgressListener(listener);
      Arcturus.onStop(() => {
        gBrowser.removeTabsProgressListener(listener);
        gBrowser.setIcon = originalSetIcon;
      });
    }
  }

  // ========== ArcturusEssentialsIconModule ==========
  /**
   * Icons have different shapes and empty margins, so some look smaller.
   * Measure the visible part of each, and how much it must grow to take up the
   * area of a full square; essentials.css limits and applies it.
   */
  class ArcturusEssentialsIconModule {
    static SIZE = 32;

    init() {
      gBrowser.tabContainer.addEventListener(
        "load",
        ({ target }) => this.measure(target),
        { capture: true, signal: Arcturus.signal },
      );
      const measureAll = (root) => {
        for (const icon of root.querySelectorAll(".tab-icon-image"))
          this.measure(icon);
      };
      // A tab can become an Essential after its icon has loaded.
      const observer = new MutationObserver((records) => {
        for (const { target } of records) measureAll(target);
      });
      observer.observe(gBrowser.tabContainer, {
        subtree: true,
        attributeFilter: ["zen-essential"],
      });
      Arcturus.onStop(() => observer.disconnect());
      measureAll(gBrowser.tabContainer);
    }

    measure(icon) {
      if (
        !icon.matches?.("[zen-essential] .tab-icon-image") ||
        !icon.naturalWidth
      )
        return;
      const { SIZE } = ArcturusEssentialsIconModule;
      const data = iconPixels(icon, SIZE);
      const columns = new Set();
      const rows = new Set();
      for (let i = 0; i < SIZE * SIZE; i++) {
        if (data[i * 4 + 3] > 40) {
          columns.add(i % SIZE);
          rows.add(Math.floor(i / SIZE));
        }
      }
      const length = (set) => Math.max(...set) - Math.min(...set) + 1;
      const scale = columns.size
        ? SIZE / Math.sqrt(length(columns) * length(rows))
        : 1;
      icon.style.setProperty(
        "--arcturus-icon-scale",
        `${Math.round(scale * 100)}%`,
      );
    }
  }

  // ========== ArcturusWindowBackgroundModule ==========
  /**
   * Keeps the hole in the page (window-background.css) exactly under the
   * sidebar and the Library, at any width and while they slide.
   */
  class ArcturusWindowBackgroundModule {
    init() {
      this.page = document.getElementById("zen-tabbox-wrapper");
      this.sidebar = document.getElementById("navigator-toolbox");
      this.titlebar = document.getElementById("titlebar");
      this.shareWidth();
      this.followSidebar();
      this.followLibrary();
    }

    shareWidth() {
      const observer = new ResizeObserver(([{ borderBoxSize }]) =>
        this.page.style.setProperty(
          "--arcturus-sidebar-width",
          `${borderBoxSize[0].inlineSize}px`,
        ),
      );
      observer.observe(this.titlebar, { box: "border-box" });
      Arcturus.onStop(() => observer.disconnect());
    }

    /** Copy the speed and curve of Zen's slide. */
    followSidebar() {
      const { page, sidebar } = this;
      sidebar.addEventListener("transitionrun", (event) => {
        if (event.target !== sidebar || event.propertyName !== "translate")
          return;
        const find = (element, property) =>
          element
            .getAnimations()
            .find((animation) => animation.transitionProperty === property);
        const slide = find(sidebar, "translate");
        const hole = find(page, "clip-path");
        if (slide && hole) {
          const { duration, easing } = slide.effect.getTiming();
          hole.effect.updateTiming({ duration, easing });
        }
      }, { signal: Arcturus.signal });
    }

    /**
     * Zen moves the Library frame by frame, over the sidebar if that is open.
     * Cover both, so the sidebar keeps its background until the Library is
     * there.
     */
    followLibrary() {
      const { page, titlebar } = this;
      const library = document.querySelector("zen-library");
      if (!library) return;
      const root = document.documentElement;
      const observer = new MutationObserver(() => {
        const away =
          root.getAttribute("zen-compact-mode") === "true" &&
          library.hasAttribute("open") &&
          new DOMMatrix(getComputedStyle(library).transform).m41;
        if (away) {
          const { left: start, right: end } = page.getBoundingClientRect();
          let { left, right } = library.getBoundingClientRect();
          const bar = titlebar.getBoundingClientRect();
          if (bar.right > start && bar.left < end) {
            // Up to the sidebar's outer edge, not the window's.
            const inner = root.hasAttribute("zen-right-side")
              ? Math.min
              : Math.max;
            left = inner(left, bar.left);
            right = inner(right, bar.right);
          }
          page.style.setProperty("--hole-left", `${left - start}px`);
          page.style.setProperty("--hole-right", `${right - start}px`);
        } else {
          page.style.removeProperty("--hole-left");
          page.style.removeProperty("--hole-right");
        }
      });
      observer.observe(library, { attributeFilter: ["style", "open"] });
      Arcturus.onStop(() => observer.disconnect());
    }
  }

  // ========== ArcturusShortAddressModule ==========
  /**
   * After editing the address in the sidebar, show the short address again.
   * Zen shortens it just before the field counts as closed, so it stayed long.
   */
  class ArcturusShortAddressModule {
    init() {
      const observer = new MutationObserver(() => {
        if (
          gURLBar.hasAttribute("breakout-extend") ||
          gURLBar.getAttribute("pageproxystate") !== "valid"
        )
          return;
        gURLBar.setURI();
        // Zen isn't told that the short address fits, and would keep fading
        // its edge.
        const { scrollWidth, clientWidth } = gURLBar.inputField;
        gURLBar._overflowing = scrollWidth > clientWidth;
        gURLBar.updateTextOverflow();
      });
      observer.observe(gURLBar, { attributeFilter: ["breakout-extend"] });
      Arcturus.onStop(() => observer.disconnect());
    }
  }

  // ========== ArcturusPinnedTabsModule ==========
  /**
   * Loads the pinned tabs left waiting at startup, as they become visible: a
   * workspace's when it opens, a folder's when it unfolds. Zen reads its own
   * option before mods run, so the tabs are woken here.
   */
  class ArcturusPinnedTabsModule {
    async init() {
      await Arcturus.ready;
      await SessionStore.promiseAllWindowsRestored;
      // Later windows would wake tabs that were unloaded since. So would this one
      // after an update, without the list it keeps.
      if (window !== Services.wm.getEnumerator("navigator:browser").getNext())
        return;
      const onClick = "browser.sessionstore.restore_pinned_tabs_on_demand";
      const otherSpaces = "arcturus-load-other-workspaces";
      const closedFolders = "arcturus-load-closed-folders";
      let waiting =
        window.arcturusWaitingTabs ??
        gZenWorkspaces.allStoredTabs.filter(
          (tab) => tab.pinned && tab.hasAttribute("pending"),
        );
      const load = () => {
        if (Arcturus.getPref(onClick)) return;
        const anySpace = Arcturus.getPref(otherSpaces);
        const anyFolder = Arcturus.getPref(closedFolders);
        // tab.visible is about folders only, not about the workspace.
        const ready = (tab) =>
          tab.isConnected &&
          (anySpace ||
            tab.hasAttribute("zen-essential") ||
            tab.getAttribute("zen-workspace-id") ===
              gZenWorkspaces.activeWorkspace) &&
          (anyFolder || tab.visible);
        waiting.filter(ready).forEach((tab) => gBrowser.insertBrowser(tab));
        waiting = waiting.filter((tab) => !ready(tab));
      };
      Arcturus.watch([onClick, otherSpaces, closedFolders], load);
      gZenWorkspaces.addChangeListeners(load);
      Arcturus.onStop(() => {
        gZenWorkspaces.removeChangeListeners(load);
        window.arcturusWaitingTabs = waiting;
      });
      window.addEventListener("TabGroupExpand", load, {
        signal: Arcturus.signal,
      });
    }
  }

  // ========== ArcturusTabSweeperModule ==========
  /**
   * Closes or unloads tabs that have not been used for a while. Essentials,
   * pinned tabs, the open tabs and pages that ask before closing (unsaved text)
   * are always kept.
   */
  class ArcturusTabSweeperModule {
    async init() {
      await Arcturus.ready;
      if (PrivateBrowsingUtils.isWindowPrivate(window)) return;
      Arcturus.watch(["arcturus-sweep-enabled", "arcturus-sweep-interval"], () => {
        clearInterval(this.timer);
        if (!Arcturus.getPref("arcturus-sweep-enabled")) return;
        const minutes = Math.max(1, Arcturus.getPref("arcturus-sweep-interval"));
        this.timer = setInterval(() => this.sweep(), minutes * 60_000);
      });
    }

    sweep() {
      const hours = Math.max(1, Arcturus.getPref("arcturus-sweep-hours"));
      const oldest = Date.now() - hours * 3_600_000;
      const unload = Arcturus.getPref("arcturus-sweep-action") === 1;
      const sites = Arcturus.getPref("arcturus-sweep-keep-sites")
        .toLowerCase()
        .split(/[\s,]+/)
        // Also as https://site/page, www.site or *.site
        .map((site) => site.replace(/^\w+:\/\/|\/.*/g, "").replace(/^(\*|www)\./, ""))
        .filter(Boolean);
      const others = [...Services.wm.getEnumerator("navigator:browser")].filter(
        (win) => win !== window,
      );
      // Zen's gBrowser.tabs only has the current workspace.
      const tabs = window.gZenWorkspaces?.allStoredTabs ?? gBrowser.tabs;
      for (const tab of [...tabs]) {
        // Zen shows a tab in every window, and closing one closes them all.
        const copies = others
          .map((win) => win.document.getElementById(tab.id))
          .filter(Boolean);
        if (
          [tab, ...copies].some(
            (copy) => copy.lastAccessed > oldest || this.isKept(copy, sites),
          )
        )
          continue;
        if (!unload) gBrowser.removeTab(tab, { animate: false });
        else if (!tab.hasAttribute("pending")) gBrowser.discardBrowser(tab);
      }
    }

    isKept(tab, sites) {
      if (
        !tab.isConnected ||
        tab.closing ||
        tab.selected ||
        tab.multiselected ||
        tab.pinned ||
        tab.splitView ||
        tab.hasAttribute("zen-essential") ||
        tab.hasAttribute("zen-empty-tab") ||
        tab.hasAttribute("glance-id") ||
        tab.hasAttribute("pictureinpicture") ||
        this.asksBeforeClosing(tab.linkedBrowser)
      )
        return true;
      if (tab.group && Arcturus.getPref("arcturus-sweep-keep-folders")) return true;
      if (tab.userContextId && Arcturus.getPref("arcturus-sweep-keep-containers"))
        return true;
      if (
        (tab.soundPlaying || tab.hasAttribute("sharing")) &&
        Arcturus.getPref("arcturus-sweep-keep-audible")
      )
        return true;
      let host = "";
      try {
        host = tab.linkedBrowser.currentURI.displayHost;
      } catch {} // about: pages have no host
      return sites.some((site) => host === site || host.endsWith(`.${site}`));
    }

    /**
     * Unloaded tabs have no page to ask, and Zen always says yes for its own
     * pages, which have nothing to lose.
     */
    asksBeforeClosing(browser) {
      return (
        !!browser?.browsingContext &&
        browser.isRemoteBrowser &&
        browser.hasBeforeUnload
      );
    }

    destroy() {
      clearInterval(this.timer);
    }
  }

  // ========== ArcturusSearchSuggestionsModule ==========
  /**
   * Hidden suggestion rows would still take arrow-key selection, so the
   * toggle switches Firefox's own address bar search suggestions instead.
   */
  class ArcturusSearchSuggestionsModule {
    async init() {
      await Arcturus.ready;
      const pref = "browser.urlbar.suggest.searches";
      const sync = (changed) => {
        if (Arcturus.getPref("arcturus-hide-search-suggestions"))
          Services.prefs.setBoolPref(pref, false);
        else if (changed) Services.prefs.clearUserPref(pref);
      };
      // Startup only enforces the toggle; turning it off restores Firefox's
      // value.
      sync(false);
      Arcturus.watch(["arcturus-hide-search-suggestions"], () => sync(true), {
        now: false,
      });
    }
  }

  // ========== ArcturusSearchIconsModule ==========
  /**
   * The history keeps the first icon of a site, so GitHub's black logo and not
   * the white one it shows in the tab. In the address bar, invert the icons that
   * are all black on a dark bar, or all white on a light one.
   */
  class ArcturusSearchIconsModule {
    init() {
      gURLBar.addEventListener(
        "load",
        ({ target }) => {
          // Zen's own icons already follow the text.
          if (target.localName !== "img" || target.src.startsWith("chrome:"))
            return;
          const lightText = InspectorUtils.colorToRGBA(
            getComputedStyle(target.parentNode).color,
          ).r > 128;
          const data = iconPixels(target, 16);
          let visible = false;
          for (let i = 0; i < data.length && !visible; i += 4) {
            const [r, g, b, a] = data.subarray(i, i + 4);
            visible =
              a >= 128 &&
              (lightText ? Math.max(r, g, b) >= 70 : Math.min(r, g, b) <= 200);
          }
          target.toggleAttribute("arcturus-invert", !visible);
        },
        { capture: true, signal: Arcturus.signal },
      );
    }
  }

  // ========== ArcturusSiteSearchModule ==========
  /**
   * Zen searches a site when you type its name and press Tab. Firefox offers the
   * search of the site you are on. This makes them one: a tag at the end of the bar
   * names the site, and Tab highlights it in the site's color. The site you are on
   * is searched in the page itself where it can, so it swaps its content as with
   * its own search bar, and Enter alone can use it. The blank bar names the web
   * search that Enter does otherwise. While you type, the bar adds the end of the
   * last search on the site that starts the same, and Tab types it.
   */
  class ArcturusSiteSearchModule {
    /** That last search, whole. */
    lastSearch = "";
    /** Whether you went to the site with Tab, so it stays chosen as you type. */
    onSite = false;
    /** What you typed to name a site, which Tab brings back. */
    named = "";

    /** Whether Tab went past the site you named, to the results of that. */
    set pastSite(value) {
      gURLBar.toggleAttribute("arcturus-past-site", value);
    }

    get pastSite() {
      return gURLBar.hasAttribute("arcturus-past-site");
    }

    async init() {
      await Arcturus.ready;
      const { ActionsProviderContextualSearch: provider } =
        ChromeUtils.importESModule(
          "moz-src:///browser/components/urlbar/ActionsProviderContextualSearch.sys.mjs",
        );
      this.addTag();
      this.namePlaceholder();
      this.moveByRow();
      const { pickElement } = gURLBar;
      gURLBar.pickElement = async (element, event) => {
        const modified =
          event?.altKey || event?.ctrlKey || event?.metaKey || event?.shiftKey;
        const enter =
          event?.key === "Enter" &&
          !modified &&
          gURLBar.controller.userSelectionBehavior === "none" &&
          this.entersSite(gURLBar.view.getResultFromElement(element));
        if (enter || element?.closest('[data-action="contextual-search"]')) {
          const ending = event?.key === "Enter" ? "" : this.ending.textContent;
          const searchString = (gURLBar.value + ending).trim();
          const query = {
            searchString,
            trimmedSearchString: searchString,
            isPrivate: gURLBar.isPrivate,
          };
          // In this tab, even when the bar was opened for a new one.
          const where = modified
            ? gURLBar.controller.whereToOpen(event)
            : "current";
          // Another tab can be open by the time the page has answered.
          const targetBrowser = gBrowser.selectedBrowser;
          // Firefox would load the results over the page.
          const openLinkIn = async (url, _where, options) => {
            if (modified || !(await this.searchInPage(url, searchString)))
              window.openLinkIn(url, where, { ...options, targetBrowser });
          };
          const browserWindow = new Proxy(window, {
            get: (target, key) =>
              key === "openLinkIn" ? openLinkIn : target[key],
          });
          const controller = { browserWindow, input: gURLBar };
          const [offer] = (await provider.queryActions(query, controller)) ?? [];
          if (offer?.key === "contextual-search") {
            // As after any result, or Zen brings the typed text back next time.
            gURLBar._zenHandleUrlbarClose?.(true, true);
            gURLBar.view.close();
            gURLBar.handleRevert();
            gBrowser.selectedBrowser.focus();
            await provider.pickAction(query, controller, "urlbar");
            return;
          }
        }
        pickElement.call(gURLBar, element, event);
      };
      // Enter can come before the results of what you typed after Tab, and
      // Firefox would search the web for it.
      const { handleNavigation } = gURLBar;
      gURLBar.handleNavigation = (options) => {
        const { blankSearch, offer } = this;
        if (options.event?.key === "Enter") {
          if (offer?.hasAttribute("selected"))
            return gURLBar.pickElement(offer, options.event);
          // Nothing to search the site for yet.
          if (blankSearch) return;
        }
        handleNavigation.call(gURLBar, options);
      };
      // Firefox completes the addresses you visit most. Your text stays as it
      // is, over the row of that address in the list, also back on that row. So
      // do the "@" shortcuts.
      gURLBar._autofillFirstResult = () => {};
      gURLBar._autofillValue = () => {
        const { value, _lastSearchString } = gURLBar;
        if (value !== _lastSearchString) gURLBar.value = _lastSearchString;
      };
      // It leaves that row out after you delete or paste, so as not to complete
      // your text again.
      const { startQuery } = gURLBar;
      gURLBar.startQuery = (options = {}) => {
        const { event, allowAutofill } = options;
        return startQuery.call(gURLBar, {
          ...options,
          allowAutofill:
            event?.type === "input"
              ? gURLBar._maybeAutofillPlaceholder(gURLBar.value)
              : allowAutofill,
        });
      };
    }

    /** Whether Enter on this result, a web search, goes to the site instead. */
    entersSite(result) {
      return !!(
        result?.heuristic &&
        result.payload.engine &&
        !gURLBar.searchMode &&
        (this.onSite || Arcturus.getPref("arcturus-site-search-enter"))
      );
    }

    /** Whether a site or a search engine is chosen, with no words yet. */
    get blankSearch() {
      const { searchMode, value } = gURLBar;
      const { zenSiteSearch, engineName } = searchMode ?? {};
      return (zenSiteSearch || engineName) && !value.trim();
    }

    get offer() {
      return gURLBar.view.panel.querySelector(
        '[data-action="contextual-search"]',
      );
    }

    /** Stand for the two searches' rows, which urlbar.css hides, in the bar. */
    addTag() {
      const { view } = gURLBar;
      const zenHint = (this.hint = document.getElementById(
        "zen-site-search-hint",
      ));
      const zenTag = document.getElementById("urlbar-search-mode-indicator");
      // Zen's have no icon. Its hint finds its own parts as the first and last.
      this.hintIcon = document.createElement("img");
      zenHint.lastElementChild.before(this.hintIcon);
      this.tagIcon = document.createElement("img");
      zenTag.prepend(this.tagIcon);

      const tag = (this.tag = document.createElement("div"));
      tag.id = "arcturus-site-search";
      const icon = document.createElement("img");
      const hint = document.createElement("span");
      const key = document.createElement("kbd");
      document.l10n.setAttributes(key, "zen-site-search-hint-key");
      tag.append(icon, hint, key);
      zenHint.addEventListener(
        "mousedown",
        (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.enterNamedSite();
        },
        { capture: true, signal: Arcturus.signal },
      );
      // Keep the focus in the bar, or its list would close before the click.
      tag.addEventListener("mousedown", (event) => event.preventDefault());
      tag.addEventListener("click", (event) =>
        gURLBar.pickElement(this.offer, event),
      );
      zenHint.after(tag);
      this.ending = document.createElement("span");
      this.ending.id = "arcturus-search-ending";
      gURLBar.querySelector(".urlbar-input-box").append(this.ending);
      for (const [type, listener] of [
        ["input", () => (this.pastSite = false)],
        ["input", this.showEnding],
        ["input", this.updateZenTags],
        ["keyup", this.updateZenTags],
        ["searchmodechanged", this.updateZenTags],
      ])
        gURLBar.addEventListener(type, listener, { signal: Arcturus.signal });
      gURLBar.controller.addListener(this);

      const { onQueryResults } = view;
      view.onQueryResults = (context) => {
        onQueryResults.call(view, context);
        const { offer } = this;
        if (offer) {
          icon.src = offer.querySelector("img").src;
          const { engine } = view
            .getResultFromElement(offer)
            .payload.actionsResults.find(
              (action) => action.key === "contextual-search",
            ).l10nArgs;
          hint.textContent = `Search in ${engine}`;
          // Removed if Zen has none for the site.
          gURLBar.style.setProperty(
            "--arcturus-site-color",
            ZenSiteSearch.match("", this.siteOnScreen)?.color ?? "",
          );
        }
        const [first] = context.results;
        gURLBar.toggleAttribute(
          "arcturus-searches-web",
          !!(first?.heuristic && first.payload.engine),
        );
        gURLBar.toggleAttribute(
          "arcturus-enter-searches-site",
          !!offer && this.entersSite(first),
        );
        this.findLastSearch(context, offer);
      };
    }

    get siteOnScreen() {
      return Services.eTLD.getSchemelessSite(gBrowser.currentURI);
    }

    /** The site Zen searches now, from its own list. */
    get zenSite() {
      const id = gURLBar.searchMode?.zenSiteSearch;
      return id && ZenSiteSearch.getById(id);
    }

    /** The one offered: its name, its address, or the start of that. */
    get namedSite() {
      const { value, view } = gURLBar;
      const address = view.queryContext?.results[0]?.autofill?.value;
      const starts = value && address?.startsWith(value.toLowerCase());
      return ZenSiteSearch.match(value, starts ? address : value);
    }

    /** As Zen does, but the results stay until you type. */
    enterNamedSite() {
      const { namedSite } = this;
      this.named = gURLBar.value;
      gURLBar.searchMode = namedSite.engineName
        ? { engineName: namedSite.engineName, isPreview: false }
        : {
            source: SITE_SEARCH,
            zenSiteSearch: namedSite.id,
            isPreview: false,
          };
      gURLBar.value = "";
      gURLBar.userTypedValue = "";
      gURLBar.view.clearSelection();
    }

    /** Whether the list is still that of what you typed to name the site. */
    get keptResults() {
      const { view, searchMode } = gURLBar;
      return searchMode && this.named && !view.queryContext?.searchMode;
    }

    /** Back to what you typed, or on to its results. */
    async leaveNamedSite(reverse) {
      const { view } = gURLBar;
      gURLBar.value = this.named;
      this.pastSite = !reverse;
      gURLBar.searchMode = null;
      if (!view.queryContext?.searchMode) view.selectedRowIndex = 0;
      else {
        gURLBar.startQuery();
        await gURLBar.lastQueryContextPromise;
      }
      const [first] = view.queryContext?.results ?? [];
      if (!this.pastSite) this.updateZenTags();
      // The first is the site's own page, or a hidden web search.
      else if (first?.autofill) gURLBar.value = first.payload.url;
      else view.selectBy(1);
    }

    /** From the address bar, after Zen's hint has changed. */
    onQueryResults() {
      this.updateZenTags();
    }

    /** Whether Zen's hint shows and what it says, and the logo on it or its tag. */
    updateZenTags = async () => {
      // On a result of the site you named: its tag stays.
      if (this.pastSite) return;
      const { hint, hintIcon, tagIcon, zenSite } = this;
      const { focused, searchMode } = gURLBar;
      const offered =
        focused && !searchMode && gURLBar.hasAttribute("breakout-extend");
      const site = offered ? this.namedSite : (zenSite ?? searchMode);
      // Zen needs the whole address in the bar to offer one, and says "Search
      // YouTube", too close to the "Search in" of the site you are on.
      hint.hidden = !offered || !site;
      if (!hint.hidden) {
        const label = hint.firstElementChild;
        label.dataset.name = site.engineName ?? site.name;
        label.textContent = `${label.dataset.name} Search`;
      }
      const icon = offered ? hintIcon : tagIcon;
      const src = site?.engineName
        ? await gURLBar.controller.engineStore
            .getEngineByName(site.engineName)
            ?.getIconURL()
        : site?.searchUrl && `page-icon:${ZenSiteSearch.urlFor(site, "")}`;
      if (src) icon.src = src;
      else icon.removeAttribute("src");
    };

    /** Zen's says "Search...", without the engine. */
    namePlaceholder() {
      const { _setPlaceholder } = gURLBar;
      gURLBar._setPlaceholder = async (name) => {
        _setPlaceholder.call(gURLBar, name);
        const engine = gURLBar.controller.engineStore.default?.name;
        if (!engine) return;
        const text = await document.l10n.formatValue(
          "urlbar-result-action-search-w-engine",
          { engine },
        );
        if (gURLBar.searchMode) return;
        gURLBar.inputField.removeAttribute("data-l10n-id");
        gURLBar.inputField.placeholder = text;
      };
      gURLBar.updatePlaceholder();
      gURLBar.addEventListener("searchmodechanged", this.onSearchMode, {
        signal: Arcturus.signal,
      });
    }

    /** Zen's list of actions has no text of its own, and is no web search. */
    onSearchMode = () => {
      if (gURLBar.inputField.dataset.l10nId === "undefined")
        document.l10n.setAttributes(
          gURLBar.inputField,
          "zen-singletoolbar-urlbar-placeholder-with-name",
        );
    };

    /** Only while the bar holds the start of it, not the address of a result. */
    showEnding = () => {
      const { value } = gURLBar;
      if (!value) this.onSite = false;
      this.ending.textContent =
        value && this.lastSearch.toLowerCase().startsWith(value.toLowerCase())
          ? this.lastSearch.slice(value.length)
          : "";
    };

    /** From the address bar, once its list closes. */
    onViewClose() {
      this.onSite = false;
      this.named = "";
      this.pastSite = false;
    }

    async findLastSearch(context, offer) {
      const { zenSite } = this;
      const text = context.searchString.toLowerCase();
      let found;
      if (
        (offer || zenSite) &&
        text &&
        gURLBar.hasAttribute("zen-floating-urlbar") &&
        Services.prefs.getBoolPref("browser.urlbar.suggest.history")
      ) {
        const db = await PlacesUtils.promiseLargeCacheDBConnection();
        await db.executeCached(
          `SELECT url FROM moz_places
           WHERE ${ON_SITE}
             AND url LIKE :pattern
           ORDER BY last_visit_date DESC`,
          {
            site: zenSite ? domainOf(zenSite) : this.siteOnScreen,
            // The rest can be written in several ways in an address.
            pattern: `%=${text.match(/^[a-z0-9]*/)[0]}%`,
          },
          (row, stop) => {
            found = [...new URL(row.getResultByName("url")).searchParams].find(
              ([name, value]) =>
                /^[kqs]$|keyword|query|search|term|text/i.test(name) &&
                value.toLowerCase().startsWith(text),
            );
            if (found) stop();
          },
        );
      }
      if (gURLBar.view.queryContext !== context) return;
      this.lastSearch = found?.[1] ?? "";
      this.showEnding();
    }

    /** Tab, Up and Down go to the next result, Left and Right to its buttons. */
    moveByRow() {
      const { view } = gURLBar;
      const { selectBy } = view;
      const place = () => {
        const stops = [
          ...(view.selectedElement
            ?.closest(".urlbarView-row")
            .querySelectorAll("[role=button], [selectable]") ?? []),
        ];
        return [stops.indexOf(view.selectedElement), stops.length - 1];
      };
      const next = (reverse) =>
        selectBy.call(view, 1, { reverse, userPressedTab: true });
      view.selectBy = (amount, options = {}) => {
        if (amount > 1) return selectBy.call(view, amount, options);
        if (this.keptResults) return this.leaveNamedSite(options.reverse);
        if (this.zenSite) {
          if (!options.reverse && this.ending.textContent) {
            gURLBar.value += this.ending.textContent;
            gURLBar.startQuery({ allowAutofill: false });
            return;
          }
          if (view.visibleRowCount > 1) next(options.reverse);
          // The first searches your words, but would show its address.
          if (view.selectedRowIndex === 0)
            gURLBar.value = view.queryContext.searchString;
          this.showEnding();
          return;
        }
        // Enter would search the site, so that is where the selection starts.
        const enters = gURLBar.hasAttribute("arcturus-enter-searches-site");
        const types = enters && !options.reverse && this.ending.textContent;
        if (enters) next();
        gURLBar.removeAttribute("arcturus-enter-searches-site");
        if (!types) {
          do next(options.reverse);
          while (
            place()[0] > 0 ||
            // The site you are on, whose tag is hidden while another is named,
            // or Firefox's own row for the search engine you named.
            (this.pastSite &&
              view.selectedRowIndex > 0 &&
              (this.offer?.hasAttribute("selected") || gURLBar.searchMode))
          );
        }
        if (this.pastSite && view.selectedRowIndex < 1) {
          this.pastSite = false;
          this.updateZenTags();
        }
        this.showEnding();
        const { onSite } = this;
        this.onSite = !!this.offer?.hasAttribute("selected");
        // Zen's animation, as for the sites it searches itself.
        if (this.onSite !== onSite)
          window.dispatchEvent(
            new CustomEvent("Zen:UrlbarSearchModeChanged", {
              detail: { searchMode: this.onSite },
            }),
          );
        if (this.onSite && this.ending.textContent) {
          gURLBar.value += this.ending.textContent;
          this.showEnding();
        }
      };
      const onKey = (event) => {
        const { altKey, ctrlKey, metaKey, shiftKey } = event;
        if (event.key === "Tab" && !altKey && !ctrlKey && !metaKey) {
          const back = shiftKey && view.selectedRowIndex === 0;
          // Zen would take the result Tab is on for a site you name.
          if (this.pastSite && !back) view.selectBy(1, { reverse: shiftKey });
          else if (this.pastSite || (this.named && this.blankSearch))
            this.leaveNamedSite(shiftKey);
          else if (!shiftKey && !this.hint.hidden && this.namedSite)
            this.enterNamedSite();
          else return;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        const right = event.key === "ArrowRight";
        if (
          !(right || event.key === "ArrowLeft") ||
          altKey || ctrlKey || metaKey || shiftKey ||
          !view.isOpen ||
          gURLBar.hasAttribute("arcturus-enter-searches-site")
        )
          return;
        const [at, last] = place();
        if (
          right
            ? at >= 0 &&
              at < last &&
              gURLBar.selectionStart === gURLBar.value.length
            : at > 0
        ) {
          next(!right);
          event.preventDefault();
          event.stopPropagation();
        }
      };
      gURLBar.addEventListener("keydown", onKey, {
        capture: true,
        signal: Arcturus.signal,
      });
    }

    /** Whether the page itself went to the results at this address. */
    async searchInPage(url, text) {
      const browser = gBrowser.selectedBrowser;
      const { currentURI } = browser;
      const wasLoading = browser.webProgress?.isLoadingDocument;
      const tried = await runInPage(browser, this.pageScript, url, text);
      const { filePath } = Services.io.newURI(url);
      for (let i = 0; tried && i < 20; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (
          (!wasLoading && browser.webProgress?.isLoadingDocument) ||
          (!browser.currentURI.equals(currentURI) &&
            browser.currentURI.filePath === filePath)
        )
          return true;
      }
      return false;
    }

    /** Runs in the page: uses its search field, or a link it handles itself. */
    pageScript = function ({ content }, url, text) {
      const { document, URL } = content;
      const { pathname, searchParams } = new URL(url);
      const name = [...searchParams].find(([, value]) => value === text)?.[0];
      const field =
        [...document.querySelectorAll("form input[name]")].find(
          (input) =>
            input.name === name &&
            new URL(input.form.action).pathname === pathname,
        ) ??
        [
          ...document.querySelectorAll(
            '[role="search"] input, input[type="search"]',
          ),
        ].find((input) => input.checkVisibility());
      if (field) {
        field.setUserInput(text);
        if (field.form) field.form.requestSubmit();
        else
          field.dispatchEvent(
            new content.KeyboardEvent("keydown", {
              key: "Enter",
              code: "Enter",
              keyCode: 13,
              bubbles: true,
              cancelable: true,
            }),
          );
        // Closes its suggestions, which would cover the page until the results.
        // Some sites open them without the focus, so tell the page it is gone.
        field.blur();
        field.dispatchEvent(new content.FocusEvent("focusout", { bubbles: true }));
        return true;
      }
      let handled = false;
      const link = document.createElement("a");
      link.href = url;
      document.body.append(link);
      content.addEventListener(
        "click",
        (event) => {
          handled = event.defaultPreventedByContent;
          event.preventDefault();
        },
        { mozSystemGroup: true, once: true },
      );
      link.click();
      link.remove();
      return handled;
    };

    destroy() {
      delete gURLBar.pickElement;
      delete gURLBar.handleNavigation;
      delete gURLBar._autofillFirstResult;
      delete gURLBar._autofillValue;
      delete gURLBar.startQuery;
      delete gURLBar.view.onQueryResults;
      delete gURLBar.view.selectBy;
      gURLBar.controller.removeListener(this);
      for (const part of [this.tag, this.ending, this.hintIcon, this.tagIcon])
        part?.remove();
      gURLBar.style.removeProperty("--arcturus-site-color");
      delete gURLBar._setPlaceholder;
      gURLBar.updatePlaceholder();
    }
  }

  // ========== ArcturusPopupBlurModule ==========
  /**
   * Popups are separate OS windows, so CSS cannot blur behind them. The
   * toggle switches on Windows 11's acrylic backdrop for popups instead.
   */
  class ArcturusPopupBlurModule {
    async init() {
      await Arcturus.ready;
      const { prefs } = Services;
      const pref = "widget.windows.mica.popups";
      // Firefox's default (2, auto) already enables the backdrop on Windows 11,
      // so only write the pref when the effective value disagrees: 0 turns it
      // off, and turning it back on drops that 0 (forcing 1 only if needed).
      const isOff = () => prefs.getIntPref(pref, 2) === 0;
      Arcturus.watch(["arcturus-blur-popups"], () => {
        if (!Arcturus.getPref("arcturus-blur-popups")) {
          if (!isOff()) prefs.setIntPref(pref, 0);
        } else if (isOff()) {
          prefs.clearUserPref(pref);
          if (isOff()) prefs.setIntPref(pref, 1);
        }
      });
    }
  }

  // ========== ArcturusEmptyPageModule ==========
  /**
   * Shows the time, a greeting and the weather on Zen's empty page. The
   * weather comes from Open-Meteo, for your location or the city you set. It is
   * off at first, and offered once.
   */
  class ArcturusEmptyPageModule {
    static WEATHER_AGE = 15 * 60_000;
    static OFFERED = "arcturus-weather-offered";
    // Open-Meteo's codes, up to and including the first number.
    static WEATHER = [
      [0, "clear", "sunny", "night-clear"],
      [1, "mostly clear", "mostly-sunny", "night-mostly-clear"],
      [2, "partly cloudy", "partly-sunny", "night-mostly-clear"],
      [3, "cloudy", "cloudy"],
      [48, "fog", "fog"],
      [55, "drizzle", "showers"],
      [57, "freezing drizzle", "freezing-rain"],
      [65, "rain", "rain"],
      [67, "freezing rain", "freezing-rain"],
      [77, "snow", "snow"],
      [82, "showers", "showers"],
      [86, "snow showers", "flurries"],
      [99, "thunderstorm", "thunderstorms"],
    ];
    // Where the computer lets Zen see its location.
    static LOCATION_SETTINGS = {
      macosx:
        "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices",
      win: "ms-settings:privacy-location",
    }[AppConstants.platform];

    async init() {
      await Arcturus.ready;
      const part = (name) => {
        const node = document.createElement("div");
        node.id = `arcturus-greeting${name}`;
        return node;
      };
      this.box = part("");
      this.time = part("-time");
      this.text = part("-text");
      this.weather = part("-weather");
      this.box.append(this.time, this.text, this.weather);
      document.getElementById("tabbrowser-tabbox").append(this.box);

      this.observer = new MutationObserver(() => this.update());
      this.observer.observe(document.documentElement, {
        attributeFilter: ["zen-has-empty-tab"],
      });
      Arcturus.watch(
        ["arcturus-empty-time", "arcturus-empty-time-format", "arcturus-empty-text"],
        () => this.update(),
        { now: false }, // the watch below does the first update
      );
      Arcturus.watch(
        ["arcturus-empty-city", "arcturus-empty-unit"],
        () => this.reload(),
      );
      Arcturus.watch(
        ["arcturus-empty-location"],
        () => {
          // Just turned on: the computer asks you right away, and its settings
          // open if it refuses. One window is enough for that.
          this.turnedOn =
            Arcturus.getPref("arcturus-empty-location") &&
            Services.wm.getMostRecentWindow("navigator:browser") === window;
          this.reload();
          if (this.turnedOn) this.loadWeather();
        },
        { now: false },
      );
      // macOS refuses in silence, but Firefox logs it: error 1 is a refusal.
      this.log = {
        observe: (entry) => {
          if (
            this.asking &&
            /position: .*kCLErrorDomain\D*1\b/.test(entry.message)
          )
            this.askLocation(true);
        },
      };
      Services.console.registerListener(this.log);
    }

    reload() {
      this.stopAsking();
      this.loaded = 0;
      this.weather.replaceChildren();
      this.update();
    }

    /** Runs when the empty page opens, then every minute while it is open. */
    update() {
      clearTimeout(this.timer);
      const root = document.documentElement;
      if (root.getAttribute("zen-has-empty-tab") !== "true") return;
      const now = new Date();
      this.time.textContent = Arcturus.getPref("arcturus-empty-time")
        ? clockTime(Arcturus.getPref("arcturus-empty-time-format"), now)
        : "";
      this.text.textContent = Arcturus.getPref("arcturus-empty-text")
        ? greeting(now)
        : "";
      this.loadWeather();
      this.timer = setTimeout(
        () => this.update(),
        60_000 - (Date.now() % 60_000),
      );
    }

    async loadWeather() {
      const located = Arcturus.getPref("arcturus-empty-location");
      const city = Arcturus.getPref("arcturus-empty-city").trim();
      const { WEATHER, WEATHER_AGE, OFFERED } = ArcturusEmptyPageModule;
      if (!located && !city) {
        if (Services.prefs.getBoolPref(OFFERED, false))
          this.weather.replaceChildren();
        else if (!this.weather.firstChild) this.offer();
        return;
      }
      if (Date.now() - this.loaded < WEATHER_AGE) return;
      Services.prefs.setBoolPref(OFFERED, true);
      const started = (this.loaded = Date.now());
      // No answer yet after 10 seconds: only show the button, as the computer
      // may still be asking you.
      this.asking = !city && setTimeout(() => this.askLocation(), 10_000);
      try {
        const { latitude, longitude } = await this.place(located, city);
        if (started !== this.loaded) return; // the settings changed meanwhile
        this.stopAsking();
        this.turnedOn = false;
        const { current, daily } = await this.get(
          "https://api.open-meteo.com/v1/forecast",
          {
            // To about 10 km: enough for the weather, and not an address.
            latitude: latitude.toFixed(1),
            longitude: longitude.toFixed(1),
            current: "temperature_2m,weather_code,is_day",
            daily: "temperature_2m_max,temperature_2m_min",
            temperature_unit: ["celsius", "fahrenheit"][
              Arcturus.getPref("arcturus-empty-unit")
            ],
            timezone: "auto",
            forecast_days: 1,
          },
        );
        if (started !== this.loaded) return; // the settings changed meanwhile
        const [, label, day, night = day] = WEATHER.find(
          ([code]) => current.weather_code <= code,
        );
        const degrees = (value) => `${Math.round(value)}°`;
        const icon = document.createElement("img");
        icon.src = `chrome://browser/skin/weather/${current.is_day ? day : night}.svg`;
        icon.alt = "";
        this.weather.replaceChildren(
          icon,
          `${degrees(current.temperature_2m)}, ${label}. High ${degrees(daily.temperature_2m_max[0])}, low ${degrees(daily.temperature_2m_min[0])}`,
        );
      } catch (err) {
        if (started === this.loaded) {
          this.stopAsking();
          this.weather.replaceChildren();
          // Only a location error has a code.
          if (err.code) this.askLocation(true);
          this.loaded = 0; // try again at the next update
        }
        Arcturus.logger.warn(`[EmptyPage] No weather: ${err.message ?? err}`);
      }
    }

    stopAsking() {
      clearTimeout(this.asking);
      this.asking = 0;
    }

    button(label, onClick) {
      const button = document.createElement("button");
      button.textContent = label;
      button.addEventListener("click", onClick);
      return button;
    }

    offer() {
      const { prefs } = Services;
      this.weather.replaceChildren(
        "Show the weather here?",
        this.button("Turn on", () =>
          prefs.setBoolPref("arcturus-empty-location", true),
        ),
        this.button("No thanks", () => {
          prefs.setBoolPref(ArcturusEmptyPageModule.OFFERED, true);
          this.weather.replaceChildren();
        }),
      );
    }

    /** Zen can't see your location: offer the settings that allow it. */
    askLocation(refused) {
      const { LOCATION_SETTINGS } = ArcturusEmptyPageModule;
      if (!LOCATION_SETTINGS) return;
      const open = () => {
        const uri = Services.io.newURI(LOCATION_SETTINGS);
        Cc["@mozilla.org/uriloader/external-protocol-service;1"]
          .getService(Ci.nsIExternalProtocolService)
          .getProtocolHandlerInfo(uri.scheme)
          .launchWithURI(uri);
      };
      this.weather.replaceChildren(
        this.button("Allow your location to see the weather", open),
        this.button("No thanks", () =>
          Services.prefs.setBoolPref("arcturus-empty-location", false),
        ),
      );
      if (!refused) return;
      this.stopAsking();
      if (this.turnedOn) open();
      this.turnedOn = false;
    }

    async get(url, query) {
      const response = await fetch(`${url}?${new URLSearchParams(query)}`, {
        credentials: "omit",
      });
      if (!response.ok) throw new Error(`${response.status}`);
      return response.json();
    }

    /** Where Zen says you are, or the city if it can't tell. */
    async place(located, city) {
      if (located)
        try {
          // navigator.geolocation would wait for a prompt made for websites.
          const geolocation = Cc["@mozilla.org/geolocation;1"].getService(
            Ci.nsISupports,
          );
          const { coords } = await new Promise((resolve, reject) =>
            geolocation.getCurrentPosition(
              resolve,
              reject,
              // Without a city, wait until you allow it.
              city ? { timeout: 10_000 } : {},
            ),
          );
          return coords;
        } catch (err) {
          if (!city) throw err;
        }
      const { results } = await this.get(
        "https://geocoding-api.open-meteo.com/v1/search",
        { name: city, count: 1 },
      );
      if (!results) throw new Error(`no city named "${city}"`);
      return results[0];
    }

    destroy() {
      clearTimeout(this.timer);
      this.stopAsking();
      if (this.log) Services.console.unregisterListener(this.log);
      this.observer?.disconnect();
      this.box?.remove();
    }
  }

  // ========== ArcturusSettingsPageModule ==========
  /**
   * Opens Arcturus's own settings page from its settings button in Sine's mod
   * list. Without this script, Sine's dialog still opens from the same
   * preferences.json. Every browser window listens; the first one to see the
   * click handles it and stops the rest.
   */
  class ArcturusSettingsPageModule {
    static URL = "chrome://sine/content/arcturus/arcturus/settings/settings.html";
    static PAGE = /^about:(?:preferences|settings)\b/;

    constructor() {
      this._pages = new Set();
      this._onClick = this._onClick.bind(this);
    }

    init() {
      try {
        // Sine versions without the sine: package cannot serve the page;
        // this throws there and Sine's dialog stays in use.
        Cc["@mozilla.org/chrome/chrome-registry;1"]
          .getService(Ci.nsIChromeRegistry)
          .convertChromeURL(Services.io.newURI(ArcturusSettingsPageModule.URL));
        Services.obs.addObserver(this, "document-element-inserted");
      } catch (err) {
        Arcturus.logger.warn(`⚠️ [SettingsPage] Using Sine's dialog: ${err}`);
        return;
      }
      // Settings pages that were open before this script ran: tabs, and the
      // <browser> in Zen's own Settings window.
      for (const win of Services.wm.getEnumerator(null)) {
        try {
          for (const browser of win.document.querySelectorAll("browser"))
            this.observe(browser.contentDocument);
        } catch {}
      }
    }

    observe(doc) {
      const page = doc?.defaultView;
      if (!page || !ArcturusSettingsPageModule.PAGE.test(doc.documentURI)) return;
      this._pages.add(page);
      page.addEventListener("click", this._onClick, true);
      if (doc.documentURI.endsWith("#sineMods")) this._reopenSineMods(page);
      page.addEventListener("unload", () => this._pages.delete(page), {
        once: true,
        signal: Arcturus.signal,
      });
    }

    /**
     * Settings opened at Sine's mods, as after a restart, look for that page
     * before Sine has added it, and show the first page instead. Go there once
     * it exists, and keep the wrong page out of sight until then.
     */
    _reopenSineMods(page) {
      if (page.document.getElementById("sineInstalledGroup")) return;
      const root = page.document.documentElement;
      const show = () => root.style.removeProperty("visibility");
      root.style.visibility = "hidden";
      page.setTimeout(show, 2000); // Sine did not add its page
      const observer = new page.MutationObserver(() => {
        if (!page.document.getElementById("sineInstalledGroup")) return;
        observer.disconnect();
        page.gotoPref("paneSineMods", "Initial").finally(show);
      });
      observer.observe(page.document, { childList: true, subtree: true });
    }

    _onClick(event) {
      const button = event.target?.closest?.(".sineItemConfigureButton");
      if (button?.closest(".sineItem")?.getAttribute("mod-id") !== "arcturus")
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Settings may be its own window; open the page in a browser window.
      const win =
        Services.wm.getMostRecentWindow("navigator:browser") || window;
      win.switchToTabHavingURI(ArcturusSettingsPageModule.URL, true);
      win.focus();
    }

    destroy() {
      try {
        Services.obs.removeObserver(this, "document-element-inserted");
      } catch {}
      for (const page of this._pages) {
        try {
          page.removeEventListener("click", this._onClick, true);
        } catch {}
      }
      this._pages.clear();
    }
  }

  // ========== ArcturusUpdateModule ==========
  /**
   * Sine asks for a restart after every update of a mod with scripts. Here the
   * new version takes over right away, so its notice asks only when the files
   * all windows share changed, or another mod with scripts was updated too.
   * Notices that ask for a restart stay until you restart or close them.
   * Sine only looks for updates when Zen starts and when its settings open, so
   * this also asks it to every hour.
   */
  class ArcturusUpdateModule {
    // In the notice itself, as it stays when Arcturus is turned off. The cross
    // shows on the corner while you point at the notice, and moves like Restart.
    static CLOSE_STYLE = `
      .sineToast {
        position: relative;
      }
      .sineToastManager .sineToast .arcturus-close {
        position: absolute;
        top: -8px;
        left: -8px;
        width: 22px;
        height: 22px;
        margin: 0;
        padding: 5px;
        border: none;
        border-radius: 50%;
        background: light-dark(#fafafa, #242424);
        color: light-dark(#242424, #fafafa);
        box-shadow: 0 2px 8px rgb(0 0 0 / 0.3);
        -moz-context-properties: fill;
        fill: currentcolor;
        transition:
          opacity 0.15s,
          transform 0.2s cubic-bezier(0.68, -0.55, 0.27, 1.55);

        &::before {
          content: "";
          display: block;
          height: 100%;
          background: url("chrome://global/skin/icons/close.svg") center / contain no-repeat;
        }
        &:hover {
          background: light-dark(#e2e2e2, #444);
          transform: scale(1.15);
        }
        &:active {
          transform: scale(0.95);
        }
      }
      .sineToast:not(:hover, :focus-within) .arcturus-close {
        opacity: 0;
      }
    `;

    async init() {
      const core = Arcturus;
      const shared = this.sharedFiles();
      const others = this.otherMods();
      const sharedChanged = async () =>
        (await this.sharedFiles()) !== (await shared);
      // Sine calls this before it runs this script again.
      window.addUnloadListener?.(async () => {
        await core.started;
        const off = !(await this.mods()).arcturus?.enabled;
        window.arcturusWasOff = off; // for when it starts again
        core.needsRestart = !off && (await sharedChanged());
        if (core.needsRestart || window.Arcturus !== core) return;
        core.destroy();
        if (off)
          document.querySelector('.sineToast[data-id="6-enabled"]')?.remove();
      });
      // Sine adds the box for its notices a moment after this script starts.
      const watchBox = () => {
        const box = document.querySelector(".sineToastManager");
        if (box) this.observer.observe(box, { childList: true });
      };
      const onNotice = async () => {
        watchBox();
        const notice = document.querySelector(
          ".sineToast:not([arcturus-seen]):has([data-l10n-id=sine-toast-preset-1])",
        );
        if (!notice) return;
        notice.toggleAttribute("arcturus-seen", true);
        if (notice.dataset.id === "2") {
          // Sine may have looked for the settings while it was replacing the
          // files, and says it could not read them.
          document
            .querySelector('.sineToast[data-id="4"]:has([data-l10n-args*="Arcturus"])')
            ?.remove();
          // The settings page would keep its old styles.
          ChromeUtils.clearResourceCache({ types: ["stylesheet"] });
          if (
            !(await sharedChanged()) &&
            (await this.otherMods()) === (await others)
          ) {
            const [title, description] = notice.querySelectorAll("span");
            this.write(title, "Arcturus has been updated.");
            this.write(description, "The new version is ready, no restart needed.");
            notice.querySelector("button").remove();
            return;
          }
        }
        this.keep(notice);
      };
      this.observer = new MutationObserver(onNotice);
      this.observer.observe(document.body, { childList: true });
      watchBox();
      this.timer = setInterval(() => this.checkForUpdates(), 60 * 60_000);
      // Updated while Zen was starting: the notice was there first.
      if (document.querySelector('.sineToast[data-id="2"]:not([arcturus-seen])'))
        onNotice();
      else if (window.arcturusWasOff ?? (await this.turnedOnLate()))
        this.askRestart();
    }

    /** Sine does nothing here if its automatic updates are off. */
    checkForUpdates() {
      // Sine updates every window at once.
      if (Services.wm.getMostRecentWindow("navigator:browser") !== window) return;
      ChromeUtils.importESModule(
        "chrome://userscripts/content/core/manager.sys.mjs",
      )
        .default.updateMods("auto")
        .catch((err) =>
          Arcturus.logger.warn(`[Update] Could not look for updates: ${err}`),
        );
    }

    /** Zen had started without Arcturus, and Sine has just turned it on. */
    async turnedOnLate() {
      if (!gBrowserInit.delayedStartupFinished) return false;
      const { lastModified } = await IOUtils.stat(MODS_FILE);
      return lastModified > performance.timeOrigin;
    }

    /** Turned back on: Sine has a notice for it, but never shows it. */
    askRestart() {
      for (const close of document.querySelectorAll(".arcturus-close"))
        close.parentElement.remove();
      // Sine shows it in every window.
      if (Services.wm.getMostRecentWindow("navigator:browser") === window)
        ChromeUtils.importESModule(
          "chrome://userscripts/content/utils/uc_api.sys.mjs",
        ).default.showToast({ id: "6-enabled" });
    }

    /** Sine removes its own box after 3 seconds: put what it holds in another. */
    keep(notice) {
      const box = notice.cloneNode();
      const close = document.createElement("button");
      close.className = "arcturus-close";
      close.ariaLabel = "Close";
      close.addEventListener("click", () => {
        for (const win of Services.wm.getEnumerator("navigator:browser"))
          win.document
            .querySelector(`.sineToast[data-id="${box.dataset.id}"]`)
            ?.remove();
      });
      const style = document.createElement("style");
      style.textContent = ArcturusUpdateModule.CLOSE_STYLE;
      box.append(...notice.childNodes, close, style);
      for (const { effect } of notice.getAnimations()) effect.target = box;
      notice.replaceWith(box);
    }

    /** Loaded once for all windows, until Zen restarts. */
    async sharedFiles() {
      const names = ["page", "clock", "sites"];
      const files = names.map((name) =>
        IOUtils.readUTF8(PathUtils.join(MODS, "arcturus", "js", `${name}.sys.mjs`)),
      );
      return (await Promise.all(files)).join();
    }

    mods() {
      return IOUtils.readJSON(MODS_FILE);
    }

    async otherMods() {
      const { arcturus, ...others } = await this.mods();
      return JSON.stringify(
        Object.values(others)
          .filter((mod) => mod.scripts)
          .map((mod) => [mod.id, mod.updatedAt]),
      );
    }

    write(span, text) {
      span.removeAttribute("data-l10n-id");
      span.removeAttribute("data-l10n-args");
      span.textContent = text;
    }

    destroy() {
      clearInterval(this.timer);
      this.observer?.disconnect();
    }
  }

  for (const ModuleClass of [
    ArcturusPolyfillModule,
    ArcturusGradientSliderModule,
    ArcturusThemeModule,
    ArcturusColorDotsModule,
    ArcturusMediaCoverArtModule,
    ArcturusMediaHeightModule,
    ArcturusMenuModule,
    ArcturusTabSwitcherModule,
    ArcturusSteadyIconsModule,
    ArcturusEssentialsIconModule,
    ArcturusWindowBackgroundModule,
    ArcturusShortAddressModule,
    ArcturusPinnedTabsModule,
    ArcturusTabSweeperModule,
    ArcturusSearchSuggestionsModule,
    ArcturusSearchIconsModule,
    ArcturusSiteSearchModule,
    ArcturusPopupBlurModule,
    ArcturusEmptyPageModule,
    ArcturusSettingsPageModule,
    ArcturusUpdateModule,
  ])
    Arcturus.register(ModuleClass);

  // Start the core
  Arcturus.init();
})();
