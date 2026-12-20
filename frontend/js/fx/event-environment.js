/* The portal: a page's photo blooms softly around its main card, and the particle field takes on the photo's
   colours as it passes through. A 5 x 5 colour grid is sampled once per image for the particles.

   mountEventEnvironment(frame, layer, onRegion) -> { setEvent(url, card), setAnchor(card), destroy() }
     frame    the element whose box the particle canvas fills (positions are measured inside it)
     layer    the element the photo is added to
     onRegion called with { x, y, width, height, anchorX, anchorY, palette } whenever the layout changes
   With no photo, setAnchor(card) still tells the field where the card is, so the particles ripple around it. */

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function samplePalette(image) {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 5;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return [];
    context.drawImage(image, 0, 0, 5, 5);
    const pixels = context.getImageData(0, 0, 5, 5).data;
    const palette = [];
    for (let i = 0; i < pixels.length; i += 4) {
      // A transparent cell borrows its neighbour's colour so the 5 x 5 grid stays lined up with the photo.
      if (pixels[i + 3] < 32) palette.push(palette.at(-1) ?? [128, 128, 128]);
      else palette.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
    }
    return palette;
  } catch {
    // Cross-origin images without CORS permission still display; only the colour sampling is skipped.
    return [];
  }
}

export function mountEventEnvironment(frame, layer, onRegion) {
  let card = null;
  let activeImage = null;
  let observer = null;
  let raf = 0;
  let destroyed = false;
  let currentUrl = "";
  let lastKey = "";

  function update() {
    if (destroyed || !card) return;
    const frameRect = frame.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    if (!frameRect.width || !frameRect.height || !cardRect.width || !cardRect.height) return;

    const centerX = cardRect.left - frameRect.left + cardRect.width / 2;
    const centerY = cardRect.top - frameRect.top + cardRect.height / 2;
    const image = activeImage?.complete ? activeImage : null;
    let region = { x: 0, y: 0, width: 0, height: 0, anchorX: centerX, anchorY: centerY, palette: [] };

    if (image) {
      const narrow = window.matchMedia("(max-width: 960px)").matches;
      const width = narrow ? frameRect.width * 1.24 : frameRect.width * 1.02;
      const height = narrow ? Math.max(cardRect.height * 1.75, frameRect.height * 0.62) : frameRect.height * 1.12;
      const left = clamp(centerX - width * 0.5, frameRect.width - width, 0);
      const top = clamp(centerY - height * 0.5, frameRect.height - height, 0);
      region = { x: left, y: top, width, height, anchorX: centerX, anchorY: centerY, palette: image._palette || [] };
      Object.assign(image.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      layer.style.setProperty("--portal-center-x", `${centerX}px`);
      layer.style.setProperty("--portal-center-y", `${centerY}px`);
      layer.classList.add("is-active");
    }

    // Layout events arrive in bursts; only tell the field when something actually moved.
    const key = [region.x, region.y, region.width, region.height, region.anchorX, region.anchorY].map(Math.round).join(",") + (image ? "i" : "");
    if (key === lastKey) return;
    lastKey = key;
    onRegion?.(region);
  }

  const schedule = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(update);
  };

  function watchLayout() {
    observer?.disconnect();
    if (window.ResizeObserver) {
      observer = new ResizeObserver(schedule);
      observer.observe(frame);
      observer.observe(document.body); // content above the card can load late and push it down
      if (card) observer.observe(card);
    }
    update();
  }

  function setAnchor(nextCard) {
    if (destroyed || !nextCard) return;
    card = nextCard;
    lastKey = "";
    watchLayout();
  }

  function setEvent(imageUrl, nextCard) {
    if (destroyed) return;
    if (!imageUrl) { setAnchor(nextCard); return; }
    card = nextCard;
    if (imageUrl === currentUrl) { lastKey = ""; watchLayout(); return; }
    currentUrl = imageUrl;
    setAnchor(nextCard); // the ripple starts at once; the photo joins when it has loaded

    function loadImage(allowCors) {
      const image = document.createElement("img");
      image.className = "atmos__image";
      image.alt = "";
      image.decoding = "async";
      image.draggable = false;
      if (allowCors) image.crossOrigin = "anonymous";
      image.addEventListener("load", () => {
        if (destroyed || imageUrl !== currentUrl) { image.remove(); return; }
        image._palette = samplePalette(image);
        const previous = activeImage;
        activeImage = image;
        layer.append(image);
        lastKey = "";
        update();
        requestAnimationFrame(() => image.classList.add("is-visible"));
        if (previous) {
          previous.classList.remove("is-visible");
          if (!document.documentElement.classList.contains("motion")) previous.remove();
          else previous.addEventListener("transitionend", () => previous.remove(), { once: true });
        }
      }, { once: true });
      image.addEventListener("error", () => {
        image.remove();
        // Some approved image hosts do not send CORS headers. Retry without CORS so the photograph
        // still appears; the colour sampling is then skipped and the base field is used.
        if (allowCors && /^https:\/\//i.test(imageUrl) && !destroyed && imageUrl === currentUrl) loadImage(false);
        else if (image === activeImage) layer.classList.remove("is-active");
      }, { once: true });
      image.src = imageUrl;
    }
    loadImage(/^https:\/\//i.test(imageUrl));
  }

  window.addEventListener("resize", schedule, { passive: true });
  window.addEventListener("orientationchange", schedule, { passive: true });
  document.fonts?.ready?.then(schedule);

  return {
    setEvent,
    setAnchor,
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("orientationchange", schedule);
      layer.replaceChildren();
      layer.classList.remove("is-active");
    },
  };
}
