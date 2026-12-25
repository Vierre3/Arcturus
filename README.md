<p align="center"><img src="https://raw.githubusercontent.com/Vierre3/Arcturus/main/screenshots/banner.png" alt="Arcturus: an Arc-style theme for Zen Browser" width="100%"></p>

<p align="center">
  <a href="https://github.com/Vierre3/Arcturus/blob/main/CHANGELOG.md"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FVierre3%2FArcturus%2Fmain%2Ftheme.json&query=%24.version&label=version&color=d9714e" alt="Version"></a>
  <a href="https://zen-browser.app/"><img src="https://img.shields.io/badge/Zen-1.28-8f3a34" alt="Zen 1.28"></a>
  <a href="https://github.com/CosmoCreeper/Sine"><img src="https://img.shields.io/badge/installs_with-Sine-3b1420" alt="Installs with Sine"></a>
  <a href="https://github.com/ItsTatsuya/Nebula-Nova"><img src="https://img.shields.io/badge/based_on-Nebula_Nova-312a63" alt="Based on Nebula Nova"></a>
  <a href="https://github.com/Vierre3/Arcturus/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-e8833a" alt="License: GPL-3.0"></a>
</p>

<p align="center">
  <a href="https://github.com/Vierre3/Arcturus#install-on-zen-browser">Install</a> ·
  <a href="https://github.com/Vierre3/Arcturus#what-it-adds-to-nebula-nova">Features</a> ·
  <a href="https://github.com/Vierre3/Arcturus#settings">Settings</a> ·
  <a href="https://github.com/Vierre3/Arcturus/blob/main/CHANGELOG.md">Changelog</a>
</p>

Arcturus is a [Zen Browser](https://zen-browser.app/) mod that makes Zen look and work more like the Arc browser: a floating glass sidebar in your workspace color, a tab switcher with previews, and Arc-style picture in picture. It is based on [Nebula Nova](https://github.com/ItsTatsuya/Nebula-Nova) and installs with [Sine](https://github.com/CosmoCreeper/Sine). One settings page covers everything, with no CSS to write.

![Zen Browser with the Arcturus theme: a see-through floating sidebar with a music player, and the tab switcher with page previews](screenshots/arcturus.png)

## What it adds to Nebula Nova

- **Glass sidebar and Library** that show the window's own background, like the border around the page, so the page behind never changes their color.
- **Tab switcher** with see-through previews, centered on the window, opened with Ctrl+Tab, Option+Tab or both. The number of tabs and their size are up to you.
- **Picture in picture** laid out like Arc's, in a video window that opens in a corner and moves between corners with a two-finger swipe.
- **Automatic tab clean-up**: unused tabs are closed after 24 hours, or unloaded, or after another time you choose. Essentials, pinned tabs, and tabs in folders or containers are kept. You can turn it off under **Unused tabs**.
- **Address bar** edited in place when you click it in the sidebar.
- **Essentials** with a border in the icon's colors, and icons of even size that stay steady while pages load.

## Install on Zen Browser

1. Install [Sine](https://github.com/CosmoCreeper/Sine).
2. If you have Nebula Nova, remove it: this mod already contains it. Your Nebula settings are kept.
3. In `about:config`, set `sine.allow-unsafe-js` to `true`. Sine needs this to run the scripts of mods that are not in its store.
4. In Zen, open **Settings → Sine Mods** (Cosine Mods in the Cosine version) and install from `https://github.com/Vierre3/Arcturus`.
5. Restart Zen.

## Settings

![The Arcturus settings page in Zen Browser](screenshots/settings.png)

Open **Settings → Sine Mods → Arcturus → ⚙**. Changes apply right away, except where a note says otherwise. You can search, export, import and reset them.

The sidebar's window background needs compact mode with the sidebar on the left. Elsewhere, Nebula's glass is used.

Made and tested on macOS with Zen 1.28. Windows and Linux have not been tested; choose Ctrl+Tab for the tab switcher there.

## Credits

- [Nebula Nova](https://github.com/ItsTatsuya/Nebula-Nova) 4.3.0 by ItsTatsuya, itself from [Zen-Nebula](https://github.com/JustADumbPrsn/Zen-Nebula) by JustAdumbPrsn. Most of this mod is their work. Please report problems here, not to them.
- Nebula's own inspirations: [Natsumi Browser](https://github.com/greeeen-dev/natsumi-browser), [Lacuna](https://github.com/Tanay-Kar/Lacuna), [My Internet](https://github.com/sameerasw/my-internet), [Pineapple Fried](https://github.com/TheBigWazz/Pineapple-Fried), [Advanced Tab Groups](https://github.com/TFFC-Anoms12/Advanced-Tab-Groups) and NoGaps by Comp-Tech-Guy.

Not affiliated with Arc or The Browser Company.

## License

[GPL-3.0](LICENSE), like Nebula Nova.
