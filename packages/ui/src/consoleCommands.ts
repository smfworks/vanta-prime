import { navigationCommands, type Command } from "./commands.js";
import { THEME_OPTIONS, type ThemePreference } from "./theme.js";

export interface ConsoleCommandContext {
  modifier: string;
  sessionId: string;
  sessions: ReadonlyArray<{ id: string; title: string }>;
  presets: ReadonlyArray<{ id: string; label: string; summary: string; current: boolean }>;
  theme: ThemePreference;
  /** False until settings load, so the palette never offers to flip an unknown value. */
  regulatoryReady: boolean;
  regulatoryOn: boolean;
  activeSubagents: number;
  persistentRunActive: boolean;
  go: (hash: string) => void;
  openSession: (id: string) => void;
  setTheme: (theme: ThemePreference) => void;
  newChat: () => void;
  focusComposer: () => void;
  showShortcuts: () => void;
  verifyAudit: () => void;
  refreshAll: () => void;
  checkProviders: () => void;
  checkIntegrity: () => void;
  openWizard: () => void;
  /** Each of these opens a confirmation. None acts on its own. */
  confirm: {
    preset: (id: string) => void;
    regulatory: () => void;
    stopSubagents: () => void;
    stopPersistentRun: () => void;
    signOut: () => void;
  };
}

/** Everything the command palette offers right now. */
export function consoleCommands(context: ConsoleCommandContext): Command[] {
  const { confirm } = context;
  const action = (
    id: string,
    label: string,
    run: () => void,
    extra: Partial<Command> = {}
  ): Command => ({ id: `do:${id}`, group: "Actions", label, run, ...extra });

  return [
    action("new-chat", "New chat", context.newChat, {
      shortcut: `${context.modifier}+Shift+O`,
      keywords: "session conversation start",
    }),
    action("compose", "Write a message", context.focusComposer, {
      shortcut: "/",
      keywords: "focus composer prompt",
    }),
    action("verify-audit", "Verify the audit chain", context.verifyAudit, {
      keywords: "integrity check hash log",
    }),
    action("check-providers", "Check provider health", context.checkProviders, {
      keywords: "doctor diagnose model test",
    }),
    action("check-integrity", "Check integrity now", context.checkIntegrity, {
      keywords: "doctor diagnose lockdown",
    }),
    action("refresh", "Refresh everything", context.refreshAll, {
      keywords: "reload status update",
    }),
    ...(context.regulatoryReady
      ? [
          action(
            "regulatory",
            `Turn ${context.regulatoryOn ? "off" : "on"} Regulatory Mode…`,
            confirm.regulatory,
            { keywords: "validated sources citations" }
          ),
        ]
      : []),
    ...(context.activeSubagents > 0
      ? [
          action("stop-subagents", "Stop all subagents…", confirm.stopSubagents, {
            hint: `${context.activeSubagents} active`,
            keywords: "kill cancel",
          }),
        ]
      : []),
    ...(context.persistentRunActive
      ? [
          action("stop-persistent", "Stop the persistent run…", confirm.stopPersistentRun, {
            keywords: "kill cancel",
          }),
        ]
      : []),
    action("wizard", "Open the setup wizard", context.openWizard, { keywords: "onboarding" }),
    action("shortcuts", "Show keyboard shortcuts", context.showShortcuts, {
      shortcut: "?",
      keywords: "help keys",
    }),
    action("sign-out", "Sign out…", confirm.signOut, { keywords: "log out disconnect" }),
    ...navigationCommands(context.go, context.sessionId),
    ...context.sessions.map((session): Command => ({
      id: `chat:${session.id}`,
      group: "Chats",
      label: session.title,
      keywords: session.id,
      current: session.id === context.sessionId,
      run: () => context.openSession(session.id),
    })),
    ...context.presets.map((preset): Command => ({
      id: `preset:${preset.id}`,
      group: "Permission presets",
      label: `Apply ${preset.label}…`,
      keywords: `posture ${preset.summary}`,
      current: preset.current,
      run: () => confirm.preset(preset.id),
    })),
    ...THEME_OPTIONS.map((option): Command => ({
      id: `theme:${option.value}`,
      group: "Theme",
      label: `${option.label} theme`,
      keywords: "appearance mode colour color",
      current: option.value === context.theme,
      run: () => context.setTheme(option.value),
    })),
  ];
}

import { botHref } from "./botNavigation.js";
import type { Bot } from "./botStore.js";
export function botCommands(bots: Bot[]): Command[] {
  return [
    {
      id: "fleet",
      group: "Go to",
      label: "Fleet",
      run: () => {
        location.hash = "#/fleet";
      },
    },
    ...bots.map((b): Command => ({
      id: "bot-" + b.botId,
      group: "Go to",
      label: "Switch to " + b.name,
      hint: b.botId,
      keywords: b.identity.role,
      run: () => {
        location.hash = botHref(b.botId, "chat");
      },
    })),
  ];
}
