import type { CapabilityKey } from "@vanta-prime/policy";
export interface WorkflowScope {
  botId: string;
  workflowId: string;
  bindingRevision: number;
  root: string;
  checkPath: (path: string) => void;
  authorize: (key: CapabilityKey) => void;
  checkActive: () => void;
}
