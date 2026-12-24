# Console accessibility

Use **Tab** to reach **Skip to workspace** and **Enter** to focus the main landmark. In the bot rail use Up, Down, Home or End, then Enter. On small screens use **Switch bot**. Control+Shift+B or Command+Shift+B opens the switcher. Type a name and press Enter to open the first match.

Use Tab and Shift+Tab inside dialogs. Escape closes the current dialog and returns focus to its opener when available. Connection and response changes are announced separately from the transcript so you can read at your own pace. The bot face shows dots while working, a smile for unread completion and a check for read completion. Text labels remain available alongside visual status.

The console follows system reduced motion preferences. Keyboard focus uses an outline in both themes. Scroll individual code blocks or workspace navigation horizontally where needed.

## Release checks

Run `pnpm typecheck`, `pnpm -r build`, `pnpm test` and `pnpm test:ui-smoke` in a browser-capable environment. The Chromium harness checks serious and critical axe findings. Token tests target 4.5:1 for ordinary text and 3:1 for control boundaries and focus.

Manually check dark and light themes with a screen reader, keyboard alone and actual 200% browser zoom. The automated 640×400 viewport approximates reflow at that zoom on a 1280×800 display. Confirm the composer and Send remain reachable, modal focus returns, and streaming does not interrupt reading. Repeat on a 390×844 mobile viewport.
