/* Camera scanner for booking QR codes. Opens the back camera, reads frames with jsQR (loaded only when needed)
   and hands each valid booking code to onCode. Everything stays on the device: no video is uploaded. */

import { h, icon } from "../core/dom.js";

const CODE = /^ENT-[A-HJ-KM-NP-Z2-9]{6}$/;
const SAME_CODE_PAUSE_MS = 4000;
const FRAME_GAP_MS = 120;

let libraryLoading = null;
function loadReader() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  libraryLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/js/vendor/jsqr/jsQR.js";
    script.onload = () => resolve(window.jsQR);
    script.onerror = () => { libraryLoading = null; reject(new Error("The scanner could not load.")); };
    document.head.append(script);
  });
  return libraryLoading;
}

/** Turn what getUserMedia throws into a sentence a door volunteer can act on. */
export function cameraProblem(err) {
  if (!window.isSecureContext) return "The camera only works on a secure (https) address. Type the code instead.";
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError": return "Camera access is blocked. Allow it from the address bar, or type the code instead.";
    case "NotFoundError":
    case "OverconstrainedError": return "No camera was found on this device. Type the code instead.";
    case "NotReadableError": return "Another app is using the camera. Close it and try again.";
    default: return err?.message || "The camera could not start. Type the code instead.";
  }
}

/**
 * onCode(code) may return a promise; scanning pauses until it settles, so one ticket is never checked twice by accident.
 * Returns { el, start, stop, active }. `el` is the panel to put on the page.
 */
export function createScanner({ onCode, onChange = () => {} }) {
  const video = h("video", { class: "scan__video", playsinline: "", muted: "", "aria-hidden": "true" });
  video.muted = true; // the attribute alone is not enough in every browser
  const hint = h("p", { class: "scan__hint", role: "status" }, "Point the camera at the guest’s QR code.");
  const stopBtn = h("button", { class: "btn btn--ghost btn--sm scan__stop", type: "button" }, icon("x"), "Stop camera");
  const el = h("div", { class: "scan", hidden: true },
    h("div", { class: "scan__view" }, video, h("span", { class: "scan__frame", "aria-hidden": "true" })), hint, stopBtn);
  const canvas = document.createElement("canvas");
  const ctx2d = canvas.getContext("2d", { willReadFrequently: true });

  let stream = null;
  let running = false;
  let paused = false;
  let timer = 0;
  let last = { code: "", at: 0 };

  async function tick() {
    if (!running) return;
    if (!paused && video.readyState >= 2 && video.videoWidth) {
      const scale = Math.min(1, 640 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frame = ctx2d.getImageData(0, 0, canvas.width, canvas.height);
      const found = window.jsQR(frame.data, frame.width, frame.height, { inversionAttempts: "dontInvert" });
      const code = found?.data?.trim().toUpperCase();
      if (code && CODE.test(code) && !(code === last.code && Date.now() - last.at < SAME_CODE_PAUSE_MS)) {
        last = { code, at: Date.now() };
        paused = true;
        navigator.vibrate?.(60);
        hint.textContent = `Read ${code}…`;
        try { await onCode(code); } catch { /* the page shows its own error */ }
        hint.textContent = "Point the camera at the next QR code.";
        setTimeout(() => { paused = false; }, 1200); // time to read the answer before the next scan
      } else if (code && !CODE.test(code)) {
        hint.textContent = "That QR code isn’t an digi ticket.";
      }
    }
    timer = window.setTimeout(() => requestAnimationFrame(tick), FRAME_GAP_MS);
  }

  async function start() {
    if (running) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error("insecure"), { name: "SecurityError" });
    await loadReader();
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } } });
    video.srcObject = stream;
    await video.play().catch(() => {});
    el.hidden = false;
    running = true;
    paused = false;
    hint.textContent = "Point the camera at the guest’s QR code.";
    onChange(true);
    tick();
  }

  function stop() {
    running = false;
    clearTimeout(timer);
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    el.hidden = true;
    onChange(false);
  }

  stopBtn.addEventListener("click", stop);
  document.addEventListener("visibilitychange", () => { if (document.hidden && running) stop(); });
  addEventListener("pagehide", stop);

  return { el, start, stop, get active() { return running; } };
}
