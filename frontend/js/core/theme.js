export const THEMES = [
  { id: "zerog", name: "Zero-G", color: "#0a0618" },
  { id: "daylight", name: "Daylight", color: "#f6f3ff" },
];
const KEY = "end-theme";

export const currentTheme = () => THEMES.find((t) => t.id === document.documentElement.dataset.theme) || THEMES[0];
export const nextTheme = () => THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length];

export function setTheme(id) {
  const theme = THEMES.find((t) => t.id === id) || THEMES[0];
  document.documentElement.dataset.theme = theme.id;
  try { localStorage.setItem(KEY, theme.id); } catch { /* private mode: choice just won't persist */ }
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme.color);
  document.dispatchEvent(new CustomEvent("themechange", { detail: theme }));
  return theme;
}

/** The animation modules take their colours from CSS custom properties, so a theme is one set of values. */
export function fxConfig() {
  const style = getComputedStyle(document.documentElement);
  const read = (name) => style.getPropertyValue(name).trim().replace(/^["']|["']$/g, "");
  const list = (name) => read(name).split(",").map((s) => s.trim()).filter(Boolean);
  return {
    bg: read("--bg"),
    agColors: list("--fx-ag-colors"),
    agLight: read("--fx-ag-light") === "1",
  };
}
