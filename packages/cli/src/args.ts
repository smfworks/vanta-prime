import { loopbackBindHost } from "@vanta-prime/policy";

export interface CliFlags {
  home?: string;
  port?: number;
  host: string;
  json: boolean;
  help: boolean;
  force: boolean;
  showToken: boolean;
  foreground: boolean;
  noOpen: boolean;
  restart: boolean;
  list: boolean;
  db?: string;
  offline: boolean;
  yes: boolean;
  id?: string;
  name?: string;
  description?: string;
  prompt?: string;
  revision?: string;
  operationId?: string;
  template?: string;
  origin?: string;
  from?: string;
  to?: string;
  payload?: string;
  channel?: string;
  topic?: string;
  intent?: string;
  withHook: boolean;
  withUi: boolean;
  round?: number;
  inputs: string[];
  inputsJson?: string;
  job?: string;
  status?: string;
  limit?: number;
  reconcile: boolean;
  receipt?: string;
  target?: string;
  dryRun: boolean;
  strict: boolean;
  overwrite: boolean;
  index?: string;
  keyId?: string;
  key?: string;
  publicKey?: string;
  out?: string;
  requireSigned: boolean;
  artifact: string[];
  run?: string;
  agent?: string;
  since?: string;
}

export interface ParsedArgs {
  command: string[];
  flags: CliFlags;
  rest: string[];
}

const DEFAULT_HOST = "127.0.0.1";

function takeValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const flags: CliFlags = {
    host: DEFAULT_HOST,
    json: false,
    help: false,
    force: false,
    showToken: false,
    foreground: false,
    noOpen: false,
    restart: false,
    list: false,
    offline: false,
    yes: false,
    withHook: false,
    withUi: false,
    inputs: [],
    reconcile: false,
    dryRun: false,
    strict: true,
    overwrite: false,
    requireSigned: true,
    artifact: [],
  };
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h" || arg === "--help") {
      flags.help = true;
      continue;
    }
    if (arg === "--json") {
      flags.json = true;
      continue;
    }
    if (arg === "--force") {
      flags.force = true;
      continue;
    }
    if (arg === "--show-token") {
      flags.showToken = true;
      continue;
    }
    if (arg === "--foreground") {
      flags.foreground = true;
      continue;
    }
    if (arg === "--no-open") {
      flags.noOpen = true;
      continue;
    }
    if (arg === "--restart") {
      flags.restart = true;
      continue;
    }
    if (arg === "--list") {
      flags.list = true;
      continue;
    }
    if (arg === "--offline" || arg === "--skip-network") {
      flags.offline = true;
      continue;
    }
    if (arg === "--yes" || arg === "-y") {
      flags.yes = true;
      continue;
    }
    if (arg === "--with-hook") {
      flags.withHook = true;
      continue;
    }
    if (arg === "--with-ui") {
      flags.withUi = true;
      continue;
    }
    if (arg === "--id") {
      flags.id = takeValue(argv, i, "--id");
      i += 1;
      continue;
    }
    if (arg.startsWith("--id=")) {
      flags.id = arg.slice("--id=".length);
      continue;
    }
    if (arg === "--description") {
      flags.description = takeValue(argv, i, "--description");
      i += 1;
      continue;
    }
    if (arg.startsWith("--description=")) {
      flags.description = arg.slice("--description=".length);
      continue;
    }
    if (arg === "--revision" || arg === "--operation-id" || arg === "--template") {
      const key = arg === "--revision" ? "revision" : arg === "--template" ? "template" : "operationId";
      flags[key] = takeValue(argv, i++, arg);
      continue;
    }
    if (arg === "--prompt") {
      flags.prompt = takeValue(argv, i, "--prompt");
      i += 1;
      continue;
    }
    if (arg.startsWith("--prompt=")) {
      flags.prompt = arg.slice("--prompt=".length);
      continue;
    }
    if (arg === "--origin") {
      flags.origin = takeValue(argv, i, "--origin");
      i += 1;
      continue;
    }
    if (arg.startsWith("--origin=")) {
      flags.origin = arg.slice("--origin=".length);
      continue;
    }
    if (arg === "--from") {
      flags.from = takeValue(argv, i, "--from");
      i += 1;
      continue;
    }
    if (arg.startsWith("--from=")) {
      flags.from = arg.slice("--from=".length);
      continue;
    }
    if (arg === "--to") {
      flags.to = takeValue(argv, i, "--to");
      i += 1;
      continue;
    }
    if (arg.startsWith("--to=")) {
      flags.to = arg.slice("--to=".length);
      continue;
    }
    if (arg === "--payload") {
      flags.payload = takeValue(argv, i, "--payload");
      i += 1;
      continue;
    }
    if (arg.startsWith("--payload=")) {
      flags.payload = arg.slice("--payload=".length);
      continue;
    }
    if (arg === "--channel") {
      flags.channel = takeValue(argv, i, "--channel");
      i += 1;
      continue;
    }
    if (arg.startsWith("--channel=")) {
      flags.channel = arg.slice("--channel=".length);
      continue;
    }
    if (arg === "--topic") {
      flags.topic = takeValue(argv, i, "--topic");
      i += 1;
      continue;
    }
    if (arg.startsWith("--topic=")) {
      flags.topic = arg.slice("--topic=".length);
      continue;
    }
    if (arg === "--intent") {
      flags.intent = takeValue(argv, i, "--intent");
      i += 1;
      continue;
    }
    if (arg.startsWith("--intent=")) {
      flags.intent = arg.slice("--intent=".length);
      continue;
    }
    if (arg === "--name") {
      flags.name = takeValue(argv, i, "--name");
      i += 1;
      continue;
    }
    if (arg.startsWith("--name=")) {
      flags.name = arg.slice("--name=".length);
      continue;
    }
    if (arg === "--home") {
      flags.home = takeValue(argv, i, "--home");
      i += 1;
      continue;
    }
    if (arg.startsWith("--home=")) {
      flags.home = arg.slice("--home=".length);
      continue;
    }
    if (arg === "--port") {
      flags.port = parsePort(takeValue(argv, i, "--port"));
      i += 1;
      continue;
    }
    if (arg.startsWith("--port=")) {
      flags.port = parsePort(arg.slice("--port=".length));
      continue;
    }
    if (arg === "--host") {
      flags.host = loopbackBindHost(takeValue(argv, i, "--host"));
      i += 1;
      continue;
    }
    if (arg.startsWith("--host=")) {
      flags.host = loopbackBindHost(arg.slice("--host=".length));
      continue;
    }
    if (arg === "--db") {
      flags.db = takeValue(argv, i, "--db");
      i += 1;
      continue;
    }
    if (arg.startsWith("--db=")) {
      flags.db = arg.slice("--db=".length);
      continue;
    }
    if (arg === "--round") {
      flags.round = parseRound(takeValue(argv, i, "--round"));
      i += 1;
      continue;
    }
    if (arg.startsWith("--round=")) {
      flags.round = parseRound(arg.slice("--round=".length));
      continue;
    }
    if (arg === "--input") {
      flags.inputs.push(takeValue(argv, i, "--input"));
      i += 1;
      continue;
    }
    if (arg.startsWith("--input=")) {
      flags.inputs.push(arg.slice("--input=".length));
      continue;
    }
    if (arg === "--inputs-json") {
      flags.inputsJson = takeValue(argv, i, "--inputs-json");
      i += 1;
      continue;
    }
    if (arg.startsWith("--inputs-json=")) {
      flags.inputsJson = arg.slice("--inputs-json=".length);
      continue;
    }
    if (arg === "--job") {
      flags.job = takeValue(argv, i, "--job");
      i += 1;
      continue;
    }
    if (arg.startsWith("--job=")) {
      flags.job = arg.slice("--job=".length);
      continue;
    }
    if (arg === "--status") {
      flags.status = takeValue(argv, i, "--status");
      i += 1;
      continue;
    }
    if (arg.startsWith("--status=")) {
      flags.status = arg.slice("--status=".length);
      continue;
    }
    if (arg === "--limit") {
      flags.limit = parseLimit(takeValue(argv, i, "--limit"));
      i += 1;
      continue;
    }
    if (arg.startsWith("--limit=")) {
      flags.limit = parseLimit(arg.slice("--limit=".length));
      continue;
    }
    if (arg === "--reconcile") {
      flags.reconcile = true;
      continue;
    }
    if (arg === "--receipt") {
      flags.receipt = takeValue(argv, i, "--receipt");
      i += 1;
      continue;
    }
    if (arg.startsWith("--receipt=")) {
      flags.receipt = arg.slice("--receipt=".length);
      continue;
    }
    if (arg === "--target") {
      flags.target = takeValue(argv, i, "--target");
      i += 1;
      continue;
    }
    if (arg.startsWith("--target=")) {
      flags.target = arg.slice("--target=".length);
      continue;
    }
    if (arg === "--dry-run") {
      flags.dryRun = true;
      continue;
    }
    if (arg === "--strict") {
      flags.strict = true;
      continue;
    }
    if (arg === "--no-strict") {
      flags.strict = false;
      continue;
    }
    if (arg === "--index") {
      flags.index = takeValue(argv, i, "--index");
      i += 1;
      continue;
    }
    if (arg.startsWith("--index=")) {
      flags.index = arg.slice("--index=".length);
      continue;
    }
    if (arg === "--overwrite") {
      flags.overwrite = true;
      continue;
    }
    if (arg === "--key-id") {
      flags.keyId = takeValue(argv, i, "--key-id");
      i += 1;
      continue;
    }
    if (arg.startsWith("--key-id=")) {
      flags.keyId = arg.slice("--key-id=".length);
      continue;
    }
    if (arg === "--key") {
      flags.key = takeValue(argv, i, "--key");
      i += 1;
      continue;
    }
    if (arg.startsWith("--key=")) {
      flags.key = arg.slice("--key=".length);
      continue;
    }
    if (arg === "--public-key") {
      flags.publicKey = takeValue(argv, i, "--public-key");
      i += 1;
      continue;
    }
    if (arg.startsWith("--public-key=")) {
      flags.publicKey = arg.slice("--public-key=".length);
      continue;
    }
    if (arg === "--out") {
      flags.out = takeValue(argv, i, "--out");
      i += 1;
      continue;
    }
    if (arg.startsWith("--out=")) {
      flags.out = arg.slice("--out=".length);
      continue;
    }
    if (arg === "--require-signed") {
      flags.requireSigned = true;
      continue;
    }
    if (arg === "--allow-unsigned" || arg === "--no-require-signed") {
      flags.requireSigned = false;
      continue;
    }
    if (arg === "--artifact") {
      flags.artifact.push(takeValue(argv, i, "--artifact"));
      i += 1;
      continue;
    }
    if (arg.startsWith("--artifact=")) {
      flags.artifact.push(arg.slice("--artifact=".length));
      continue;
    }
    if (arg === "--run") {
      flags.run = takeValue(argv, i, "--run");
      i += 1;
      continue;
    }
    if (arg.startsWith("--run=")) {
      flags.run = arg.slice("--run=".length);
      continue;
    }
    if (arg === "--agent") {
      flags.agent = takeValue(argv, i, "--agent");
      i += 1;
      continue;
    }
    if (arg.startsWith("--agent=")) {
      flags.agent = arg.slice("--agent=".length);
      continue;
    }
    if (arg === "--since") {
      flags.since = takeValue(argv, i, "--since");
      i += 1;
      continue;
    }
    if (arg.startsWith("--since=")) {
      flags.since = arg.slice("--since=".length);
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    positional.push(arg);
  }

  const command: string[] = [];
  if (positional[0]) command.push(positional[0]);
  if (positional[0] === "token" && positional[1]) command.push(positional[1]);
  if (positional[0] === "audit" && positional[1]) command.push(positional[1]);
  if (positional[0] === "providers" && positional[1]) command.push(positional[1]);
  if (positional[0] === "skills" && positional[1]) command.push(positional[1]);
  if (positional[0] === "index" && positional[1]) command.push(positional[1]);
  if (positional[0] === "plugins" && positional[1]) command.push(positional[1]);
  if (positional[0] === "persistent" && positional[1]) command.push(positional[1]);
  if (positional[0] === "subagents" && positional[1]) command.push(positional[1]);
  if (positional[0] === "evidence" && positional[1]) command.push(positional[1]);
  if (positional[0] === "artifacts" && positional[1]) command.push(positional[1]);
  if (positional[0] === "channels" && positional[1]) command.push(positional[1]);
  if (positional[0] === "bots" && positional[1]) command.push(positional[1]);
  if (positional[0] === "agents" && positional[1]) command.push(positional[1]);
  if (positional[0] === "agents" && positional[1] === "messages" && positional[2]) {
    command.push(positional[2]);
  }
  if (positional[0] === "observe" && positional[1]) command.push(positional[1]);
  if (positional[0] === "scheduler" && positional[1]) command.push(positional[1]);
  if (positional[0] === "improve" && positional[1]) command.push(positional[1]);
  if (positional[0] === "workflow" && positional[1]) command.push(positional[1]);
  if (positional[0] === "vcs" && positional[1]) command.push(positional[1]);
  if (positional[0] === "vcs" && positional[1] === "worktrees" && positional[2]) {
    command.push(positional[2]);
  }
  if (positional[0] === "demo" && positional[1]) command.push(positional[1]);
  if (positional[0] === "improve" && positional[1] === "lessons" && positional[2]) {
    command.push(positional[2]);
  }
  if (positional[0] === "improve" && positional[1] === "probes" && positional[2]) {
    command.push(positional[2]);
  }
  if (
    positional[0] === "improve" &&
    (positional[1] === "candidates" || positional[1] === "proposals") &&
    positional[2]
  ) {
    command.push(positional[2]);
  }
  if (positional[0] === "improve" && positional[1] === "promotions" && positional[2]) {
    command.push(positional[2]);
  }
  if (positional[0] === "improve" && positional[1] === "evidence" && positional[2]) {
    command.push(positional[2]);
  }

  const consumed = command.length;
  return {
    command,
    flags,
    rest: positional.slice(consumed),
  };
}

function parseRound(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid round '${raw}'. Use an integer >= 1.`);
  }
  return value;
}

function parseLimit(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 500) {
    throw new Error(`Invalid limit '${raw}'. Use an integer between 1 and 500.`);
  }
  return value;
}

function parsePort(raw: string): number {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port '${raw}'. Use an integer between 0 and 65535.`);
  }
  return port;
}

export const HELP_TEXT = `Vanta Prime CLI

Usage:
  vanta [--home <dir>] [--port <n>] [--host <addr>] [--json] <command>

Commands:
  init                 Initialize the home directory, token, and settings
  console              Open the Operator Console, starting the gateway if needed
  start                Start the loopback gateway
  stop                 Stop the gateway
  status               Show gateway process and health status
  doctor               Check the environment, gateway, console, provider, databases, and audit chain
  token rotate         Rotate the gateway token
  acp                  Launch the stdio ACP server against this home
  audit verify         Verify the audit hash chain (and sources if present)
  providers list       List configured model providers and secret status
  providers roles      Show configured provider roles and fallback chains
  providers test [id]  Test reachability of a provider
  rollback --list      List workspace snapshots
  rollback <id>        Restore a snapshot after integrity verification
  skills validate [path]
                       Validate SKILL.md files in layered roots or a given path
  skills import <sourceDir>
                       Import a SKILL.md library into the workspace skills root
  index keygen         Generate an Ed25519 index signing key and trust it
  index keys           List, add, or revoke trusted index public keys
  index sign <file>    Sign a skill/plugin index payload
  index verify <file>  Verify a signed skill/plugin index (unsigned envelopes fail unless --allow-unsigned)
  plugins init <dir>   Scaffold a new plugin directory
  plugins list         List installed plugins
  plugins inspect <id> Inspect an installed plugin
  plugins validate <dir>
                       Validate a plugin directory without installing
  plugins install <dir>
                       Install a plugin in the disabled state
  plugins enable <id>  Enable a plugin after permission review
  plugins disable <id> Disable an active plugin
  plugins remove <id>  Uninstall a plugin
  plugins health [id]  Check plugin host health
  persistent list      List persistent runs
  persistent status <sessionId>
                       Show one persistent run
  persistent pause <sessionId>
                       Pause a persistent run
  persistent resume <sessionId>
                       Resume a paused or blocked persistent run
  persistent stop <sessionId>
                       Stop a persistent run
  persistent plan <sessionId>
                       Show the durable task ledger for a persistent run
  persistent checkpoints <sessionId>
                       List per-round workspace checkpoints
  persistent rollback <sessionId> --round <n>
                       Restore the workspace to the checkpoint before round n
  subagents list       List subagent runs
  subagents status <id>
                       Show one subagent run
  subagents kill <id>  Kill one running subagent
  subagents kill-all   Kill every active subagent
  evidence list        List hash-bound evidence bundles
  evidence get <id>    Show one evidence bundle and integrity status
  evidence verify [id] Verify one or all stored evidence bundles
  artifacts list       List generated media artifacts and provenance hashes
  artifacts get <id>   Show one artifact provenance sidecar
  artifacts verify [id]
                       Re-hash artifact files and confirm AuditLog binding
  channels list        List configured external channel adapters
  channels send <channelId> <recipient> <text>
                       Send a policy-gated message to an allowlisted recipient
  channels receipts [channelId]
                       List tamper-evident channel delivery receipts
  bots list | get <id>
  bots create <id> [--template <slug>] [--operation-id <key>]
  bots update <id> --revision <n> [--name <name>] [--description <text>] [--prompt <text>]
  bots pause|resume|archive|restore <id> --revision <n>
  bots export <id> [yaml] | preview <file> | import <file> [--operation-id <key>]
  bots clone|impact|policy <id> | delete <id> <confirm-id> --revision <n>
  bots skills <id> list|attach|update|detach [skill] [--inputs-json <options>]
  workflow list|bind|unbind|run|runs|status [file-or-run] --agent <bot-id>
  scheduler list|history|create|update|trigger|preview --agent <bot-id> [--job <id>] [--inputs-json <options>]
  agents list          List multi-agent profiles
  agents show <id>     Show one agent profile
  agents create <id>   Create an agent profile with an isolated workspace
  agents delete <id>   Delete an agent profile
  agents routes        List deterministic routing rules
  agents resolve       Resolve a routing envelope to an enabled agent
  agents send <from> <to> <text>
                       Send a gateway-stamped agent-to-agent message
  agents messages list [agentId]
                       List durable agent-to-agent messages
  agents messages get <id>
                       Show one agent-to-agent message
  agents messages ack <id>
                       Acknowledge delivery of one agent-to-agent message
  observe timeline     List run timeline spans (--run, --agent)
  observe costs        Show token and cost totals (--agent, --since)
  scheduler history    List durable scheduled runs (--job, --status, --limit)
  scheduler receipts   List or show delivery receipts (--job, --receipt)
  scheduler missed     Inspect missed slots (--job, --reconcile)
  improve lessons list
                       List suggest-only lessons
  improve lessons search <query>
                       Search active lessons
  improve lessons get <id>
                       Show one lesson as untrusted advisory data
  improve lessons show <id>
                       Show one lesson as untrusted advisory data
  improve lessons archive <id>
                       Archive one lesson
  improve probes list  List sandboxed probe runs
  improve probes status <id>
                       Show one probe run
  improve probes kill <id>
                       Kill one running probe
  improve probes kill-all
                       Kill every active probe
  improve evidence list
                       List hash-bound evidence bundles as untrusted data
  improve evidence show <id>
                       Show one evidence bundle and its evidenceSha256
  improve candidates list
                       List scoped improve candidates
  improve candidates show <id>
                       Show one candidate with unified diff and gate results
  improve candidates approve <id>
                       Approve a probed candidate into shadow mode
  improve candidates reject <id>
                       Reject one scoped improve candidate
  improve promotions list
                       List promotion records
  improve promotions show <id>
                       Show one promotion with unified diff and gate results
  improve promotions approve <candidateId>
                       Promote a probed candidate into shadow mode
  improve promotions rollback <promotionId>
                       Roll back a shadow or promoted change
  improve demo         Run Demo D5 (Phase 4.5 recursive improvement)
  demo d5              Run Demo D5 (Phase 4.5 recursive improvement)
  workflow list        Discover *.vanta.yaml workflows in the workspace
  workflow validate <file>
                       Validate a workflow file before execution
  workflow run <file>  Run a validated workflow
  workflow runs        List durable workflow runs
  workflow status <runId>
                       Show one workflow run and its receipt
  vcs worktrees list   List isolated run worktrees
  vcs worktrees diff <runId>
                       Show a diff-first preview for one worktree
  vcs worktrees remove <runId>
                       Remove one isolated run worktree
  vcs push <runId>     Preview and push a run branch after approval

Global options:
  --home <dir>         Home/state directory (default: $VANTA_HOME or ~/.vanta-prime)
  --port <n>           Gateway port (default: 18789)
  --host <addr>        Bind address (default: 127.0.0.1)
  --json               Emit machine-readable JSON
  --help, -h           Show this help

Command options:
  init --force         Replace an existing gateway token
  init --show-token    Print the raw token after initialization
  console --no-open    Print the console URL and token file path instead of opening a browser
  start --foreground   Run the gateway in the foreground
  stop --force         SIGKILL if the process does not exit after SIGTERM
  token rotate --show-token
  token rotate --restart
  audit verify --db <path>
  doctor --offline     Skip live provider reachability (alias: --skip-network)
  plugins enable --yes Approve the permission review and enable the plugin
  plugins init --id <id> --name <name> --with-hook --with-ui
  workflow run --input key=val --inputs-json '{"key":"val"}'
`;
