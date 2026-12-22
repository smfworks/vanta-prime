import fs from "node:fs";
import path from "node:path";
import { resolveRealPath } from "@vanta-prime/policy";
import {
  AGENT_WORKSPACE_OVERLAP,
  AGENT_WORKSPACE_VIOLATION,
  AgentError,
} from "./errors.js";

export function isWithinRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function canonicalizeExisting(target: string): string {
  const resolved = path.resolve(target);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolveRealPath(resolved);
  }
}

export function agentsRootFor(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), "agents");
}

export function defaultAgentWorkspace(workspaceRoot: string, agentId: string): string {
  return path.join(agentsRootFor(workspaceRoot), agentId);
}

export function prepareAgentWorkspace(options: {
  gatewayWorkspace: string;
  agentId: string;
  requestedRoot?: string;
  peerRoots: readonly string[];
}): string {
  const gatewayRoot = canonicalizeExisting(options.gatewayWorkspace);
  const requested = options.requestedRoot
    ? path.isAbsolute(options.requestedRoot)
      ? options.requestedRoot
      : path.join(gatewayRoot, options.requestedRoot)
    : defaultAgentWorkspace(gatewayRoot, options.agentId);

  fs.mkdirSync(requested, { recursive: true, mode: 0o700 });
  const canonical = canonicalizeExisting(requested);

  if (canonical === gatewayRoot || !isWithinRoot(gatewayRoot, canonical)) {
    throw new AgentError(
      AGENT_WORKSPACE_VIOLATION,
      `Agent workspace '${options.requestedRoot ?? canonical}' must stay inside the gateway workspace.`
    );
  }

  for (const peer of options.peerRoots) {
    const peerRoot = canonicalizeExisting(peer);
    if (
      canonical === peerRoot ||
      isWithinRoot(canonical, peerRoot) ||
      isWithinRoot(peerRoot, canonical)
    ) {
      throw new AgentError(
        AGENT_WORKSPACE_OVERLAP,
        `Agent workspace '${canonical}' overlaps another agent workspace.`
      );
    }
  }

  return canonical;
}
