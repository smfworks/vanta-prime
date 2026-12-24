# Multi-bot workspaces

Open **Switch bot → Fleet** to search by name, ID, role or tag. Choose **Create bot**, select a starting point, review the identity, behavior and capabilities, then open chat. Use **Open Studio** to edit the selected bot. If another operator saved first, review the current revision before applying changes.

A bot combines an agent profile with presentation metadata and scoped resources. The gateway binds conversations, runs, skill settings, workflows and jobs to the bot ID. Switching bots changes the workspace while ongoing runs continue. Check the bot name and thread before sending. Installation policy and approvals still apply.

The console discovers the independent `vanta.bots/v1` extension before requesting Fleet. Older gateways can continue serving the [frozen console API](api-stability-1.0.md). Fleet reads summaries in pages of 32, with a maximum of 64 per request. Each bot retains up to 128 recent activity records. A summary is a projection of current storage and live runs.

Replay keeps the latest contiguous events per run, up to 256 events and 1 MiB of serialized data. An expired cursor requires resynchronization. The partial response contains at most 65,536 UTF-16 code units. Reopen the conversation for saved history.

Pause a bot to prevent new runs. Before retirement, archive it, remove routes, wait for runs to finish and review the impact report. Confirm the current ID and revision. Retirement removes bindings and jobs while retaining workspace files and isolated memory.

See [migration](bot-migration.md), [bundles](bot-bundles.md) and [keyboard navigation](ui-accessibility.md).
