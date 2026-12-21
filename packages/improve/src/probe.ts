import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DockerBackend,
  DockerBackendError,
  LocalBackend,
  resolveWithin,
  type DockerBackendOptions,
  type ExecutionBackend,
} from "@vanta-prime/backends";
import { scrubSecrets } from "@vanta-prime/policy";
import {
  CONCURRENCY_SLOTS_MAX,
  SlotQueue,
  type BudgetProfile,
} from "@vanta-prime/persistent";
import { sha256Canonical } from "@vanta-prime/verify";

export type ProbeIsolationMode = "docker" | "sandbox-copy";
export type ProbeProfile = BudgetProfile;
export type ProbeStatus =
  | "queued"
  | "running"
  | "passed"
  | "failed"
  | "killed"
  | "budget_exceeded";

export interface ProbeBudget {
  maxRounds: number;
  maxWallClockMs: number;
  maxTotalTokens: number | null;
  profile: ProbeProfile;
  concurrencySlots: number;
}

export interface ProbeFixture {
  id: string;
  description: string;
  command?: string;
  check?: (
    workspaceCopyDir: string,
    signal?: AbortSignal
  ) => Promise<{ passed: boolean; output: string }>;
}

export interface ProbeCandidatePatch {
  path: string;
  content: string;
}

export interface ProbeFixtureResult {
  fixtureId: string;
  baselinePassed: boolean;
  candidatePassed: boolean;
  outputExcerpt: string;
}

export interface ProbeRun {
  probeId: string;
  status: ProbeStatus;
  isolation: ProbeIsolationMode;
  profile: ProbeProfile;
  baselinePassCount: number;
  candidatePassCount: number;
  totalFixtures: number;
  regressions: number;
  fixtureResults: ProbeFixtureResult[];
  candidateDiffSha256: string;
  evidenceRefs: string[];
  usage: { rounds: number; activeMs: number; tokens: number };
  containerId?: string;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  error?: string;
}

export interface ProbeRunInput {
  fixtures: ProbeFixture[];
  candidatePatches: ProbeCandidatePatch[];
  isolation?: ProbeIsolationMode;
  budget?: Partial<ProbeBudget>;
  evidenceRefs?: string[];
  signal?: AbortSignal;
}

export type ProbeFixtureRunner = (input: {
  workspaceCopyDir: string;
  fixture: ProbeFixture;
  isolation: ProbeIsolationMode;
  backend: ExecutionBackend;
  signal?: AbortSignal;
}) => Promise<{ passed: boolean; output: string; tokens?: number }>;

export interface ProbeRunnerOptions {
  workspaceRoot: string;
  stagingBaseDir?: string;
  docker?: DockerBackendOptions;
  runner?: ProbeFixtureRunner;
  scrubFn?: (text: string) => string;
  isLockdownActive?: () => boolean;
  onUpdated?: (run: ProbeRun) => void;
  defaultProfile?: ProbeProfile;
}

export interface IsolatedWorkspaceCopy {
  copyDir: string;
  cleanup: () => Promise<void>;
}

export class ProbeRunnerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message.includes(code) ? message : `${code}: ${message}`);
    this.code = code;
    this.name = "ProbeRunnerError";
  }
}

export const PROBE_ID_PATTERN = /^prb_[a-f0-9]{12}$/;
export const DOCKER_UNAVAILABLE = "DOCKER_UNAVAILABLE" as const;
export const PROTECTED_PROBE_PATH = "PROTECTED_PROBE_PATH" as const;
export const PROBE_PATH_TRAVERSAL = "PROBE_PATH_TRAVERSAL" as const;
export const INTEGRITY_LOCKDOWN = "INTEGRITY_LOCKDOWN" as const;
export const PROBE_NOT_FOUND = "PROBE_NOT_FOUND" as const;

const OUTPUT_EXCERPT_MAX = 500;
const DEFAULT_FRONTIER_SLOTS = 3;

const EXCLUDED_DIR_NAMES = new Set([
  ".vanta",
  "snapshots",
  "verify",
  "improve",
  "persistent",
  "subagents",
  "node_modules",
  ".git",
  "evidence",
  ".ssh",
  ".aws",
]);

const PROTECTED_PATH_TOKENS = [
  "policy",
  "capabilities",
  "capability",
  "verifier",
  "verify",
  "lockdown",
  "snapshots",
  "snapshot",
  "audit",
  "evidence",
  "improve",
  "integrity",
  "persistent",
  "subagents",
  ".git",
  ".vanta",
  ".env",
] as const;

const DEFAULT_PROBE_BUDGETS: Record<ProbeProfile, Omit<ProbeBudget, "profile">> = {
  local: {
    maxRounds: 12,
    maxWallClockMs: 30 * 60_000,
    maxTotalTokens: 400_000,
    concurrencySlots: 1,
  },
  frontier: {
    maxRounds: 40,
    maxWallClockMs: 120 * 60_000,
    maxTotalTokens: 1_500_000,
    concurrencySlots: DEFAULT_FRONTIER_SLOTS,
  },
};

interface LiveProbe {
  record: ProbeRun;
  abort: AbortController;
  copyDir?: string;
  backend?: ExecutionBackend;
  completion: Promise<ProbeRun>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function newProbeId(): string {
  return `prb_${crypto.randomBytes(6).toString("hex")}`;
}

function positiveInt(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.trunc(value));
}

export function resolveProbeBudget(
  profile: ProbeProfile,
  overrides?: Partial<ProbeBudget>
): ProbeBudget {
  const base = DEFAULT_PROBE_BUDGETS[profile];
  const requestedSlots = positiveInt(
    overrides?.concurrencySlots,
    base.concurrencySlots
  );
  const concurrencySlots =
    profile === "local"
      ? 1
      : Math.min(CONCURRENCY_SLOTS_MAX, Math.max(1, requestedSlots), DEFAULT_FRONTIER_SLOTS);
  const maxTotalTokens =
    overrides?.maxTotalTokens === null
      ? null
      : overrides?.maxTotalTokens === undefined
        ? base.maxTotalTokens
        : Math.max(1, Math.trunc(overrides.maxTotalTokens));
  return {
    maxRounds: positiveInt(overrides?.maxRounds, base.maxRounds),
    maxWallClockMs: positiveInt(overrides?.maxWallClockMs, base.maxWallClockMs),
    maxTotalTokens,
    profile,
    concurrencySlots,
  };
}

function normalizeRelPath(relPath: string): string {
  return relPath.replaceAll("\\", "/").replace(/^\/+/, "");
}

function isSecretOrControlName(name: string): boolean {
  if (EXCLUDED_DIR_NAMES.has(name)) return true;
  if (name === ".env" || name.startsWith(".env.")) return true;
  if (name.endsWith(".key") || name.endsWith(".pem")) return true;
  if (name === "vanta.db" || name.startsWith("vanta.db")) return true;
  if (name.startsWith("audit")) return true;
  if (name === ".gateway-token") return true;
  if (name.startsWith("id_rsa")) return true;
  if (name === "credentials" || name.endsWith(".p12")) return true;
  return false;
}

export function isProtectedProbePath(relPath: string): boolean {
  const normalized = normalizeRelPath(relPath);
  if (!normalized || normalized === ".") return true;
  const parts = normalized.split("/").filter(Boolean);
  if (parts.some((part) => part === ".." || part === ".")) return true;
  if (parts.some((part) => isSecretOrControlName(part))) return true;
  const lowered = parts.map((part) => part.toLowerCase());
  return PROTECTED_PATH_TOKENS.some((token) =>
    lowered.some((part) => part === token || part.startsWith(`${token}.`))
  );
}

export function validateCandidatePatches(
  patches: ProbeCandidatePatch[]
): ProbeCandidatePatch[] {
  const validated: ProbeCandidatePatch[] = [];
  for (const patch of patches) {
    if (!patch || typeof patch.path !== "string" || typeof patch.content !== "string") {
      throw new ProbeRunnerError("INVALID_PROBE_PATCH", "Each candidate patch needs path and content.");
    }
    const rel = normalizeRelPath(patch.path.trim());
    if (!rel) {
      throw new ProbeRunnerError("INVALID_PROBE_PATCH", "Candidate patch path is required.");
    }
    if (path.isAbsolute(patch.path) || rel.split("/").includes("..") || patch.path.includes("..")) {
      throw new ProbeRunnerError(
        PROBE_PATH_TRAVERSAL,
        `Candidate patch path traversal is blocked: ${patch.path}`
      );
    }
    if (isProtectedProbePath(rel)) {
      throw new ProbeRunnerError(
        PROTECTED_PROBE_PATH,
        `Candidate patch targets a protected security path: ${patch.path}`
      );
    }
    validated.push({ path: rel, content: patch.content });
  }
  return validated;
}

async function walkFiles(
  root: string,
  visit: (absPath: string, relPath: string) => Promise<void> | void
): Promise<void> {
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(abs, rel);
        continue;
      }
      if (entry.isFile()) await visit(abs, rel);
    }
  };
  await walk(root, "");
}

export async function digestLiveWorkspace(workspaceRoot: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  const files: string[] = [];
  await walkFiles(path.resolve(workspaceRoot), async (_abs, rel) => {
    if (rel === "improve/probes" || rel.startsWith("improve/probes/")) return;
    files.push(rel);
  });
  files.sort();
  for (const rel of files) {
    const abs = path.join(workspaceRoot, rel);
    const bytes = await fsp.readFile(abs);
    hash.update(rel);
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function copyWorkspaceTree(sourceRoot: string, destRoot: string): Promise<void> {
  await fsp.mkdir(destRoot, { recursive: true });
  const walk = async (srcDir: string, destDir: string): Promise<void> => {
    const entries = await fsp.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (isSecretOrControlName(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const src = path.join(srcDir, entry.name);
      const dest = path.join(destDir, entry.name);
      if (entry.isDirectory()) {
        await fsp.mkdir(dest, { recursive: true });
        await walk(src, dest);
        continue;
      }
      if (entry.isFile()) {
        await fsp.copyFile(src, dest);
      }
    }
  };
  await walk(sourceRoot, destRoot);
}

export async function createIsolatedWorkspaceCopy(
  liveWorkspaceRoot: string,
  stagingBaseDir: string
): Promise<IsolatedWorkspaceCopy> {
  const liveRoot = path.resolve(liveWorkspaceRoot);
  const stagingRoot = path.resolve(stagingBaseDir);
  await fsp.mkdir(stagingRoot, { recursive: true });
  const copyDir = await fsp.mkdtemp(path.join(stagingRoot, "vanta-probe-"));
  const liveReal = await fsp.realpath(liveRoot).catch(() => liveRoot);
  const copyReal = await fsp.realpath(copyDir);
  if (copyReal === liveReal || copyReal.startsWith(`${liveReal}${path.sep}`)) {
    await fsp.rm(copyDir, { recursive: true, force: true });
    throw new ProbeRunnerError(
      "PROBE_STAGING_INVALID",
      "Probe staging directory must stay outside the live workspace."
    );
  }
  await copyWorkspaceTree(liveRoot, copyDir);
  return {
    copyDir,
    cleanup: async () => {
      await fsp.rm(copyDir, { recursive: true, force: true });
    },
  };
}

function excerpt(text: string, scrub: (value: string) => string): string {
  return scrub(text).slice(0, OUTPUT_EXCERPT_MAX);
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === "AbortError") ||
    (typeof err === "object" &&
      err !== null &&
      "name" in err &&
      (err as { name?: string }).name === "AbortError")
  );
}

export class ProbeRunStore {
  private readonly rootDir: string;

  constructor(workspaceRoot: string) {
    this.rootDir = path.resolve(workspaceRoot, "improve", "probes");
  }

  private filePath(probeId: string): string {
    if (!PROBE_ID_PATTERN.test(probeId)) {
      throw new ProbeRunnerError("INVALID_PROBE_ID", `Invalid probe id '${probeId}'.`);
    }
    return path.join(this.rootDir, `${probeId}.json`);
  }

  save(run: ProbeRun): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
    const filePath = this.filePath(run.probeId);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(run, null, 2)}\n`, "utf8");
    fs.renameSync(tmpPath, filePath);
  }

  load(probeId: string): ProbeRun | null {
    const filePath = this.filePath(probeId);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8")) as ProbeRun;
    } catch {
      return null;
    }
  }

  listAll(): ProbeRun[] {
    if (!fs.existsSync(this.rootDir)) return [];
    const runs: ProbeRun[] = [];
    for (const name of fs.readdirSync(this.rootDir)) {
      if (!name.endsWith(".json")) continue;
      const probeId = name.slice(0, -".json".length);
      if (!PROBE_ID_PATTERN.test(probeId)) continue;
      const loaded = this.load(probeId);
      if (loaded) runs.push(loaded);
    }
    return runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  listActive(): ProbeRun[] {
    return this.listAll().filter(
      (run) => run.status === "queued" || run.status === "running"
    );
  }
}

export class ProbeRunner {
  private readonly store: ProbeRunStore;
  private readonly live = new Map<string, LiveProbe>();
  private readonly localQueue = new SlotQueue({ slots: 1 });
  private frontierQueue: SlotQueue;
  private readonly scrub: (text: string) => string;

  constructor(private readonly options: ProbeRunnerOptions) {
    this.store = new ProbeRunStore(options.workspaceRoot);
    this.frontierQueue = new SlotQueue({
      slots: resolveProbeBudget(options.defaultProfile ?? "frontier").concurrencySlots,
    });
    this.scrub = options.scrubFn ?? ((text) => scrubSecrets(text));
  }

  get maxConcurrentObserved(): number {
    return Math.max(this.localQueue.maxConcurrent, this.frontierQueue.maxConcurrent);
  }

  recoverOnBoot(): ProbeRun[] {
    const recovered: ProbeRun[] = [];
    for (const record of this.store.listActive()) {
      const killed: ProbeRun = {
        ...record,
        status: "killed",
        endedAt: nowIso(),
        error: "gateway_restarted",
      };
      this.store.save(killed);
      recovered.push(killed);
      this.options.onUpdated?.(killed);
    }
    return recovered;
  }

  list(): ProbeRun[] {
    const byId = new Map<string, ProbeRun>();
    for (const record of this.store.listAll()) byId.set(record.probeId, record);
    for (const live of this.live.values()) byId.set(live.record.probeId, live.record);
    return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  status(probeId: string): ProbeRun | null {
    return this.live.get(probeId)?.record ?? this.store.load(probeId);
  }

  async run(input: ProbeRunInput): Promise<ProbeRun> {
    if (this.options.isLockdownActive?.()) {
      throw new ProbeRunnerError(
        INTEGRITY_LOCKDOWN,
        "INTEGRITY_LOCKDOWN: probe start refused."
      );
    }
    const isolation = input.isolation ?? "sandbox-copy";
    switch (isolation) {
      case "docker":
      case "sandbox-copy":
        break;
      default: {
        const exhaustive: never = isolation;
        throw new ProbeRunnerError("INVALID_PROBE_ISOLATION", `Unknown isolation '${exhaustive}'.`);
      }
    }
    const fixtures = this.validateFixtures(input.fixtures);
    const patches = validateCandidatePatches(input.candidatePatches ?? []);
    const profile = input.budget?.profile ?? this.options.defaultProfile ?? "local";
    const budget = resolveProbeBudget(profile, input.budget);
    const createdAt = nowIso();
    const record: ProbeRun = {
      probeId: newProbeId(),
      status: "queued",
      isolation,
      profile: budget.profile,
      baselinePassCount: 0,
      candidatePassCount: 0,
      totalFixtures: fixtures.length,
      regressions: 0,
      fixtureResults: [],
      candidateDiffSha256: sha256Canonical(patches),
      evidenceRefs: [...(input.evidenceRefs ?? [])],
      usage: { rounds: 0, activeMs: 0, tokens: 0 },
      createdAt,
    };
    this.persist(record);

    const abort = new AbortController();
    const onOuterAbort = (): void => {
      if (!abort.signal.aborted) abort.abort();
    };
    input.signal?.addEventListener("abort", onOuterAbort, { once: true });
    if (input.signal?.aborted) abort.abort();

    const live: LiveProbe = {
      record,
      abort,
      completion: Promise.resolve(record),
    };
    this.live.set(record.probeId, live);

    const queue = budget.profile === "local" ? this.localQueue : this.frontierQueue;
    const completion = queue.run(
      () => this.execute(live, fixtures, patches, budget),
      abort.signal
    );
    live.completion = completion;
    try {
      return await completion;
    } catch (err: unknown) {
      const stored = this.store.load(record.probeId) ?? record;
      if (stored.status === "killed" || abort.signal.aborted) {
        return stored.status === "killed"
          ? stored
          : await this.finishKilled(live, stored.error ?? "aborted");
      }
      throw err;
    } finally {
      input.signal?.removeEventListener("abort", onOuterAbort);
    }
  }

  async kill(probeId: string, reason = "operator kill switch"): Promise<ProbeRun> {
    const live = this.live.get(probeId);
    const stored = live?.record ?? this.store.load(probeId);
    if (!stored) {
      throw new ProbeRunnerError(PROBE_NOT_FOUND, `Unknown probe '${probeId}'.`);
    }
    if (stored.status === "killed") return stored;
    if (live) {
      if (!live.abort.signal.aborted) live.abort.abort();
      if (live.backend) {
        await live.backend.teardown().catch(() => undefined);
      }
    }
    return this.finishKilled(live, reason, stored);
  }

  async killAll(reason = "operator kill switch"): Promise<{ killed: string[] }> {
    const ids = [
      ...new Set([
        ...this.live.keys(),
        ...this.store.listActive().map((record) => record.probeId),
      ]),
    ];
    const killed: string[] = [];
    for (const id of ids) {
      const result = await this.kill(id, reason);
      if (result.status === "killed") killed.push(id);
    }
    this.localQueue.abortQueued();
    this.frontierQueue.abortQueued();
    return { killed };
  }

  async close(): Promise<void> {
    await this.killAll("gateway_restarted");
  }

  private validateFixtures(fixtures: ProbeFixture[]): ProbeFixture[] {
    if (!Array.isArray(fixtures) || fixtures.length === 0) {
      throw new ProbeRunnerError("INVALID_PROBE_FIXTURE", "At least one probe fixture is required.");
    }
    return fixtures.map((fixture, index) => {
      const id = typeof fixture.id === "string" && fixture.id.trim() ? fixture.id.trim() : `fx_${index + 1}`;
      if (!fixture.command && !fixture.check) {
        throw new ProbeRunnerError(
          "INVALID_PROBE_FIXTURE",
          `Fixture '${id}' needs a command or check.`
        );
      }
      return {
        id,
        description: typeof fixture.description === "string" ? fixture.description : id,
        command: fixture.command,
        check: fixture.check,
      };
    });
  }

  private persist(record: ProbeRun): void {
    this.store.save(record);
    const live = this.live.get(record.probeId);
    if (live) live.record = record;
    this.options.onUpdated?.(record);
  }

  private async finishKilled(
    live: LiveProbe | undefined,
    reason: string,
    fallback?: ProbeRun
  ): Promise<ProbeRun> {
    const current = live?.record ?? fallback;
    if (!current) {
      throw new ProbeRunnerError(PROBE_NOT_FOUND, "Unknown probe.");
    }
    const killed: ProbeRun = {
      ...current,
      status: "killed",
      endedAt: current.endedAt ?? nowIso(),
      error: reason,
    };
    this.persist(killed);
    if (live?.copyDir) {
      await fsp.rm(live.copyDir, { recursive: true, force: true }).catch(() => undefined);
      live.copyDir = undefined;
    }
    this.live.delete(killed.probeId);
    return killed;
  }

  private budgetHit(budget: ProbeBudget, usage: ProbeRun["usage"], startedMs: number): string | null {
    if (usage.rounds >= budget.maxRounds) return "max_rounds";
    if (Date.now() - startedMs >= budget.maxWallClockMs) return "max_wall_clock";
    if (budget.maxTotalTokens !== null && usage.tokens >= budget.maxTotalTokens) {
      return "max_tokens";
    }
    return null;
  }

  private async execute(
    live: LiveProbe,
    fixtures: ProbeFixture[],
    patches: ProbeCandidatePatch[],
    budget: ProbeBudget
  ): Promise<ProbeRun> {
    let record = live.record;
    if (live.abort.signal.aborted || record.status === "killed") {
      return this.store.load(record.probeId) ?? record;
    }
    if (this.options.isLockdownActive?.()) {
      return this.finishKilled(live, "integrity_lockdown");
    }

    record = { ...record, status: "running", startedAt: nowIso() };
    this.persist(record);

    const stagingBase = this.options.stagingBaseDir ?? os.tmpdir();
    let copy: IsolatedWorkspaceCopy | undefined;
    const startedMs = Date.now();
    const timeout = setTimeout(() => {
      if (!live.abort.signal.aborted) live.abort.abort();
    }, budget.maxWallClockMs);
    timeout.unref?.();

    try {
      copy = await createIsolatedWorkspaceCopy(this.options.workspaceRoot, stagingBase);
      live.copyDir = copy.copyDir;
      const backend = await this.openBackend(record.isolation, copy.copyDir);
      live.backend = backend;
      if (backend.kind === "docker") {
        const docker = backend as DockerBackend;
        record = { ...record, containerId: docker.id };
        this.persist(record);
      }

      const baseline = await this.runFixtures(
        live,
        fixtures,
        copy.copyDir,
        backend,
        record.isolation,
        budget,
        startedMs
      );
      if (baseline.terminal) return baseline.terminal;
      if (live.abort.signal.aborted) {
        const latest = this.store.load(record.probeId) ?? record;
        return latest.status === "killed"
          ? latest
          : this.finishKilled(live, latest.error ?? "aborted");
      }

      await this.applyPatches(copy.copyDir, patches);

      const candidate = await this.runFixtures(
        live,
        fixtures,
        copy.copyDir,
        backend,
        record.isolation,
        budget,
        startedMs
      );
      if (candidate.terminal) return candidate.terminal;

      const fixtureResults: ProbeFixtureResult[] = fixtures.map((fixture, index) => {
        const base = baseline.results[index]!;
        const next = candidate.results[index]!;
        return {
          fixtureId: fixture.id,
          baselinePassed: base.passed,
          candidatePassed: next.passed,
          outputExcerpt: excerpt(
            `baseline: ${base.output}\ncandidate: ${next.output}`,
            this.scrub
          ),
        };
      });
      const baselinePassCount = fixtureResults.filter((row) => row.baselinePassed).length;
      const candidatePassCount = fixtureResults.filter((row) => row.candidatePassed).length;
      const regressions = fixtureResults.filter(
        (row) => row.baselinePassed && !row.candidatePassed
      ).length;
      const latest = this.store.load(record.probeId) ?? record;
      if (latest.status === "killed" || live.abort.signal.aborted) {
        return latest.status === "killed"
          ? latest
          : this.finishKilled(live, latest.error ?? "aborted");
      }
      const usage = {
        rounds: baseline.rounds + candidate.rounds,
        activeMs: Math.max(0, Date.now() - startedMs),
        tokens: baseline.tokens + candidate.tokens,
      };
      const finished: ProbeRun = {
        ...latest,
        status: regressions > 0 ? "failed" : "passed",
        baselinePassCount,
        candidatePassCount,
        totalFixtures: fixtures.length,
        regressions,
        fixtureResults,
        usage,
        endedAt: nowIso(),
        error: regressions > 0 ? "candidate_regression" : undefined,
      };
      this.persist(finished);
      this.live.delete(finished.probeId);
      return finished;
    } catch (err: unknown) {
      const latest = this.store.load(record.probeId) ?? record;
      if (latest.status === "killed") return latest;
      if (live.abort.signal.aborted || isAbortError(err)) {
        const budgetReason = this.budgetHit(budget, latest.usage, startedMs);
        if (budgetReason && !latest.error) {
          const exceeded: ProbeRun = {
            ...latest,
            status: "budget_exceeded",
            endedAt: nowIso(),
            error: budgetReason,
            usage: {
              ...latest.usage,
              activeMs: Math.max(0, Date.now() - startedMs),
            },
          };
          this.persist(exceeded);
          this.live.delete(exceeded.probeId);
          return exceeded;
        }
        return this.finishKilled(live, latest.error ?? "aborted");
      }
      if (err instanceof ProbeRunnerError && err.code === DOCKER_UNAVAILABLE) {
        const failed: ProbeRun = {
          ...latest,
          status: "failed",
          endedAt: nowIso(),
          error: err.message,
        };
        this.persist(failed);
        this.live.delete(failed.probeId);
        throw err;
      }
      const failed: ProbeRun = {
        ...latest,
        status: "failed",
        endedAt: nowIso(),
        error: err instanceof Error ? err.message : "Probe failed.",
      };
      this.persist(failed);
      this.live.delete(failed.probeId);
      throw err;
    } finally {
      clearTimeout(timeout);
      if (live.backend) {
        await live.backend.teardown().catch(() => undefined);
        live.backend = undefined;
      }
      if (copy) await copy.cleanup().catch(() => undefined);
      live.copyDir = undefined;
    }
  }

  private async openBackend(
    isolation: ProbeIsolationMode,
    copyDir: string
  ): Promise<ExecutionBackend> {
    switch (isolation) {
      case "sandbox-copy": {
        const local = new LocalBackend();
        await local.init(copyDir);
        return local;
      }
      case "docker": {
        const docker = new DockerBackend({
          workspaceMode: "rw",
          ...(this.options.docker ?? {}),
        });
        try {
          await docker.init(copyDir);
        } catch (err: unknown) {
          const code =
            err instanceof DockerBackendError ? err.code : DOCKER_UNAVAILABLE;
          const detail = err instanceof Error ? err.message : "Docker isolation failed";
          throw new ProbeRunnerError(
            code === "DOCKER_UNAVAILABLE" ? DOCKER_UNAVAILABLE : code,
            detail.includes(code) ? detail : `${code}: ${detail}`
          );
        }
        return docker;
      }
      default: {
        const exhaustive: never = isolation;
        throw new ProbeRunnerError(
          "INVALID_PROBE_ISOLATION",
          `Unknown isolation '${exhaustive}'.`
        );
      }
    }
  }

  private async applyPatches(
    copyDir: string,
    patches: ProbeCandidatePatch[]
  ): Promise<void> {
    for (const patch of patches) {
      const target = resolveWithin(copyDir, patch.path);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.writeFile(target, patch.content, "utf8");
    }
  }

  private async runFixtures(
    live: LiveProbe,
    fixtures: ProbeFixture[],
    copyDir: string,
    backend: ExecutionBackend,
    isolation: ProbeIsolationMode,
    budget: ProbeBudget,
    startedMs: number
  ): Promise<{
    results: Array<{ passed: boolean; output: string }>;
    rounds: number;
    tokens: number;
    terminal?: ProbeRun;
  }> {
    const results: Array<{ passed: boolean; output: string }> = [];
    let rounds = 0;
    let tokens = 0;
    for (const fixture of fixtures) {
      const latest = this.store.load(live.record.probeId) ?? live.record;
      if (latest.status === "killed" || live.abort.signal.aborted) {
        return {
          results,
          rounds,
          tokens,
          terminal:
            latest.status === "killed"
              ? latest
              : await this.finishKilled(live, latest.error ?? "aborted"),
        };
      }
      const hit = this.budgetHit(
        budget,
        { rounds: latest.usage.rounds, activeMs: Date.now() - startedMs, tokens: latest.usage.tokens },
        startedMs
      );
      if (hit) {
        const exceeded: ProbeRun = {
          ...latest,
          status: "budget_exceeded",
          endedAt: nowIso(),
          error: hit,
          usage: {
            ...latest.usage,
            activeMs: Math.max(0, Date.now() - startedMs),
          },
        };
        this.persist(exceeded);
        this.live.delete(exceeded.probeId);
        return { results, rounds, tokens, terminal: exceeded };
      }

      const outcome = await this.runOneFixture(
        fixture,
        copyDir,
        backend,
        isolation,
        live.abort.signal
      );
      if (live.abort.signal.aborted) {
        const aborted = this.store.load(live.record.probeId) ?? live.record;
        return {
          results,
          rounds,
          tokens,
          terminal:
            aborted.status === "killed"
              ? aborted
              : await this.finishKilled(live, aborted.error ?? "aborted"),
        };
      }
      rounds += 1;
      tokens += outcome.tokens;
      results.push({ passed: outcome.passed, output: outcome.output });
      const updated: ProbeRun = {
        ...(this.store.load(live.record.probeId) ?? live.record),
        usage: {
          rounds: (this.store.load(live.record.probeId) ?? live.record).usage.rounds + 1,
          activeMs: Math.max(0, Date.now() - startedMs),
          tokens: (this.store.load(live.record.probeId) ?? live.record).usage.tokens + outcome.tokens,
        },
      };
      if (updated.status !== "killed") this.persist(updated);
    }
    return { results, rounds, tokens };
  }

  private async runOneFixture(
    fixture: ProbeFixture,
    copyDir: string,
    backend: ExecutionBackend,
    isolation: ProbeIsolationMode,
    signal: AbortSignal
  ): Promise<{ passed: boolean; output: string; tokens: number }> {
    if (this.options.runner) {
      const result = await this.options.runner({
        workspaceCopyDir: copyDir,
        fixture,
        isolation,
        backend,
        signal,
      });
      return {
        passed: result.passed,
        output: this.scrub(result.output),
        tokens: result.tokens ?? 0,
      };
    }
    if (fixture.check) {
      const result = await fixture.check(copyDir, signal);
      return { passed: result.passed, output: this.scrub(result.output), tokens: 0 };
    }
    const command = fixture.command ?? "";
    const exec = await backend.exec(command, {
      timeoutMs: 30_000,
      signal,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    const output = `${exec.stdout}${exec.stderr}`;
    return {
      passed: exec.exitCode === 0,
      output: this.scrub(output),
      tokens: 0,
    };
  }
}