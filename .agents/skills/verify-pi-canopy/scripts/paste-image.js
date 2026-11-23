// Page expression for `agent-browser eval`: paste a 1x1 PNG into the composer the way the browser
// delivers a clipboard paste (a `paste` ClipboardEvent whose clipboardData holds the file).
// agent-browser's own `clipboard` command writes text only, so this is the closest real path.
(() => {
  const b64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const file = new File([bytes], "pasted.png", { type: "image/png" });
  const data = new DataTransfer();
  data.items.add(file);
  const target = document.querySelector('textarea[aria-label="Message text"]');
  if (target === null) return "no composer textarea";
  target.focus();
  const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  const handled = !target.dispatchEvent(event);
  return handled ? "paste handled" : "paste not handled";
})();
