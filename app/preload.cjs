// The page talks to the core over WebSocket like the browser does; the preload only marks
// that it runs inside the overlay so the renderer can add the drag handle and the close button,
// and lets the page resize its own window (a frameless transparent window has no edge to grab).
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("jimoOverlay", {
  isOverlay: true, platform: process.platform,
  resizeBy: (dw, dh) => ipcRenderer.invoke("overlay:resize-by", Number(dw) || 0, Number(dh) || 0),
  setMini: on => ipcRenderer.invoke("overlay:mini", !!on),
  // free mode: clicks pass through the window except over Jimo; the sprite drags the window
  setInteractive: on => ipcRenderer.invoke("overlay:interactive", !!on),
  hits: rects => ipcRenderer.send("overlay:hits", rects),
  moveBy: (dx, dy) => ipcRenderer.invoke("overlay:move-by", Number(dx) || 0, Number(dy) || 0),
  setFree: on => ipcRenderer.invoke("overlay:free", !!on),
  moved: () => ipcRenderer.invoke("overlay:moved"),
  copy: text => ipcRenderer.invoke("overlay:copy", String(text || "")),
  open: url => ipcRenderer.invoke("overlay:open", String(url || "")),
  // the hardscan card window (shown from the overlay, driven from the card itself)
  card: {
    show: data => ipcRenderer.send("card:show", data),
    hide: () => ipcRenderer.send("card:hide"),
    state: () => ipcRenderer.invoke("card:state"),
    lock: on => ipcRenderer.invoke("card:lock", !!on),
    resizeBy: (dw, dh) => ipcRenderer.invoke("card:resize-by", Number(dw) || 0, Number(dh) || 0),
    close: () => ipcRenderer.invoke("card:close"),
    onData: cb => ipcRenderer.on("card:data", (e, d) => cb(d)),
    onClosed: cb => ipcRenderer.on("card:closed", () => cb()),
  },
});
