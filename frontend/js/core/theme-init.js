/* Runs synchronously in <head> (before first paint) so the chosen appearance never flashes.
   It also decides whether motion is allowed: html.motion is present unless the device asks for reduced
   motion or the visitor chose "Calm motion" in the footer. Every animation (CSS and JS) keys off that one class. */
(function () {
  var root = document.documentElement;
  root.classList.add("js");
  var theme = null, calm = false;
  try {
    theme = localStorage.getItem("end-theme");
    calm = localStorage.getItem("end-motion") === "calm";
  } catch (e) { /* storage blocked: fall through to defaults */ }
  if (theme !== "zerog" && theme !== "daylight") {
    var light = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
    theme = light ? "daylight" : "zerog";
  }
  root.setAttribute("data-theme", theme);
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (calm) root.setAttribute("data-calm", "");
  if (!reduce && !calm) root.classList.add("motion");

  // The doors intro (markup in partials/header.html, motion in css/motion.css): once per browser session, only when
  // motion is allowed, and never where people are in a hurry (door scanning, paying) or mid sign-in.
  if (root.classList.contains("motion") && !/^\/(door|pay|payment|staff|auth)(\/|$)/.test(location.pathname)) {
    try {
      if (!sessionStorage.getItem("end-intro")) {
        sessionStorage.setItem("end-intro", "1");
        root.classList.add("is-intro", "is-intro-wait");
        setTimeout(function () { root.classList.remove("is-intro-wait"); }, 1800); // the page's own entrance starts as the doors part
        setTimeout(function () { root.classList.remove("is-intro"); }, 2600);
      }
    } catch (e) { /* storage blocked: no intro, nothing lost */ }
  }
})();
