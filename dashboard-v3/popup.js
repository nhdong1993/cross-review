// The shipped session pages inside v3's popup: a step within them takes the place of the one before, so the browser's way back
// is not filled with them, and Escape closes the popup, which hears no key typed in here.
document.addEventListener("click", e => {
  const to = e.target.closest("tr[data-go]")?.dataset.go || e.target.closest('a[href^="#/"]')?.getAttribute("href");
  if (!to) return;
  e.preventDefault();
  e.stopPropagation(); // before the page's own step
  location.replace(to);
}, true);
document.addEventListener("keydown", e => { if (e.key === "Escape" && !e.isComposing) frameElement?.closest("dialog")?.close(); });
