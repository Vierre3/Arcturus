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

  if (window.Nebula) {
    try {
      window.Nebula.destroy();
    } catch {}
  }

  window.Nebula = {
    _modules: [],
    _watched: [],
    _initialized: false,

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

    /** Runs a callback now and whenever one of the settings changes. */
    watch(names, callback) {
      const observer = { observe: () => callback() };
      for (const name of names) Services.prefs.addObserver(name, observer);
      this._watched.push([names, observer]);
      callback();
    },

    runOnLoad(callback) {
      if (document.readyState === "loading") {
        this._loadHandler = callback;
        document.addEventListener("DOMContentLoaded", callback, { once: true });
      } else callback();
    },

    register(ModuleClass) {
      const name = ModuleClass?.name || "UnnamedModule";
      if (!ModuleClass) {
        this.logger.warn(
          `Module "${name}" is not defined, skipping registration.`,
        );
        return;
      }
      if (this._modules.find((m) => m._name === name)) {
        this.logger.warn(`Module "${name}" already registered.`);
        return;
      }

      let instance;
      try {
        instance = new ModuleClass();
      } catch (err) {
        this.logger.error(`Module "${name}" failed to construct:\n${err}`);
        return; // skip this module, keep others running
      }

      instance._name = name;
      this._modules.push(instance);

      if (this._initialized && typeof instance.init === "function") {
        try {
          instance
            .init()
            ?.catch?.((err) =>
              this.logger.error(`Module "${name}" failed to init:\n${err}`),
            );
        } catch (err) {
          this.logger.error(`Module "${name}" failed to init:\n${err}`);
        }
      }
    },

    init() {
      this.logger.log("⏳ Initializing core...");
      this._initialized = true;
      this.runOnLoad(() => {
        this._modules.forEach((m) => {
          try {
            m.init?.()?.catch?.((err) =>
              this.logger.error(`Module "${m._name}" failed to init:\n${err}`),
            );
          } catch (err) {
            this.logger.error(`Module "${m._name}" failed to init:\n${err}`);
          }
        });
      });
      this._unloadHandler = () => this.destroy();
      window.addEventListener("unload", this._unloadHandler, { once: true });
    },

    destroy() {
      if (this._loadHandler) {
        document.removeEventListener("DOMContentLoaded", this._loadHandler);
        this._loadHandler = null;
      }
      if (this._unloadHandler) {
        window.removeEventListener("unload", this._unloadHandler);
        this._unloadHandler = null;
      }
      this._modules.forEach((m) => {
        try {
          m.destroy?.();
        } catch (err) {
          this.logger.error(`Module "${m._name}" failed to destroy:\n${err}`);
        }
      });
      for (const [names, observer] of this._watched)
        for (const name of names) Services.prefs.removeObserver(name, observer);
      this._watched = [];
      this.logger.log("🧹 All modules destroyed.");
      if (window.Nebula === this) delete window.Nebula;
    },

    debug: {
      listModules() {
        return Nebula._modules.map((m) => m._name || "Unnamed");
      },
      destroyModule(name) {
        const mod = Nebula._modules.find((m) => m._name === name);
        try {
          mod?.destroy?.();
        } catch (err) {
          Nebula.logger.error(`Module "${name}" failed to destroy:\n${err}`);
        }
      },
      reload() {
        Nebula.destroy();
        location.reload();
      },
    },
  };

  // Settled once every setting has its default.
  Nebula.ready = new Promise((resolve) => {
    Nebula._setReady = resolve;
  });

  // ========== NebulaPolyfillModule ==========
  class NebulaPolyfillModule {
    constructor() {
      this.root = document.documentElement;
      this.compactObserver = null;
      this.modeObserver = null;
      this._faviconTimeout = null;
      this._faviconRequest = 0;
      this._faviconLoadCancel = null;
      this._gBrowserWaitTimer = null;
      this._gBrowserWaitResolve = null;
      this._prefs = null;
      this._configVariablesSheet = null;
      this._destroyed = false;
      this._prefObserver = {
        observe: (_subject, _topic, data) => {
          if (data === "nebula-active-tab-glow") this.updateFaviconColor();
          if (
            data.startsWith("var-nebula-") ||
            data === "nebula-ui-font-custom" ||
            data === "nebula-glass-preset"
          ) {
            // Text fields write on every keystroke; restyle once they settle.
            clearTimeout(this._configSyncTimer);
            this._configSyncTimer = setTimeout(() => {
              this._configSyncTimer = null;
              this.syncConfigVariables();
            }, 150);
          }
        },
      };

      this.updateFaviconColor = this.updateFaviconColor.bind(this);
      this.updateLoadingState = this.updateLoadingState.bind(this);
      this._configSyncTimer = null;
    }

    async init() {
      this._destroyed = false;

      // Wait until gBrowser is available
      if (!window.gBrowser?.tabContainer) {
        const ready = await new Promise((resolve) => {
          this._gBrowserWaitResolve = resolve;
          const check = () => {
            if (this._destroyed) {
              this._gBrowserWaitTimer = null;
              this._gBrowserWaitResolve = null;
              resolve(false);
            } else if (window.gBrowser?.tabContainer) {
              this._gBrowserWaitTimer = null;
              this._gBrowserWaitResolve = null;
              resolve(true);
            } else {
              this._gBrowserWaitTimer = setTimeout(check, 50);
            }
          };
          check();
        });
        if (!ready || this._destroyed) return;
      }

      // Supply Nebula's own defaults before Sine's settings are opened.
      await this.ensureRuntimePrefs();
      if (this._destroyed) return;
      this.syncConfigVariables();
      this.registerPageSheet("better-pdf.css");
      Nebula.watch(["nebula-pip-button-position"], () => {
        this.syncConfigVariables();
        this.registerPageSheet(
          "video-button.css",
          Nebula.getPref("nebula-pip-button-position") !== 0,
        );
      });

      // Compact mode is a root attribute. Observe only that attribute instead
      // of querying the whole browser for every DOM mutation.
      const updateCompactMode = () => {
        this.root.toggleAttribute(
          "nebula-compact-mode",
          this.root.getAttribute("zen-compact-mode") === "true",
        );
      };
      this.compactObserver = new MutationObserver(updateCompactMode);
      this.compactObserver.observe(this.root, {
        attributes: true,
        attributeFilter: ["zen-compact-mode"],
      });
      updateCompactMode();

      // Toolbar mode detection
      this.modeObserver = new MutationObserver(() => this.updateToolbarModes());
      this.modeObserver.observe(this.root, {
        attributes: true,
        attributeFilter: ["zen-sidebar-expanded", "zen-single-toolbar"],
      });
      this.updateToolbarModes();

      // Favicon color detection
      try {
        this._prefs = this._services().prefs;
        // Zen no longer notifies observers registered on a name prefix such
        // as "var-nebula-", so watch each text setting by its full name.
        this._observedPrefs = [
          "nebula-active-tab-glow",
          "nebula-ui-font-custom",
          "nebula-glass-preset",
          ...(this._configPrefs || [])
            .map((entry) => entry.property)
            .filter((name) => name.startsWith("var-nebula-")),
        ];
        for (const name of this._observedPrefs)
          this._prefs.addObserver(name, this._prefObserver);
      } catch (err) {
        Nebula.logger.warn(
          `⚠️ [Polyfill] Could not observe favicon glow preference: ${err}`,
        );
      }

      gBrowser.tabContainer.addEventListener(
        "TabSelect",
        this.updateFaviconColor,
      );
      gBrowser.tabContainer.addEventListener(
        "TabAttrModified",
        this.updateFaviconColor,
      );
      // Initial run
      this.updateFaviconColor();

      // The tab loading animation keys off one root attribute instead of a
      // :has() over every tab, which restyled the page area on each change.
      gBrowser.tabContainer.addEventListener(
        "TabSelect",
        this.updateLoadingState,
      );
      gBrowser.tabContainer.addEventListener(
        "TabAttrModified",
        this.updateLoadingState,
      );
      this.updateLoadingState();

      Nebula.logger.log("✅ [Polyfill] Detection active.");
    }

    /** Mirrors the selected tab's busy state for the tab loading animation. */
    updateLoadingState(e) {
      if (this._destroyed || !window.gBrowser) return;
      if (
        e?.type === "TabAttrModified" &&
        (e.target !== gBrowser.selectedTab ||
          !e.detail?.changed?.includes("busy"))
      )
        return;
      this.root.toggleAttribute(
        "nebula-page-loading",
        gBrowser.selectedTab?.hasAttribute("busy") ?? false,
      );
    }

    _services() {
      return (
        globalThis.Services ||
        ChromeUtils.importESModule("resource://gre/modules/Services.sys.mjs")
          .Services
      );
    }

    /** Read the same manifest used by Cosine Mods; never replace saved choices. */
    async ensureRuntimePrefs() {
      try {
        const services = this._services();
        const chromeDir = services.dirsvc.get("UChrm", Ci.nsIFile).path;
        const config = await IOUtils.readJSON(
          PathUtils.join(chromeDir, "sine-mods", "arcturus", "preferences.json"),
        );
        if (this._destroyed) return;
        this._configPrefs = config.filter((entry) => entry.property);
        const prefs = services.prefs;
        try {
          this._migrateUiFontPref(prefs);
        } catch (err) {
          Nebula.logger.warn(`[Config] Could not migrate UI font pref: ${err}`);
        }
        const defaults = prefs.getDefaultBranch("");
        for (const entry of this._configPrefs) {
          // Firefox and Zen own the other options; keep their native defaults,
          // unless the manifest asks for its own.
          if (!/^(?:var-)?nebula-/.test(entry.property) && !entry.setDefault)
            continue;
          const value = entry.defaultValue;
          try {
            if (typeof value === "boolean")
              defaults.setBoolPref(entry.property, value);
            else if (typeof value === "number")
              defaults.setIntPref(entry.property, value);
            else if (typeof value === "string")
              defaults.setStringPref(entry.property, value);
          } catch (err) {
            Nebula.logger.warn(
              `[Config] Could not set default for ${entry.property}: ${err}`,
            );
          }
        }
      } catch (err) {
        Nebula.logger.warn(
          `[Config] Could not load preference defaults: ${err}`,
        );
      } finally {
        Nebula._setReady();
      }
    }

    /** Validate editable CSS values without overwriting the user's saved input. */
    configCssValue(entry) {
      let value = entry.defaultValue;
      try {
        value = this._services().prefs.getStringPref(
          entry.property,
          entry.defaultValue,
        );
      } catch {}
      value = String(value ?? "").trim();
      let property = "color";
      let candidate = value;
      if (entry.property === "nebula-ui-font-custom") property = "font-family";
      else if (entry.property.endsWith("glass-blur")) {
        property = "backdrop-filter";
        candidate = `blur(${value})`;
      } else if (entry.property.endsWith("glass-saturation")) {
        property = "backdrop-filter";
        candidate = `saturate(${value})`;
      } else if (entry.property.endsWith("border-radius"))
        property = "border-radius";
      else if (entry.property.endsWith("essentials-width")) property = "width";
      else if (entry.property.endsWith("media-player-offset")) {
        // A length that may be negative; translate rejects keywords like auto.
        property = "translate";
        candidate = `0 ${value}`;
      } else if (entry.property.endsWith("workspace-grayscale")) {
        property = "filter";
        candidate = `grayscale(${value})`;
      } else if (entry.unit) {
        property = "translate";
        candidate = `0 ${value}`;
      }
      if (
        value &&
        this._selfContained(value) &&
        CSS.supports(property, candidate)
      )
        return value;
      return entry.property === "nebula-ui-font-custom"
        ? "system-ui"
        : entry.defaultValue;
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
        const services = this._services();
        const declarations = this._configPrefs
          .filter((entry) => entry.type === "string")
          .map(
            (entry) =>
              `--${entry.property}: ${this.configCssValue(entry)} !important;`,
          )
          .join("\n");
        const customFont = this._configPrefs.find(
          (entry) => entry.property === "nebula-ui-font-custom",
        );
        const radius = this._configPrefs.find(
          (entry) => entry.property === "var-nebula-pip-button-radius",
        );
        // 1 right side, 2 left side, 3 top right, 4 top left, 0 Zen's own
        const position = Nebula.getPref("nebula-pip-button-position");
        const sheets = Cc[
          "@mozilla.org/content/style-sheet-service;1"
        ].getService(Ci.nsIStyleSheetService);
        // Every window builds the same sheet from the same prefs, so they
        // share one registration instead of restyling once per window.
        // pdf.js opens at the PDF's own URL, so its root is matched by the
        // attribute better-pdf.css also guards on.
        const css = `@-moz-document url("chrome://browser/content/browser.xhtml"),
            url("chrome://browser/content/places/bookmarksSidebar.xhtml"),
            url("chrome://browser/content/places/historySidebar.xhtml"),
            url("chrome://global/content/pictureinpicture/player.xhtml"),
            url-prefix("about:preferences"),
            url-prefix("chrome://sine/content/arcturus/") {
            :root, :root#main-window { ${declarations} ${this._underlayDeclarations()} }
          }
          html[mozdisallowselectionprint] {
            --nebula-ui-font-custom: ${customFont ? this.configCssValue(customFont) : "system-ui"} !important;
          }
          .controlsOverlay > #pictureInPictureToggle {
            --var-nebula-pip-button-radius: ${radius ? this.configCssValue(radius) : "28%"};
            --nebula-pip-button-inset: ${position === 2 || position === 4 ? "0 auto 0 0" : "0 0 0 auto"};
            --nebula-pip-button-top: ${position >= 3 ? "var(--edge)" : "auto"};
          }`;
        const uri = services.io.newURI(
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
        Nebula.logger.warn(`[Config] Could not sync visual variables: ${err}`);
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
      let preset = 2;
      try {
        preset = this._services().prefs.getIntPref("nebula-glass-preset", 2);
      } catch {}
      const value = (suffix) => {
        if (presets[preset]) return presets[preset][suffix];
        const entry = this._configPrefs.find((e) =>
          e.property.endsWith(suffix),
        );
        return entry ? this.configCssValue(entry) : "";
      };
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
        `--nebula-glass-underlay-dark: url("${svg}#dark") !important;` +
        `--nebula-glass-underlay-light: url("${svg}#light") !important;`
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
        const services = this._services();
        const chromeDir = services.dirsvc.get("UChrm", Ci.nsIFile).path;
        const uri = services.io.newURI(
          PathUtils.toFileURI(
            PathUtils.join(
              chromeDir,
              "sine-mods",
              "arcturus",
              "nebula",
              "content",
              file,
            ),
          ),
        );
        const sheets = Cc[
          "@mozilla.org/content/style-sheet-service;1"
        ].getService(Ci.nsIStyleSheetService);
        if (sheets.sheetRegistered(uri, sheets.USER_SHEET) === enabled) return;
        if (enabled) sheets.loadAndRegisterSheet(uri, sheets.USER_SHEET);
        else sheets.unregisterSheet(uri, sheets.USER_SHEET);
      } catch (err) {
        Nebula.logger.warn(`Could not register ${file}: ${err}`);
      }
    }

    _migrateUiFontPref(prefs) {
      const name = "nebula-ui-font";
      // Unset prefs are left alone: ensureRuntimePrefs supplies defaults, and
      // a written user value would pin today's default forever.
      const type = prefs.getPrefType(name);
      if (type === prefs.PREF_INT || type === 64) {
        const map = [
          "browser",
          "system-ui",
          "segoe-ui",
          "inter",
          "comfortaa",
          "geist",
          "ibm-plex-sans",
          "arial",
          "browser",
        ];
        const id = prefs.getIntPref(name, 0);
        prefs.clearUserPref(name);
        prefs.setStringPref(name, map[id] || "browser");
      } else if (type === prefs.PREF_STRING || type === 32) {
        const current = prefs.getStringPref(name, "browser");
        if (current === "inherit") {
          prefs.setStringPref(name, "browser");
        }
      }

      const oldCustom = "var-nebula-ui-font-custom";
      const newCustom = "nebula-ui-font-custom";
      if (prefs.getPrefType(oldCustom) === 32) {
        const value = prefs.getStringPref(oldCustom, "").trim();
        if (value && !prefs.prefHasUserValue(newCustom)) {
          prefs.setStringPref(newCustom, value);
        }
        if (value && !prefs.prefHasUserValue("nebula-ui-font-custom-enable")) {
          prefs.setBoolPref("nebula-ui-font-custom-enable", true);
        }
        prefs.clearUserPref(oldCustom);
      }
    }

    updateToolbarModes() {
      const hasSidebar = this.root.hasAttribute("zen-sidebar-expanded");
      const isSingle = this.root.hasAttribute("zen-single-toolbar");

      this.root.toggleAttribute("nebula-single-toolbar", isSingle);
      this.root.toggleAttribute(
        "nebula-multi-toolbar",
        hasSidebar && !isSingle,
      );
      this.root.toggleAttribute(
        "nebula-collapsed-toolbar",
        !hasSidebar && !isSingle,
      );
    }

    async updateFaviconColor(e) {
      if (this._destroyed) return;

      if (
        e?.type === "TabAttrModified" &&
        (e.target !== gBrowser.selectedTab ||
          !e.detail?.changed?.includes("image"))
      )
        return;

      // The favicon is only needed for the icon-color active-tab glow.
      let activeTabGlow = 0;
      try {
        activeTabGlow = (this._prefs || this._services().prefs).getIntPref(
          "nebula-active-tab-glow",
          0,
        );
      } catch {}
      if (activeTabGlow !== 2) {
        this._faviconTab = null;
        this._faviconRequest++;
        if (this._faviconTimeout) clearTimeout(this._faviconTimeout);
        this._faviconLoadCancel?.();
        this.root.style.removeProperty("--nebula-selected-favicon-color");
        return;
      }

      const tab = gBrowser.selectedTab;
      const iconUrl = tab?.getAttribute("image");
      const requestId = ++this._faviconRequest;
      if (this._faviconTimeout) clearTimeout(this._faviconTimeout);
      this._faviconLoadCancel?.();
      // Sites with animated favicons (a progress ring on the logo) swap the
      // icon many times a second. Clearing the color on every frame made the
      // glow flash, so the same tab on the same site keeps its color until
      // the next one is sampled; a tab switch or navigation starts from none.
      let site = "";
      try {
        site = tab?.linkedBrowser?.currentURI?.prePath || "";
      } catch {}
      const sameTab =
        this._faviconTab?.deref() === tab && this._faviconSite === site;
      this._faviconTab = tab ? new WeakRef(tab) : null;
      this._faviconSite = site;
      if (!sameTab)
        this.root.style.removeProperty("--nebula-selected-favicon-color");
      if (!iconUrl) {
        this.root.style.removeProperty("--nebula-selected-favicon-color");
        return;
      }

      // Sample the icon Zen already loaded, including remotely decoded SVGs.
      // Reloading it with anonymous CORS can fail for internal favicon URLs.
      this._faviconTimeout = setTimeout(async () => {
        this._faviconTimeout = null;
        if (this._destroyed) return;
        try {
          const img = tab.iconImage || tab.querySelector(".tab-icon-image");
          if (!img) throw new Error("Selected tab has no favicon image");
          if (!img.complete || !img.naturalWidth) {
            // No timeout: a slow icon must still paint when it arrives. A tab
            // switch, icon change, or destroy() cancels the wait instead.
            await new Promise((resolve, reject) => {
              const finish = (error) => {
                img.removeEventListener("load", loaded);
                img.removeEventListener("error", failed);
                if (this._faviconLoadCancel === cancel)
                  this._faviconLoadCancel = null;
                if (error) reject(error);
                else resolve();
              };
              const loaded = () =>
                finish(
                  img.naturalWidth ? null : new Error("Favicon has no pixels"),
                );
              const failed = () => finish(new Error("Favicon failed to load"));
              const cancel = () =>
                finish(new Error("Favicon request cancelled"));
              this._faviconLoadCancel = cancel;
              img.addEventListener("load", loaded);
              img.addEventListener("error", failed);
              // A cached icon may finish between the first check and listeners.
              if (img.complete) loaded();
            });
          }

          // A tab switch or favicon update may have happened while the image
          // was loading. Never let an old request paint a current-tab color.
          if (
            this._destroyed ||
            requestId !== this._faviconRequest ||
            gBrowser.selectedTab !== tab ||
            tab.getAttribute("image") !== iconUrl
          )
            return;

          const size = 16; // smaller canvas
          if (!this._faviconCanvas) {
            this._faviconCanvas = document.createElementNS(
              "http://www.w3.org/1999/xhtml",
              "canvas",
            );
            this._faviconCanvas.width = size;
            this._faviconCanvas.height = size;
            this._faviconCtx = this._faviconCanvas.getContext("2d", {
              willReadFrequently: true,
            });
          }

          const ctx = this._faviconCtx;
          ctx.clearRect(0, 0, size, size);
          ctx.drawImage(img, 0, 0, size, size);

          const data = ctx.getImageData(0, 0, size, size).data;
          const counts = new Map();

          for (let i = 0; i < data.length; i += 4) {
            const [r, g, b, a] = [
              data[i],
              data[i + 1],
              data[i + 2],
              data[i + 3],
            ];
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
              best = { ...c, score, brightness, hsl };
            else if (!grayFallback)
              grayFallback = { ...c, score, brightness, hsl };
            // White highlights should not replace a darker logo color.
            if (brightness > 0.5 && hsl.s > 0.15) {
              if (!brightCandidate || score > brightCandidate.score)
                brightCandidate = { ...c, score, brightness, hsl };
            }
          }

          if (best && best.r + best.g + best.b < 300 && brightCandidate)
            best = brightCandidate;
          // An animated frame that is only gray keeps the last color.
          if (!best && !sameTab) best = grayFallback;

          if (best) {
            let { r, g, b, hsl } = best;
            const sum = r + g + b;
            if (sum < 180) {
              // very dark
              let newL = Math.max(hsl.l, 0.4);
              newL = Math.min(newL * 1.6, 0.8);
              let newS = Math.min(hsl.s * 1.2, 1);
              ({ r, g, b } = this.hslToRgb(hsl.h, newS, newL));
            }

            const finalColor = `rgb(${r | 0}, ${g | 0}, ${b | 0})`;
            this.root.style.setProperty(
              "--nebula-selected-favicon-color",
              finalColor,
            );
          } else if (!sameTab) {
            // A frame with no usable color (blank or gray) keeps the last one.
            this.root.style.removeProperty("--nebula-selected-favicon-color");
          }
        } catch (err) {
          if (!this._destroyed && requestId === this._faviconRequest) {
            this.root.style.removeProperty("--nebula-selected-favicon-color");
            Nebula.logger.warn(`[Polyfill] Favicon color unavailable: ${err}`);
          }
        }
      }, 100);
    }

    // helper: convert HSL to RGB
    hslToRgb(h, s, l) {
      let r, g, b;
      if (s === 0) {
        r = g = b = l; // achromatic
      } else {
        const hue2rgb = (p, q, t) => {
          if (t < 0) t += 1;
          if (t > 1) t -= 1;
          if (t < 1 / 6) return p + (q - p) * 6 * t;
          if (t < 1 / 2) return q;
          if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
          return p;
        };
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        r = hue2rgb(p, q, h + 1 / 3);
        g = hue2rgb(p, q, h);
        b = hue2rgb(p, q, h - 1 / 3);
      }
      return { r: r * 255, g: g * 255, b: b * 255 };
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
      this.compactObserver?.disconnect();
      this.compactObserver = null;
      this.root.removeAttribute("nebula-compact-mode");
      this.modeObserver?.disconnect();
      this._gBrowserWaitResolve?.(false);
      this._gBrowserWaitResolve = null;
      if (this._gBrowserWaitTimer) clearTimeout(this._gBrowserWaitTimer);
      this._gBrowserWaitTimer = null;
      if (this._faviconTimeout) clearTimeout(this._faviconTimeout);
      this._faviconRequest++;
      this._faviconLoadCancel?.();

      if (this._configSyncTimer) clearTimeout(this._configSyncTimer);
      this._configSyncTimer = null;
      for (const name of this._observedPrefs || []) {
        try {
          this._services().prefs.removeObserver(name, this._prefObserver);
        } catch {}
      }
      this._observedPrefs = null;
      this._prefs = null;

      // The variables sheet is shared; only the last browser window drops it.
      let otherWindow = false;
      try {
        otherWindow = [
          ...this._services().wm.getEnumerator("navigator:browser"),
        ].some((win) => win !== window && !win.closed);
      } catch {}
      try {
        if (this._configVariablesSheet && !otherWindow) {
          const sheets = Cc[
            "@mozilla.org/content/style-sheet-service;1"
          ].getService(Ci.nsIStyleSheetService);
          sheets.unregisterSheet(this._configVariablesSheet, sheets.USER_SHEET);
        }
      } catch {}
      this._configVariablesSheet = null;

      this.root.style.removeProperty("--nebula-ui-font-custom");
      this.root.style.removeProperty("--nebula-selected-favicon-color");

      if (window.gBrowser?.tabContainer) {
        gBrowser.tabContainer.removeEventListener(
          "TabSelect",
          this.updateFaviconColor,
        );
        gBrowser.tabContainer.removeEventListener(
          "TabAttrModified",
          this.updateFaviconColor,
        );
        gBrowser.tabContainer.removeEventListener(
          "TabSelect",
          this.updateLoadingState,
        );
        gBrowser.tabContainer.removeEventListener(
          "TabAttrModified",
          this.updateLoadingState,
        );
      }
      this.root.removeAttribute("nebula-page-loading");

      this.root.removeAttribute("nebula-single-toolbar");
      this.root.removeAttribute("nebula-multi-toolbar");
      this.root.removeAttribute("nebula-collapsed-toolbar");

      Nebula.logger.log("🧹 [Polyfill] Destroyed.");
    }
  }

  // ========== NebulaGradientSliderModule ==========
  class NebulaGradientSliderModule {
    constructor() {
      this.root = document.documentElement;
      this.gradientSlider = null;
      this._patched = false;
      this._sliderHandler = this.sync.bind(this);
      this._onUiReady = this._onUiReady.bind(this);
      this._patchedPrototype = null;

      // Store original methods without polluting prototype
      this._origMethods = new WeakMap();
    }

    init() {
      this._onUiReady();
      window.addEventListener("load", this._onUiReady, { once: true });
      document.addEventListener("popupshowing", this._onUiReady, true);
    }

    _onUiReady() {
      const slider = document.getElementById(
        "PanelUI-zen-gradient-generator-opacity",
      );
      if (slider && this.gradientSlider !== slider) {
        this.gradientSlider?.removeEventListener("input", this._sliderHandler);
        this.gradientSlider = slider;
        slider.min = 0;
        slider.addEventListener("input", this._sliderHandler);
        this.sync();
      }
      this._patchThemePicker();
    }

    sync() {
      if (!this.gradientSlider) return;
      const val = +this.gradientSlider.value;
      this.root.toggleAttribute("nebula-zen-gradient-contrast-zero", val === 0);
    }

    _patchThemePicker() {
      if (this._patched) return;

      const proto = window.gZenThemePicker?.constructor?.prototype;
      if (!proto?.blendWithWhiteOverlay) return;

      // Save original
      const original = proto.blendWithWhiteOverlay;
      this._origMethods.set(proto, original);

      const moduleInstance = this;

      proto.blendWithWhiteOverlay = this._patchedMethod = function (
        baseColor,
        opacity,
      ) {
        if (!moduleInstance._patched) {
          return original.call(this, baseColor, opacity);
        }
        const val = moduleInstance.gradientSlider
          ? Number(moduleInstance.gradientSlider.value)
          : opacity;
        if (val === 0) {
          if (Array.isArray(baseColor)) {
            return `rgba(${baseColor.join(",")},0)`;
          }
          if (typeof baseColor === "string" && baseColor.startsWith("rgb")) {
            const channels = baseColor.match(/-?\d*\.?\d+/g)?.slice(0, 3);
            if (channels?.length === 3) return `rgba(${channels.join(",")},0)`;
          }
          return "rgba(0,0,0,0)";
        }
        // Call the original method with the correct context
        return original.call(this, baseColor, opacity);
      };

      this._patchedPrototype = proto;
      this._patched = true;
      Nebula.logger.log("✅ [GradientSlider] Patched blendWithWhiteOverlay");
    }

    destroy() {
      window.removeEventListener("load", this._onUiReady);
      document.removeEventListener("popupshowing", this._onUiReady, true);
      if (this.gradientSlider) {
        this.gradientSlider.removeEventListener("input", this._sliderHandler);
        this.gradientSlider = null;
      }

      if (this._patched) {
        const proto = this._patchedPrototype;
        // Another mod may have wrapped this patch since; restoring would drop
        // its wrapper. The patch stays inert once _patched is false.
        if (
          proto?.blendWithWhiteOverlay === this._patchedMethod &&
          this._origMethods.has(proto)
        ) {
          proto.blendWithWhiteOverlay = this._origMethods.get(proto);
        }
        this._origMethods.delete(proto);
        this._patchedMethod = null;
        this._patched = false;
        this._patchedPrototype = null;
      }

      this.root.removeAttribute("nebula-zen-gradient-contrast-zero");
      Nebula.logger.log("🧹 [GradientSlider] Destroyed");
    }
  }

  // ========== NebulaMediaCoverArtModule ==========
  class NebulaMediaCoverArtModule {
    constructor() {
      this.OVERLAY_CLASS = "Nebula-media-cover-art";
      this.toolbar = null;
      this.cardControllers = new Map();
      this.originalActivateMediaControls = null;
      this.patchedActivateMediaControls = null;
      this.cardObserver = null;
      this._destroyed = false;
      this._prefs = null;
      this.backgroundEnabled = false;
      this.backgroundStyle = "blur";
      this._prefObserver = {
        observe: () => this._syncPreferences(),
      };
    }

    init() {
      this._destroyed = false;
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
      try {
        this._prefs =
          globalThis.Services?.prefs ||
          ChromeUtils.importESModule("resource://gre/modules/Services.sys.mjs")
            .Services.prefs;
        this._prefs.addObserver(
          "nebula-media-background-enabled",
          this._prefObserver,
        );
        this._prefs.addObserver(
          "nebula-media-background-style",
          this._prefObserver,
        );
        this._syncPreferences();
      } catch (err) {
        Nebula.logger.warn(
          `⚠️ [MediaCoverArt] Could not observe settings: ${err}`,
        );
      }
      this._onCardsChanged();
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
      Nebula.logger.log("✅ [MediaCoverArt] Hooked into MediaPlayer.");
    }

    _getCards() {
      return Array.from(
        this.toolbar?.querySelectorAll(".zen-media-card") || [],
      );
    }

    _syncPreferences() {
      this.backgroundEnabled = this._prefs?.getBoolPref(
        "nebula-media-background-enabled",
        false,
      );
      const style = this._prefs?.getStringPref(
        "nebula-media-background-style",
        "blur",
      );
      this.backgroundStyle = style === "thumbnail" ? "thumbnail" : "blur";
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

    _bindCard(card, controller, browser) {
      if (!controller?.getMetadata || this.cardControllers.has(card)) return;
      const onMetadataChange = () =>
        this._updateCardArtwork(card, controller, browser);
      controller.addEventListener("metadatachange", onMetadataChange);
      this.cardControllers.set(card, { controller, browser, onMetadataChange });
      this._updateCardArtwork(card, controller, browser);
    }

    _pruneCards() {
      for (const [card, entry] of this.cardControllers) {
        if (card.isConnected) continue;
        entry.controller.removeEventListener(
          "metadatachange",
          entry.onMetadataChange,
        );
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
      overlay.style.setProperty(
        "--nebula-media-cover-url",
        `url(${JSON.stringify(coverUrl)})`,
      );
      overlay.classList.add("visible");
      card.setAttribute("nebula-has-cover-art", "true");
      card.setAttribute("nebula-media-background-style", this.backgroundStyle);
    }

    _removeCardArtwork(card) {
      card.removeAttribute("nebula-has-cover-art");
      card.removeAttribute("nebula-media-background-style");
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
      for (const name of [
        "nebula-media-background-enabled",
        "nebula-media-background-style",
      ]) {
        try {
          this._prefs?.removeObserver(name, this._prefObserver);
        } catch {}
      }
      this._prefs = null;
      for (const [card, entry] of this.cardControllers) {
        entry.controller.removeEventListener(
          "metadatachange",
          entry.onMetadataChange,
        );
        this._removeCardArtwork(card);
      }
      this.cardControllers.clear();
      this.toolbar = null;

      Nebula.logger.log("🧹 [MediaCoverArt] Destroyed.");
    }
  }

  // ========== NebulaMediaHeightModule ==========
  // Zen sizes the player box once, from the front card's height when the
  // player appears, and never again. Music that starts while the sidebar is
  // collapsed is measured at 0px, and any later change in card height (the
  // sidebar width, fonts, artwork) leaves the box shorter than the card, so
  // the card covers the tab above it. Keep Zen's measurement current.
  class NebulaMediaHeightModule {
    constructor() {
      this.toolbar = null;
      this.resizeObserver = null;
      this.mutationObserver = null;
      this.cardHeights = new Map();
      this.toolbarHeight = 0;
      this.overflow = 0;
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
      const tabs = gBrowser.tabContainer;
      tabs._handleTabSelect = (instant) => {
        if (instant && this.overflow > 0) return;
        Object.getPrototypeOf(tabs)._handleTabSelect.call(tabs, instant);
      };
      // Stacked cards fold back without changing size.
      this.toolbar.addEventListener("mouseleave", this._schedule);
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
      this._syncOverflow();
      if (toolbar.hidden) return;
      this._syncSpace();
      const front =
        window.gZenMediaController?.frontCard?.element ??
        toolbar.querySelector(
          ".zen-media-card:not([hidden], [stacked-behind], [zen-removing])",
        );
      if (!front || front.hidden || front.hasAttribute("zen-removing")) return;
      // The box keeps its collapsed height, so leave out the rows that hovering
      // reveals, also while they are still closing.
      let height = front.offsetHeight;
      for (const row of front.querySelectorAll(".show-on-hover"))
        height -= row.offsetHeight;
      // A collapsed sidebar can lay the card out at 0px; keep the last value.
      if (!(height > 0)) return;
      const current = parseFloat(
        toolbar.style.getPropertyValue("--zen-media-collapsed-height"),
      );
      // Whole pixels can be one off while the rows move.
      if (Math.abs(current - height) <= 1) return;
      toolbar.style.setProperty("--zen-media-collapsed-height", `${height}px`);
    }

    /** How far the player reaches above its box: hovering opens the card and
     * fans out the ones stacked behind it. The tab list ends that much
     * higher. */
    _syncOverflow() {
      const toolbar = this.toolbar;
      let height = 0;
      if (!toolbar.hidden) {
        const heights = [...this.cardHeights.values()].filter((h) => h > 0);
        const gap = parseFloat(window.getComputedStyle(toolbar).rowGap) || 0;
        height = toolbar.matches(":hover")
          ? heights.reduce((sum, h) => sum + h + gap, -gap)
          : Math.max(0, ...heights);
        height = Math.max(0, Math.round(height - this.toolbarHeight));
      }
      this.overflow = height;
      document.documentElement.style.setProperty(
        "--nebula-media-player-overflow",
        `${height}px`,
      );
    }

    /** Room the player takes in the sidebar, for layouts that fix the tab
     * list's height (SuperPins' pinned extensions) and must leave it free. */
    _syncSpace() {
      if (!(this.toolbarHeight > 0)) return;
      const style = window.getComputedStyle(this.toolbar);
      const gap = parseFloat(
        window.getComputedStyle(this.toolbar.parentElement).rowGap,
      );
      const space =
        this.toolbarHeight +
        (parseFloat(style.marginTop) || 0) +
        (Number.isFinite(gap) ? gap : 0);
      const value = `${Math.round(space * 10) / 10}px`;
      if (
        document.documentElement.style.getPropertyValue(
          "--nebula-media-player-space",
        ) !== value
      ) {
        document.documentElement.style.setProperty(
          "--nebula-media-player-space",
          value,
        );
      }
    }

    destroy() {
      if (this._frame) window.cancelAnimationFrame(this._frame);
      this._frame = 0;
      this.resizeObserver?.disconnect();
      this.resizeObserver = null;
      this.mutationObserver?.disconnect();
      this.mutationObserver = null;
      this.toolbar?.removeEventListener("mouseleave", this._schedule);
      document.documentElement.style.removeProperty(
        "--nebula-media-player-space",
      );
      document.documentElement.style.removeProperty(
        "--nebula-media-player-overflow",
      );
      if (this.toolbar) delete gBrowser.tabContainer._handleTabSelect;
      this.cardHeights.clear();
      this.toolbar = null;
    }
  }

  // ========== NebulaMenuModule ==========
  class NebulaMenuModule {
    constructor() {
      this.root = document.documentElement;
      this.STAGGER_DELAY = 15;
      this.MENU_STAGGER_DELAY = 50;
      this.MAX_DELAY = 200;
      // Descendant forms (".panel-subview .subviewbutton", "vbox.panel-subview-body > *")
      // matched a subset of these and were dropped.
      this.MENU_ITEM_SELECTORS = [
        "menuitem",
        "menuseparator",
        ".subviewbutton",
        ".panel-menuitem",
        ".panel-list-item",
        ".panel-subview-body > *",
        'toolbarbutton[class*="subviewbutton"]',
      ];

      this.observers = new Map();
      this._menuTimers = new Map();
      this._listening = false;
      this._prefs = null;
      this._prefObserver = { observe: () => this._syncPref() };

      // Bind methods
      this.handlePopupShowing = this.handlePopupShowing.bind(this);
      this.handlePopupHidden = this.handlePopupHidden.bind(this);
    }

    init() {
      try {
        this._prefs =
          globalThis.Services?.prefs ||
          ChromeUtils.importESModule("resource://gre/modules/Services.sys.mjs")
            .Services.prefs;
        this._prefs.addObserver(
          "nebula-disable-menu-animations",
          this._prefObserver,
        );
      } catch (err) {
        Nebula.logger.warn(
          `⚠️ [MenuModule] Could not observe settings: ${err}`,
        );
      }
      this._syncPref();
    }

    // Popup listeners and observers exist only while animations are enabled.
    _syncPref() {
      const disabled =
        this._prefs?.getBoolPref("nebula-disable-menu-animations", false) ??
        false;
      if (disabled) this.stop();
      else this.start();
    }

    start() {
      if (this._listening) return;
      this._listening = true;
      document.addEventListener("popupshowing", this.handlePopupShowing, true);
      document.addEventListener("popuphidden", this.handlePopupHidden, true);
      document.addEventListener("ViewShowing", this.handlePopupShowing, true);
      document.addEventListener("ViewHiding", this.handlePopupHidden, true);

      Nebula.logger.log("✅ [MenuModule] Animations initialized.");
    }

    getMenuItems(popup) {
      if (!popup) return [];
      let items = [];
      // Cache selector string
      const selectorString =
        this._cachedSelectorString ||
        (this._cachedSelectorString = this.MENU_ITEM_SELECTORS.join(","));

      if (popup.localName === "menupopup") {
        items = Array.from(popup.children);
      } else {
        const subviewBody = popup.querySelector(".panel-subview-body");
        items = Array.from(
          (subviewBody || popup).querySelectorAll(selectorString),
        );
      }

      // Flatten children only if needed
      const flattenedItems = [];
      for (const item of items) {
        if (
          item.matches &&
          item.matches(".panel-subview-body, .panel-subview")
        ) {
          for (const child of item.children) {
            if (
              this.MENU_ITEM_SELECTORS.some((selector) =>
                child.matches(selector),
              )
            ) {
              flattenedItems.push(child);
            }
          }
        } else {
          flattenedItems.push(item);
        }
      }

      // Popup contents have no layout yet at popupshowing/ViewShowing, so
      // rects are 0 there. Filter on attributes; this also avoids a layout
      // flush per item.
      return flattenedItems.filter(
        (item) =>
          item?.nodeType === 1 &&
          !item.hasAttribute("hidden") &&
          !item.hasAttribute("collapsed"),
      );
    }

    animateMenuItems(popup) {
      if (!popup) return;
      // Batch DOM updates for animation
      window.requestAnimationFrame(() => {
        // stop() may have run since popupshowing. It has already cleaned up,
        // and a late class would keep animating with animations turned off.
        if (!this._listening || !popup.isConnected) return;
        let items = this.getMenuItems(popup);
        let step = this.STAGGER_DELAY;
        if (popup.localName === "menupopup") {
          // Collected here rather than at popupshowing: the context menu
          // hides most of its ~110 items in its own popupshowing handler,
          // and some are hidden by CSS only. Counting those spread the
          // stagger so thin it disappeared.
          items = items.filter((item) => item.checkVisibility?.() ?? true);
          // Rows start 50ms apart like the URL bar results, compressed so
          // a long menu's last row still starts within MAX_DELAY.
          step = Math.min(
            this.MENU_STAGGER_DELAY,
            this.MAX_DELAY / Math.max(1, items.length - 1),
          );
        }
        items.forEach((item, index) => this.animateItem(item, index, step));
      });
    }

    animateItem(item, index, step = this.STAGGER_DELAY) {
      const delay = Math.min(Math.round(index * step), this.MAX_DELAY);
      item.style.animationDelay = `${delay}ms`;
      item.classList.add("nebula-menu-anim");
    }

    cleanupMenuItems(popup) {
      if (!popup) return;
      // Batch DOM updates for cleanup
      window.requestAnimationFrame(() => {
        popup.querySelectorAll(".nebula-menu-anim").forEach((item) => {
          item.classList.remove("nebula-menu-anim");
          item.style.animationDelay = "";
        });
      });
    }

    isTargetMenu(popup) {
      if (!popup || !popup.localName) return false;
      const menuTypes = [
        "menupopup",
        "#appMenu-popup",
        "#PanelUI-popup",
        ".panel-popup",
        ".panel-subview",
        "#PanelUI-history",
        "#PanelUI-bookmarks",
        "#PanelUI-downloads",
      ];
      return (
        menuTypes.some((selector) =>
          selector.startsWith("#") || selector.startsWith(".")
            ? popup.matches && popup.matches(selector)
            : popup.localName === selector,
        ) ||
        popup.classList.contains("PanelUI-subView") ||
        popup.querySelector(".panel-subview-body")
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
      this.cleanupMenuItems(popup);

      if (this.observers.has(popup)) {
        this.observers.get(popup).disconnect();
        this.observers.delete(popup);
      }
    }

    stop() {
      if (!this._listening) return;
      this._listening = false;
      document.removeEventListener(
        "popupshowing",
        this.handlePopupShowing,
        true,
      );
      document.removeEventListener("popuphidden", this.handlePopupHidden, true);
      document.removeEventListener(
        "ViewShowing",
        this.handlePopupShowing,
        true,
      );
      document.removeEventListener("ViewHiding", this.handlePopupHidden, true);

      this.observers.forEach((observer) => observer.disconnect());
      this.observers.clear();
      this._menuTimers.forEach((timer) => clearTimeout(timer));
      this._menuTimers.clear();

      document.querySelectorAll(".nebula-menu-anim").forEach((item) => {
        item.classList.remove("nebula-menu-anim");
        item.style.animationDelay = "";
      });

      Nebula.logger.log("🛑 [MenuModule] Animations disabled.");
    }

    destroy() {
      try {
        this._prefs?.removeObserver(
          "nebula-disable-menu-animations",
          this._prefObserver,
        );
      } catch {}
      this._prefs = null;
      this.stop();
      Nebula.logger.log("🧹 [MenuModule] Module destroyed.");
    }
  }

  // ========== NebulaTabSwitcherModule ==========
  /** The Ctrl+Tab panel: see-through previews, size, position and shortcut. */
  class NebulaTabSwitcherModule {
    async init() {
      await Nebula.ready;
      void window.ctrlTab; // Zen loads its tab switcher code on first use
      this.keepTransparency();
      Nebula.watch(
        [
          "nebula-switcher-tabs",
          "nebula-switcher-size",
          "nebula-switcher-title-size",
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
        if (Nebula.getPref("nebula-switcher-transparent")) {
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
            Nebula.logger.warn(`[TabSwitcher] Could not capture a tab: ${err}`);
          }
        }
        return originalCapture.call(this, tab, shouldCache);
      };
    }

    updateSize() {
      const tabs = Math.max(2, Nebula.getPref("nebula-switcher-tabs"));
      const { ctrlTab } = window;
      ctrlTab.previewsPerRow = tabs;
      Services.prefs
        .getDefaultBranch("")
        .setIntPref("browser.ctrlTab.maxPreviews", tabs);
      // Firefox makes previews smaller when more fit in a row. This cancels
      // that. At a scale of 1, the row is as wide as the screen.
      const size = Nebula.getPref("nebula-switcher-size") / 100;
      const { style } = ctrlTab.panel;
      style.setProperty(
        "--nebula-switcher-scale",
        Math.min((tabs / 10) * size, 1),
      );
      style.setProperty(
        "--nebula-switcher-title",
        Nebula.getPref("nebula-switcher-title-size") / 100,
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
          !Nebula.getPref("nebula-switcher-center") ||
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
    }

    /** nebula-switcher-shortcut: 0 Ctrl+Tab, 1 Option/Alt+Tab, 2 both. */
    addShortcut() {
      const { ctrlTab } = window;
      const shortcut = () => Nebula.getPref("nebula-switcher-shortcut");
      const { onKeyDown } = ctrlTab;
      ctrlTab.onKeyDown = function (event) {
        if (shortcut() !== 1) onKeyDown.call(this, event);
      };
      window.addEventListener(
        "keydown",
        (event) => {
          if (
            event.key !== "Tab" ||
            !event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            shortcut() === 0
          )
            return;
          event.preventDefault();
          event.stopImmediatePropagation();
          if (ctrlTab.isOpen) ctrlTab.advanceFocus(!event.shiftKey);
          else if (gBrowser.visibleTabs.length > 1) ctrlTab.open();
        },
        true,
      );
      window.addEventListener(
        "keyup",
        (event) => {
          if (event.key === "Alt" && ctrlTab.isOpen && shortcut() !== 0)
            ctrlTab.pick();
        },
        true,
      );
    }

    /** Keep clicks around the scaled panel's contents off the page. */
    shieldPage() {
      const { panel } = window.ctrlTab;
      const shield = document.createElement("div");
      shield.id = "nebula-ctrltab-background-above";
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
      panel.addEventListener("popupshown", place);
      panel.addEventListener("popuphidden", place);
      new ResizeObserver(place).observe(panel);
    }
  }

  // ========== NebulaSteadyIconsModule ==========
  /** Keeps tab icons from vanishing or changing color while a page loads. */
  class NebulaSteadyIconsModule {
    async init() {
      await Nebula.ready;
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
        if (!Nebula.getPref("nebula-steady-icons")) return;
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
      observer.observe(gBrowser.tabContainer, {
        subtree: true,
        attributeFilter: ["image"],
        attributeOldValue: true,
      });
    }

    /**
     * Some sites (GitHub) set a dark icon first and swap it for the white one
     * a moment later. Wait a little and use only the last icon the site sent.
     */
    waitForLastIcon() {
      const originalSetIcon = gBrowser.setIcon;
      const waiting = new WeakMap();
      const shown = new WeakMap(); // the site and page each tab's icon came from

      gBrowser.setIcon = function (tab, ...args) {
        const browser = tab.linkedBrowser;
        const site = browser.currentURI?.prePath;
        const page = browser.innerWindowID;
        const apply = () => {
          waiting.delete(tab);
          shown.set(tab, { site, page });
          originalSetIcon.call(this, tab, ...args);
          // Zen gives the border the site's raw file, which can be black. Use
          // the same icon as the tab.
          if (tab.hasAttribute("zen-essential"))
            gZenPinnedTabManager.setEssentialTabIcon(tab);
        };

        const previous = waiting.get(tab);
        // Set by Zen itself, not by a site: no need to wait.
        if (args.length < 2 || !Nebula.getPref("nebula-steady-icons")) {
          clearTimeout(previous?.timer);
          apply();
          return;
        }
        if (previous?.page === page) {
          previous.apply = apply;
          return;
        }
        clearTimeout(previous?.timer);
        const icon = tab.hasAttribute("image") && shown.get(tab);
        const isReload = icon && icon.site === site && icon.page !== page;
        const wait = Nebula.getPref("nebula-icon-wait");
        const entry = { page, apply };
        entry.timer = setTimeout(
          () => {
            // Skip it if the tab was closed or has moved to another page.
            if (tab.isConnected && browser.innerWindowID === page)
              entry.apply();
            else waiting.delete(tab);
          },
          // On a reload the site's icon is already showing.
          isReload ? Math.max(wait, 2000) : wait,
        );
        waiting.set(tab, entry);
      };
    }
  }

  // ========== NebulaEssentialsIconModule ==========
  /**
   * Icons have different shapes and empty margins, so some look smaller.
   * Measure the visible part of each, and how much it must grow to take up the
   * area of a full square; essentials.css limits and applies it.
   */
  class NebulaEssentialsIconModule {
    static SIZE = 32;

    init() {
      const { SIZE } = NebulaEssentialsIconModule;
      this.context = new OffscreenCanvas(SIZE, SIZE).getContext("2d", {
        willReadFrequently: true,
      });
      gBrowser.tabContainer.addEventListener(
        "load",
        ({ target }) => this.measure(target),
        true,
      );
      for (const icon of document.querySelectorAll(".tab-icon-image"))
        this.measure(icon);
    }

    measure(icon) {
      if (!icon.matches?.(".tab-icon-image") || !icon.naturalWidth) return;
      const { SIZE } = NebulaEssentialsIconModule;
      this.context.clearRect(0, 0, SIZE, SIZE);
      this.context.drawImage(icon, 0, 0, SIZE, SIZE);
      const { data } = this.context.getImageData(0, 0, SIZE, SIZE);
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
        "--nebula-icon-scale",
        `${Math.round(scale * 100)}%`,
      );
    }
  }

  // ========== NebulaWindowBackgroundModule ==========
  /**
   * Keeps the hole in the page (window-background.css) exactly under the
   * sidebar and the Library, at any width and while they slide.
   */
  class NebulaWindowBackgroundModule {
    init() {
      this.page = document.getElementById("zen-tabbox-wrapper");
      this.sidebar = document.getElementById("navigator-toolbox");
      this.shareWidth();
      this.followSidebar();
      this.followLibrary();
    }

    shareWidth() {
      const { sidebar } = this;
      const share = () => {
        const width = sidebar.getAttribute("width");
        // Zen never shows it narrower than this, even while you drag further.
        const min =
          sidebar.style.getPropertyValue("--zen-toolbox-min-width") || "0px";
        document.documentElement.style.setProperty(
          "--nebula-sidebar-width",
          `max(${width}, ${min})`,
        );
      };
      new MutationObserver(share).observe(sidebar, {
        attributeFilter: ["width"],
      });
      share();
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
      });
    }

    /**
     * Zen moves the Library frame by frame, over the sidebar if that is open.
     * Cover both, so the sidebar keeps its background until the Library is
     * there.
     */
    followLibrary() {
      const { page } = this;
      const library = document.querySelector("zen-library");
      if (!library) return;
      const titlebar = document.getElementById("titlebar");
      new MutationObserver(() => {
        const away = new DOMMatrix(getComputedStyle(library).transform).m41;
        if (library.hasAttribute("open") && away) {
          const start = page.getBoundingClientRect().left;
          let { left, right } = library.getBoundingClientRect();
          const bar = titlebar.getBoundingClientRect();
          if (bar.right > start) {
            left = Math.max(left, bar.left);
            right = Math.max(right, bar.right);
          }
          page.style.setProperty("--hole-left", `${left - start}px`);
          page.style.setProperty("--hole-right", `${right - start}px`);
        } else {
          page.style.removeProperty("--hole-left");
          page.style.removeProperty("--hole-right");
        }
      }).observe(library, { attributeFilter: ["style", "open"] });
    }
  }

  // ========== NebulaShortAddressModule ==========
  /**
   * After editing the address in the sidebar, show the short address again.
   * Zen shortens it just before the field counts as closed, so it stayed long.
   */
  class NebulaShortAddressModule {
    init() {
      new MutationObserver(() => {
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
      }).observe(gURLBar, { attributeFilter: ["breakout-extend"] });
    }
  }

  // ========== NebulaTabSweeperModule ==========
  /**
   * Closes or unloads tabs that have not been used for a while. Each window
   * looks after its own tabs. Essentials, pinned tabs, the open tabs and pages
   * that ask before closing (unsaved text) are always kept.
   */
  class NebulaTabSweeperModule {
    async init() {
      await Nebula.ready;
      if (PrivateBrowsingUtils.isWindowPrivate(window)) return;
      Nebula.watch(["nebula-sweep-enabled", "nebula-sweep-interval"], () => {
        clearInterval(this.timer);
        if (!Nebula.getPref("nebula-sweep-enabled")) return;
        const minutes = Math.max(1, Nebula.getPref("nebula-sweep-interval"));
        this.timer = setInterval(() => this.sweep(), minutes * 60_000);
      });
    }

    sweep() {
      const hours = Math.max(1, Nebula.getPref("nebula-sweep-hours"));
      const oldest = Date.now() - hours * 3_600_000;
      const unload = Nebula.getPref("nebula-sweep-action") === 1;
      const sites = Nebula.getPref("nebula-sweep-keep-sites")
        .toLowerCase()
        .split(/[\s,]+/)
        .filter(Boolean);
      // Zen's gBrowser.tabs only has the current workspace.
      const tabs = window.gZenWorkspaces?.allStoredTabs ?? gBrowser.tabs;
      for (const tab of [...tabs]) {
        if (tab.lastAccessed > oldest || this.isKept(tab, sites)) continue;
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
        tab.hasAttribute("zen-glance-tab") ||
        this.asksBeforeClosing(tab.linkedBrowser)
      )
        return true;
      if (tab.group && Nebula.getPref("nebula-sweep-keep-folders")) return true;
      if (tab.userContextId && Nebula.getPref("nebula-sweep-keep-containers"))
        return true;
      if (
        (tab.soundPlaying || tab.hasAttribute("sharing")) &&
        Nebula.getPref("nebula-sweep-keep-audible")
      )
        return true;
      let host = "";
      try {
        host = tab.linkedBrowser.currentURI.host.toLowerCase();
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

  // ========== NebulaSearchSuggestionsModule ==========
  /**
   * Hidden suggestion rows would still take arrow-key selection, so the
   * toggle switches Firefox's own address bar search suggestions instead.
   */
  class NebulaSearchSuggestionsModule {
    static PREF = "nebula-hide-search-suggestions";
    static FIREFOX_PREF = "browser.urlbar.suggest.searches";

    constructor() {
      this._prefs = null;
      this._prefObserver = { observe: () => this._sync(true) };
    }

    init() {
      try {
        this._prefs =
          globalThis.Services?.prefs ||
          ChromeUtils.importESModule("resource://gre/modules/Services.sys.mjs")
            .Services.prefs;
        this._prefs.addObserver(
          NebulaSearchSuggestionsModule.PREF,
          this._prefObserver,
        );
      } catch (err) {
        Nebula.logger.warn(
          `⚠️ [SearchSuggestions] Could not observe settings: ${err}`,
        );
      }
      this._sync(false);
    }

    // Startup only enforces the toggle; turning it off restores Firefox's value.
    _sync(changed) {
      if (!this._prefs) return;
      const { PREF, FIREFOX_PREF } = NebulaSearchSuggestionsModule;
      if (this._prefs.getBoolPref(PREF, false)) {
        this._prefs.setBoolPref(FIREFOX_PREF, false);
      } else if (changed) {
        this._prefs.clearUserPref(FIREFOX_PREF);
      }
    }

    destroy() {
      try {
        this._prefs?.removeObserver(
          NebulaSearchSuggestionsModule.PREF,
          this._prefObserver,
        );
      } catch {}
      this._prefs = null;
    }
  }

  // ========== NebulaPopupBlurModule ==========
  /**
   * Popups are separate OS windows, so CSS cannot blur behind them. The
   * toggle switches on Windows 11's acrylic backdrop for popups instead.
   */
  class NebulaPopupBlurModule {
    static PREF = "nebula-blur-popups";
    static FIREFOX_PREF = "widget.windows.mica.popups";

    constructor() {
      this._prefs = null;
      this._prefObserver = { observe: () => this._sync() };
    }

    init() {
      try {
        this._prefs =
          globalThis.Services?.prefs ||
          ChromeUtils.importESModule("resource://gre/modules/Services.sys.mjs")
            .Services.prefs;
        this._prefs.addObserver(NebulaPopupBlurModule.PREF, this._prefObserver);
      } catch (err) {
        Nebula.logger.warn(`⚠️ [PopupBlur] Could not observe settings: ${err}`);
      }
      this._sync();
    }

    // Firefox's default (2, auto) already enables the backdrop on Windows 11,
    // so only write the pref when the effective value disagrees: 0 turns it
    // off, and turning it back on drops that 0 (forcing 1 only if needed).
    _sync() {
      if (!this._prefs) return;
      const { PREF, FIREFOX_PREF } = NebulaPopupBlurModule;
      try {
        const current = this._prefs.getIntPref(FIREFOX_PREF, 2);
        if (!this._prefs.getBoolPref(PREF, true)) {
          if (current !== 0) this._prefs.setIntPref(FIREFOX_PREF, 0);
        } else if (current === 0) {
          this._prefs.clearUserPref(FIREFOX_PREF);
          if (this._prefs.getIntPref(FIREFOX_PREF, 2) === 0) {
            this._prefs.setIntPref(FIREFOX_PREF, 1);
          }
        }
      } catch (err) {
        Nebula.logger.warn(
          `⚠️ [PopupBlur] Could not sync ${FIREFOX_PREF}: ${err}`,
        );
      }
    }

    destroy() {
      try {
        this._prefs?.removeObserver(
          NebulaPopupBlurModule.PREF,
          this._prefObserver,
        );
      } catch {}
      this._prefs = null;
    }
  }

  // ========== NebulaSettingsPageModule ==========
  /**
   * Opens Nebula's own settings page from its settings button in Sine's mod
   * list. Without this script, Sine's dialog still opens from the same
   * preferences.json. Every browser window listens; the first one to see the
   * click handles it and stops the rest.
   */
  class NebulaSettingsPageModule {
    static URL = "chrome://sine/content/arcturus/nebula/settings/settings.html";
    static PAGE = /^about:(?:preferences|settings)\b/;

    constructor() {
      this._services = null;
      this._pages = new Set();
      this._onClick = this._onClick.bind(this);
    }

    init() {
      try {
        this._services =
          globalThis.Services ||
          ChromeUtils.importESModule("resource://gre/modules/Services.sys.mjs")
            .Services;
        // Sine versions without the sine: package cannot serve the page;
        // this throws there and Sine's dialog stays in use.
        Cc["@mozilla.org/chrome/chrome-registry;1"]
          .getService(Ci.nsIChromeRegistry)
          .convertChromeURL(
            this._services.io.newURI(NebulaSettingsPageModule.URL),
          );
        this._services.obs.addObserver(this, "document-element-inserted");
      } catch (err) {
        this._services = null;
        Nebula.logger.warn(`⚠️ [SettingsPage] Using Sine's dialog: ${err}`);
        return;
      }
      // Settings pages that were open before this script ran: tabs, and the
      // <browser> in Zen's own Settings window.
      for (const win of this._services.wm.getEnumerator(null)) {
        try {
          for (const browser of win.document.querySelectorAll("browser"))
            this.observe(browser.contentDocument);
        } catch {}
      }
    }

    observe(doc) {
      const page = doc?.defaultView;
      if (!page || !NebulaSettingsPageModule.PAGE.test(doc.documentURI)) return;
      this._pages.add(page);
      page.addEventListener("click", this._onClick, true);
      if (doc.documentURI.endsWith("#sineMods")) this._reopenSineMods(page);
      page.addEventListener("unload", () => this._pages.delete(page), {
        once: true,
      });
    }

    /**
     * Settings opened at Sine's mods, as after a restart, look for that page
     * before Sine has added it, and show the first page instead. Go there once
     * it exists, and keep the wrong page out of sight until then.
     */
    _reopenSineMods(page) {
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
        this._services.wm.getMostRecentWindow("navigator:browser") || window;
      win.switchToTabHavingURI(NebulaSettingsPageModule.URL, true);
      win.focus();
    }

    destroy() {
      try {
        this._services?.obs.removeObserver(this, "document-element-inserted");
      } catch {}
      for (const page of this._pages) {
        try {
          page.removeEventListener("click", this._onClick, true);
        } catch {}
      }
      this._pages.clear();
      this._services = null;
    }
  }

  // Register Nebula Modules
  Nebula.register(NebulaPolyfillModule);
  Nebula.register(NebulaGradientSliderModule);
  Nebula.register(NebulaMediaCoverArtModule);
  Nebula.register(NebulaMediaHeightModule);
  Nebula.register(NebulaMenuModule);
  Nebula.register(NebulaTabSwitcherModule);
  Nebula.register(NebulaSteadyIconsModule);
  Nebula.register(NebulaEssentialsIconModule);
  Nebula.register(NebulaWindowBackgroundModule);
  Nebula.register(NebulaShortAddressModule);
  Nebula.register(NebulaTabSweeperModule);
  Nebula.register(NebulaSearchSuggestionsModule);
  Nebula.register(NebulaPopupBlurModule);
  Nebula.register(NebulaSettingsPageModule);

  // Start the core
  Nebula.init();
})();
