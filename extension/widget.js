// The frame between the page and the overlay: shows a hint when the local core is not running,
// and relays messages both ways (the content script in the page <-> the overlay page inside),
// so the free-mode bubble can live in the page while the palette lives in the overlay.
(() => {
  const down = document.getElementById("down"), app = document.getElementById("app");
  async function check() {
    try { const r = await fetch("http://127.0.0.1:8787/api/state", { cache: "no-store" }); down.classList.toggle("show", !r.ok); }
    catch { down.classList.add("show"); }
  }
  check(); setInterval(() => { if (!document.hidden) check(); }, 15000);   // a hint, not a heartbeat: the overlay itself reconnects
  window.addEventListener("message", e => {
    const m = e.data; if (!m || typeof m !== "object" || typeof m.type !== "string" || !m.type.startsWith("jimo:")) return;
    if (e.source === app.contentWindow) window.parent.postMessage(m, "*");
    else if (e.source === window.parent) app.contentWindow.postMessage(m, "*");
  });
})();
