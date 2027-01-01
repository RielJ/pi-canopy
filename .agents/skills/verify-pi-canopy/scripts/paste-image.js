// Page expression for `agent-browser eval`: paste a PNG over the 5 MB upload limit into
// the composer the way the browser delivers a clipboard paste (a `paste` ClipboardEvent whose
// clipboardData holds the file).
// agent-browser's own `clipboard` command writes text only, so this is the closest real path.
(() => {
  // Noise, which PNG can't compress: about 3 bytes per pixel.
  const canvas = Object.assign(document.createElement("canvas"), { width: 2500, height: 1250 });
  const noise = new ImageData(canvas.width, canvas.height);
  const pixels = new Uint32Array(noise.data.buffer);
  for (let i = 0; i < pixels.length; i += 1) pixels[i] = (Math.random() * 0x1000000) | 0xff000000;
  canvas.getContext("2d").putImageData(noise, 0, 0);
  const b64 = canvas.toDataURL("image/png").split(",")[1];
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const file = new File([bytes], "pasted.png", { type: "image/png" });
  const data = new DataTransfer();
  data.items.add(file);
  const target = document.querySelector('textarea[aria-label="Message text"]');
  if (target === null) return "no composer textarea";
  target.focus();
  const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  const handled = !target.dispatchEvent(event);
  const size = `${(file.size / 1024 / 1024).toFixed(1)} MB`;
  return handled ? `paste of ${size} handled` : "paste not handled";
})();
