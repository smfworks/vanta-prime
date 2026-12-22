// Sets the theme before the first paint. This is a separate file because the
// gateway's Content-Security-Policy blocks inline scripts. src/theme.ts takes
// over once the app loads; commands.test.ts checks that both agree.
(function () {
  var saved = null;
  try {
    saved = localStorage.getItem("vanta-prime.theme");
  } catch (error) {
    // Storage can be unavailable. The system setting still applies.
  }
  var theme =
    saved === "dark" || saved === "light"
      ? saved
      : matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark";
  document.documentElement.setAttribute("data-theme", theme);
})();
