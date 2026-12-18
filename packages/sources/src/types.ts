import crypto from "node:crypto";

export interface SourceRecord {
  id: string;
  title: string;
  uri: string;
  version: string;
  effectiveDate?: string;
  sha256: string;
  approvedBy: string;
  approvedAt: string;
  kind: "local_corpus" | "knowledge_base" | "authoritative_domain";
}

export interface SourceChunk {
  chunkId: number;
  sourceId: string;
  chunkIndex: number;
  location: string;
  text: string;
  sha256: string;
}

export interface RetrievedChunk extends SourceChunk {
  title: string;
  version: string;
  uri: string;
  sourceSha256: string;
  score: number;
}

export const SOURCE_ID_REGEX = /^SRC-\d{3,}$/;

export function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}
