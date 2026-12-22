# Vanta Prime 1.0 API stability

This document freezes the 1.0 contracts for the gateway JSON-RPC surface, the plugin SDK, and skill extension manifests. It is the compatibility baseline for 1.x evolution.

PR #61's merge commit establishes the official 1.0 baseline. Before the first tagged 1.0 release, that change set tightens `agents.send`, `agents.messages.ack`, `index.verify`, and `skills.import`: send and ack bind an authenticated `agentId`, and unsigned index verification or import fails closed unless an operator explicitly opts out.

The product package version may still read `0.1.0` during the pre-release window. The frozen contracts below are independent of that package version and are advertised at runtime by `system.version` and `gateway.apiVersion`.

## Advertised versions

| Surface | Constant | Frozen value |
| --- | --- | --- |
| Gateway RPC | `RPC_API_VERSION` | `"1.0"` |
| Plugin SDK | `VANTA_API_VERSION` / `VANTA_PLUGIN_API_VERSION` | `"1.0.0"` |
| Skill schema | `SKILL_SCHEMA_VERSION` | `"1.0"` |

`system.version` and `gateway.apiVersion` return:

```json
{
  "rpcVersion": "1.0",
  "pluginSdkVersion": "1.0.0",
  "skillSchemaVersion": "1.0",
  "methods": ["ping", "health", "..."]
}
```

The `methods` array is `FROZEN_RPC_METHODS_V1`. Every listed method is registered on the live gateway.

## Semantic versioning guarantees

Vanta Prime follows Semantic Versioning for these three contracts:

- **MAJOR** (`2.0`, `2.0.0`) may remove methods, rename fields, tighten previously accepted inputs, or change fail-closed error codes.
- **MINOR** (`1.1`, `1.1.0`) may add methods, optional request fields, optional response fields, and new additive skill metadata. Existing 1.0 clients and plugins continue to work.
- **PATCH** (`1.0.1`) may fix defects without changing the documented contract.

A 1.x gateway accepts:

- RPC clients that speak the frozen v1 method catalog.
- Plugins whose `vantaApi` range includes `1.0.0`, including `^1.0.0` and `>=1.0.0 <2.0.0`.
- Plugins written against the previous `0.2.x` host API, as a 1.0 compatibility window.
- `SKILL.md` files that satisfy the 1.0 schema, including additive unknown frontmatter fields.

A 1.x gateway rejects:

- Plugins whose `vantaApi` range requires major `2` (`PLUGIN_API_INCOMPATIBLE`).
- Skill manifests that fail required 1.0 fields or contain prototype keys (`__proto__`, `constructor`, `prototype`).

## Additive evolution rules

The following changes are allowed in 1.x without a major bump:

1. New RPC methods appended to the catalog.
2. New optional RPC parameters. Unknown parameters are ignored unless a method documents otherwise.
3. New optional response fields.
4. New optional `SKILL.md` frontmatter keys and `.vanta-provenance.json` keys.
5. New plugin contribution types that older hosts can ignore.

The following changes require a major bump:

1. Removing or renaming a frozen RPC method.
2. Changing a method from fail-closed to fail-open, or changing a documented denial code.
3. Making a previously optional field required.
4. Rejecting a previously valid 1.0 `SKILL.md` or provenance sidecar that only used frozen fields.
5. Requiring plugins to declare `vantaApi` `2.x`.

### Additions since the 1.0 baseline

**`audit.query` filters and paging.** A call without filters returns the same `events` as before, newest first, with `limit` defaulting to 50 and clamped to 1–500. These optional parameters run on the server, and all that are set must match:

| Parameter | Meaning |
| --- | --- |
| `outcome` | `allow`, `block`, `require_approval` or `modify`, or an array of them |
| `toolName` | Case-insensitive substring of the tool name |
| `sessionId`, `agentId` | Exact match |
| `search` | Case-insensitive substring of the tool name, reason, code, session id, agent id or hook id. `%` and `_` are literal |
| `since`, `until` | Inclusive timestamp bounds |
| `cursor` | Returns only events whose `id` is lower. Pass the previous `nextCursor` |

Missing, `null` and empty values mean no filter. A filter that cannot be applied fails with `-32602` instead of being ignored. The response adds `total` (every event matching the filters, whatever the page), `nextCursor` (`null` on the last page) and `hasMore`. Paging is keyed on the event `id`, so events appended between pages cause neither gaps nor duplicates. `audit.tail` is unchanged.

**`audit.appended` event.** Sent to operator connections after each audit event is committed. Agent-bound and ACP connections do not receive it. The row is in `params.entry`, because `params.event` holds the event name:

```json
{
  "jsonrpc": "2.0",
  "method": "event",
  "params": {
    "event": "audit.appended",
    "entry": { "id": 42, "toolName": "fs_read", "outcome": "allow", "...": "..." }
  }
}
```

Secret-shaped text in the row is redacted. Clients must ignore events they do not know.

## Deprecation policy

A frozen 1.x method or field may be marked deprecated in documentation and runtime warnings. It remains callable through the rest of the 1.x line. Removal happens only in the next major version, and the deprecation notice must land at least one minor release before that major release.

Deprecated methods keep their original authorization, audit, and fail-closed behavior until removal.

## Compatibility tests

The 1.0 compatibility suite proves:

- Every `FROZEN_RPC_METHODS_V1` method is registered and callable on a live gateway.
- `system.version` returns `rpcVersion: "1.0"`, `pluginSdkVersion: "1.0.0"`, and `skillSchemaVersion: "1.0"`.
- Plugin SDK negotiation accepts `1.0.0` and `1.2.0` minor bumps and rejects major `2.0.0` with `PLUGIN_API_INCOMPATIBLE`.
- Skill schema `1.0` accepts canonical manifests plus additive unknown fields, and rejects malformed manifests.

See `packages/gateway/src/__tests__/api-compat-1.0.test.ts`, `packages/plugin-sdk/src/__tests__/compat-1.0.test.ts`, and `packages/skills/src/__tests__/schema-1.0.test.ts`.
