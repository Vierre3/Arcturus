// Video window (picture in picture): Arc-like behaviour. Its look is in
// arcturus/modules/video-window.css.

const setting = (type, name, fallback) => Services.prefs[`get${type}Pref`](name, fallback);
const arcControls = setting("Bool", "arcturus-pip-controls", true);

if (arcControls) {
  // Zen skips 5 seconds per click: send its message again for the rest.
  const seconds = setting("Int", "arcturus-pip-skip", 15);
  document.documentElement.style.setProperty("--arcturus-pip-skip", `"${seconds}"`);
  for (const [id, message, label] of [
    ["seekBackward", "PictureInPicture:SeekBackward", "Skip back"],
    ["seekForward", "PictureInPicture:SeekForward", "Skip ahead"],
  ]) {
    const button = document.getElementById(id);
    button.title = `${label} ${seconds} seconds`;
    button.addEventListener("click", () => {
      for (let done = 5; done < seconds; done += 5) {
        Player.actor.sendAsyncMessage(message);
      }
    });
  }

  // Normal tooltips: the built-in ones are drawn inside the window and get cut off.
  document.getElementById("controls").addEventListener("mouseover", ({ target }) => {
    if (target.hasAttribute("tooltip") && !target.id.startsWith("seek")) {
      target.title = target.getAttribute("tooltip");
    }
  });
}

// Where the window goes in a corner of the screen, with the same space to the
// screen's edge as from the sidebar to the window's.
const cornerSpot = (right, bottom, width, height) => {
  const { availLeft, availTop, availWidth, availHeight } = screen;
  const gap = Services.prefs.getIntPref("zen.theme.content-element-separation", 8) * 1.5;
  return {
    left: right ? availLeft + availWidth - width - gap : availLeft + gap,
    top: bottom ? availTop + availHeight - height - gap : availTop + gap,
  };
};
const isRight = (left, width) => left + width / 2 > screen.availLeft + screen.availWidth / 2;
const isBottom = (top, height) => top + height / 2 > screen.availTop + screen.availHeight / 2;

// Smallest size: the short side keeps room for the three rows of buttons at their
// smallest (16, 24 and 16px) and the space around them, 90px in all. The long side
// follows the video's shape.
if (arcControls) {
  const SHORT_SIDE = Math.max(90, setting("Int", "arcturus-pip-min-size", 90));
  const snap = setting("Bool", "arcturus-pip-snap", true);
  const setMinimum = (width, height) => {
    const scale = SHORT_SIDE / Math.min(width, height);
    const minWidth = Math.round(width * scale);
    const minHeight = Math.round(height * scale);
    const { style } = document.documentElement;
    style.minWidth = `${minWidth}px`;
    style.minHeight = `${minHeight}px`;
    return scale > 1 ? { width: minWidth, height: minHeight } : { width, height };
  };

  const otherWindows = () =>
    [...Services.wm.getEnumerator("Toolkit:PictureInPicture")].filter(
      win => win !== window && !win.closed
    );

  // Zen keeps the top left point when the video's shape changes, which moves the
  // window out of its corner: put it back in the nearest one.
  const { resizeToVideo } = Player;
  Player.resizeToVideo = function ({ left, top, width, height }) {
    const size = setMinimum(width, height);
    // With several video windows, keep the free spot Zen found next to the others.
    const spot = !snap || otherWindows().length
      ? { left, top }
      : cornerSpot(isRight(left, width), isBottom(top, height), size.width, size.height);
    const apply = () => resizeToVideo.call(this, { ...spot, ...size });
    if (size.width === outerWidth && size.height === outerHeight) {
      apply();
    } else {
      // Wait for the new minimum to apply, or the old one would limit this resize.
      requestAnimationFrame(() => requestAnimationFrame(apply));
    }
  };

  // When the window opens, and when an older one that was in its way closes.
  const settle = () =>
    Player.resizeToVideo({ left: screenX, top: screenY, width: outerWidth, height: outerHeight });
  settle();
  for (const win of otherWindows()) {
    win.addEventListener("unload", () => setTimeout(settle, 100), { once: true });
  }
}

// Swipe with two fingers to send the window to another corner of the screen.
if (setting("Bool", "arcturus-pip-swipe", true)) {
  let x = 0;
  let y = 0;
  let lastTime = 0;
  let moved = false;

  const slideTo = (left, top) => {
    const fromX = screenX;
    const fromY = screenY;
    const start = performance.now();
    const step = now => {
      const t = Math.min((now - start) / 300, 1);
      const eased = 1 - (1 - t) ** 3;
      moveTo(fromX + (left - fromX) * eased, fromY + (top - fromY) * eased);
      if (t < 1) {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  };

  addEventListener("wheel", event => {
    // Trackpads scroll in pixels, mouse wheels in lines. Ctrl means a pinch.
    if (event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL || event.ctrlKey || document.fullscreenElement) {
      return;
    }
    if (event.timeStamp - lastTime > 100) {
      x = y = 0; // a new swipe
      moved = false;
    }
    lastTime = event.timeStamp;
    if (moved) {
      return; // the rest of the same swipe
    }
    x -= event.deltaX;
    y -= event.deltaY;
    const distance = Math.max(Math.abs(x), Math.abs(y));
    if (distance < 30) {
      return;
    }
    moved = true;

    // A mostly straight swipe changes one side, a diagonal one changes both.
    const right = Math.abs(x) > distance / 2 ? x > 0 : isRight(screenX, outerWidth);
    const bottom = Math.abs(y) > distance / 2 ? y > 0 : isBottom(screenY, outerHeight);
    const { left, top } = cornerSpot(right, bottom, outerWidth, outerHeight);
    slideTo(left, top);
  });
}
