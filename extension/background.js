// The toolbar icon shows / hides the Jimo widget in the current Axiom / GMGN / Padre tab.
// On any other page it opens the copilot page instead.
chrome.action.onClicked.addListener(async tab => {
  if (tab?.id && /^https:\/\/([a-z0-9-]+\.)?(axiom\.trade|gmgn\.ai|padre\.gg)\//.test(tab.url || "")) {
    try { await chrome.tabs.sendMessage(tab.id, { type: "jimo:toggle" }); return; } catch { /* no content script yet (page just loaded): fall through */ }
  }
  chrome.tabs.create({ url: "http://127.0.0.1:8787/" });
});
