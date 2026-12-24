// The shipped pages inside v3's popup: a step within them takes the place of the one before, so the browser's way back
// is not filled with them, and Escape closes the popup, which hears no key typed in here.
document.addEventListener("click", e => {
  const to = e.target.closest("tr[data-go]")?.dataset.go || e.target.closest('a[href^="#/"]')?.getAttribute("href");
  if (!to) return;
  e.preventDefault();
  e.stopPropagation(); // before the page's own step
  location.replace(to);
}, true);
document.addEventListener("keydown", e => { if (e.key === "Escape" && !e.isComposing) frameElement?.closest("dialog")?.querySelector(".close").click(); });

// Settings saves each change at once, one after another. A step away from the form, to another level or out of the popup, waits
// until all is saved; what failed, or needs reading, holds it once.
const at = q => document.querySelector(`#settings ${q}`);
let next = null; // the step that waits
let warned = null; // the warning of the last save, taken when it comes: the page clears its own when it reads the files again
let read = false; // what the last save left to read has held a step
function leave(go, stay = () => {}) { // the page around this one calls it too
  if (next) return;
  next = { go, stay };
  settle();
}
function settle() {
  const banner = at("#save-state"), wait = banner?.matches(".saving") === true;
  if (wait) {
    warned = null;
    read = false;
  } else warned ??= at("#plans-warn")?.textContent;
  if (!next) return;
  // the banner is left out: what it says is read aloud
  for (const e of banner?.parentElement.children || []) if (e !== banner) e.inert = wait;
  if (wait) return;
  const { go, stay } = next, unsaved = banner?.matches(".failed, .warn");
  next = null;
  if (read || !(unsaved || warned)) return go();
  read = true;
  if (warned) { // to the one place that is always in sight
    banner.textContent = [unsaved && banner.textContent, warned].filter(Boolean).join("\n");
    banner.className = `save-state on ${banner.matches(".failed") ? "failed" : "warn"}`;
  }
  stay();
}
document.addEventListener("DOMContentLoaded", () => new MutationObserver(settle).observe(at("#save-state"), { attributeFilter: ["class"] }));
// the page would show the other level with this one's save still out, and take the next change for this one
document.addEventListener("change", e => {
  const ws = at("#ws"), { name, id, value } = e.target;
  if (name !== "scope" && id !== "ws") return;
  e.stopPropagation();
  const to = value === "global" && name === "scope" ? "#/settings" : `#/settings/${encodeURIComponent(ws.value)}`;
  leave(() => location.replace(to), () => {
    at(`[name=scope][value=${location.hash === "#/settings" ? "global" : "workspace"}]`).checked = true;
    ws.value = ws.querySelector("[selected]").value;
  });
}, true);
