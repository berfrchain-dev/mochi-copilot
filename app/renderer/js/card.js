// The hardscan card in its own window: the overlay sends the data through the main process; the
// header drags the window, the grip resizes it, 🔒 locks it to Jimo (it moves with him) or frees it.
import { hardHtml } from "./hardcard.js";
const esc = s => String(s ?? "").replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
const card = document.getElementById("card"), api = window.jimoOverlay;
let data = null, locked = true;
api?.card?.state?.().then(p => { if (p) { locked = !!p.locked; render(); } }).catch(() => {});
api?.card?.onData?.(d => { data = d; render(); });
function render() { if (data) card.innerHTML = hardHtml(data, esc, { locked }); }
card.addEventListener("click", async e => {
  if (e.target.closest(".hx")) { api?.card?.close?.(); return; }
  if (e.target.closest(".hlock")) { const p = await api?.card?.lock?.(!locked); if (p) { locked = !!p.locked; render(); } return; }
  const b = e.target.closest("button[data-hact]"); if (!b || !data) return;
  if (b.dataset.hact === "ca") { const ok = await api?.copy?.(data.mint); b.textContent = ok ? "copied ✓" : "CA"; setTimeout(() => { b.textContent = "CA"; }, 1200); }
  if (b.dataset.hact === "open" && data.url) api?.open?.(data.url);
});
// resize from the corner (a transparent frameless window has no native edge to grab)
const grip = document.getElementById("grip");
grip.addEventListener("pointerdown", e => {
  e.preventDefault(); grip.setPointerCapture(e.pointerId);
  let x = e.screenX, y = e.screenY, busy = false;
  const move = async ev => { if (busy) return; const dw = ev.screenX - x, dh = ev.screenY - y; if (!dw && !dh) return; busy = true; x = ev.screenX; y = ev.screenY; try { await api?.card?.resizeBy?.(dw, dh); } finally { busy = false; } };
  const up = () => { grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); };
  grip.addEventListener("pointermove", move); grip.addEventListener("pointerup", up);
});
