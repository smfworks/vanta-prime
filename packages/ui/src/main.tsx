import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App.js";
import { isServedByGateway, saveGatewayAddress } from "./gateway.js";
import { themeController } from "./theme.js";
import { browserTokenStorage, takeFragmentToken } from "./tokenStorage.js";
import "./index.css";

/** `vanta console` opens the page with the operator token in the fragment. */
function acceptLaunchToken(): boolean {
  let accepted = false;
  try {
    accepted = takeFragmentToken(window, browserTokenStorage().session);
  } catch {
    // Storage can be unavailable in restricted browser contexts.
  }
  // The token belongs to the gateway that served this page, so an address
  // saved earlier must not receive it.
  if (accepted && isServedByGateway(document)) saveGatewayAddress(window.location.origin);
  return accepted;
}

// Follows system and other-tab changes from the start, even on the sign-in screen.
themeController();
// This must run before the first render, because rendering starts the router.
acceptLaunchToken();
// Opening a launch link in a tab that already shows the console only changes the hash.
window.addEventListener("hashchange", () => {
  if (acceptLaunchToken()) window.location.reload();
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
