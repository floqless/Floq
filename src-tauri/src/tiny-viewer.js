// The pinned TinyDroid viewer owns the canvas, audio, keyboard, and socket.
// Adapt only the viewer explicitly embedded by the main window.
(() => {
  if (self === top || location.hostname !== "127.0.0.1" ||
      location.protocol !== "http:" || location.hash !== "#floq-tinydroid") return;
  document.addEventListener("DOMContentLoaded", () => {
    const screen = document.querySelector("#c");
    const fps = document.querySelector("#f");
    const memory = document.querySelector("#m");
    if (document.title !== "Tinydroid" || !screen || !fps || !memory) return;
    const style = document.createElement("style");
    style.textContent = `
      html, body { background: var(--panel, #131516) !important; overflow: hidden; gap: 0 }
      #p { background: transparent; padding: 0; box-shadow: none; border-radius: 0 }
      #k, #s { display: none }
      #c, #c.lie { background: black; width: min(100vw, calc(100vh * var(--a, .5625))); height: auto; aspect-ratio: var(--a, .5625); border-radius: 8px }
    `;
    document.head.append(style);
    const report = () => parent.postMessage({
      type: "tiny-status", fps: fps.value, memory: memory.textContent
    }, "*");
    new MutationObserver(report).observe(memory, { childList: true, characterData: true, subtree: true });
    const actions = { back: '[data-k="4"]', home: '[data-k="3"]', keyboard: "#kb", rotate: "#r" };
    window.addEventListener("message", event => {
      if (event.source !== parent || event.data?.type !== "tiny-command") return;
      const { action, value } = event.data;
      if (action === "theme" && CSS.supports("color", value)) {
        document.documentElement.style.setProperty("--panel", value);
      } else if (action === "fps" && ["0", "30", "60", "90", "120"].includes(value)) {
        fps.value = value;
        fps.dispatchEvent(new Event("change"));
      } else if (Object.hasOwn(actions, action)) {
        document.querySelector(actions[action])?.click();
        if (action !== "keyboard") screen.focus();
      }
      report();
    });
    report();
  }, { once: true });
})();
