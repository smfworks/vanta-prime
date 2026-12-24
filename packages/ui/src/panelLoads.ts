/** Independent data domains. One failing domain never affects another. */
export const PANEL_LOAD_TITLES = {
  approvals: "Couldn't load pending approvals",
  integrity: "Couldn't check integrity status",
  capabilities: "Couldn't load permissions",
  onboarding: "Couldn't load setup options",
  sessions: "Couldn't load sessions",
  transcript: "Couldn't load this conversation",
  improve: "Couldn't load improvements",
  agents: "Couldn't load agents and traces",
  snapshots: "Couldn't load snapshots",
  schedules: "Couldn't load schedules",
  history: "Couldn't load schedule history",
  workflows: "Couldn't load workflows",
  persistent: "Couldn't load the persistent run",
  subagents: "Couldn't load subagents",
  sources: "Couldn't load sources",
  skills: "Couldn't load skills",
  indexes: "Couldn't load signed indexes",
  plugins: "Couldn't load plugins",
  providers: "Couldn't load providers and media",
  channels: "Couldn't load channels",
} as const;

export type PanelLoadKey = keyof typeof PANEL_LOAD_TITLES;

export const PANEL_LOAD_KEYS = Object.keys(PANEL_LOAD_TITLES) as PanelLoadKey[];

export interface PanelLoadState {
  /** True once this domain has loaded at least once in this console session. */
  loaded: boolean;
  error?: string;
}

export type PanelLoads = Partial<Record<PanelLoadKey, PanelLoadState>>;

export const botPanels = {
  skills: "botSkills.list",
  automations: "automations.list",
  workflows: "botWorkflows.list",
  memory: "botContext.summary",
  activity: "botActivity.list",
} as const;
