// Connects to the Anna host. The host may hand us the SDK URL in the `sdk`
// query parameter (per-app origins); fall back to the documented default path.

const DEFAULT_SDK_URL = "/static/anna-apps/_sdk/latest/index.js";

/** @returns {Promise<object|null>} the AnnaAppRuntime instance, or null when running standalone */
export async function connectHost() {
  const params = new URLSearchParams(location.search);
  if (!params.get("wid")) return null; // opened outside Anna (e.g. plain file preview)

  const sdkUrl = params.get("sdk") || DEFAULT_SDK_URL;
  try {
    const { AnnaAppRuntime } = await import(sdkUrl);
    return await AnnaAppRuntime.connect();
  } catch (err) {
    console.warn("[req-deck] could not connect to the Anna host:", err);
    return null;
  }
}

/**
 * Follow the host's light/dark mode (URL param `themeMode`, e.g. light | dark | system).
 * Only the app chrome changes; slides keep their own PPT theme.
 */
export function applyColorMode() {
  const mode = new URLSearchParams(location.search).get("themeMode");
  const media = matchMedia("(prefers-color-scheme: dark)");
  const set = () => {
    const dark = mode === "dark" || ((mode === "system" || mode === "auto") && media.matches);
    document.documentElement.dataset.mode = dark ? "dark" : "light";
  };
  set();
  if (mode === "system" || mode === "auto") media.addEventListener("change", set);
}
