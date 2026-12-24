# Moving bot configurations

A `BotBundle` uses `apiVersion` **vanta.bots/v1** and can be serialized as JSON or YAML. It carries identity, persona, model preferences, requested capabilities, skill and workflow references, and automation definitions. It can include avatar pixels. Keep a separate backup of the workspace and conversation history.

1. Export the configuration. Review prompts, avatar, skill configuration and default inputs for private material before sharing. Only distribute content you have permission to share.
2. Preview the import on the destination. Check model availability, skill and workflow references, and effective permissions. Resolve missing catalog entries before applying.
3. Import into a fresh bot identity. The new bot starts paused and imported jobs start disabled.
4. Review settings in Studio, resume the bot and try a low-risk prompt. Enable each schedule separately after checking its inputs and timing.

If preview fails, correct the source and preview again. For an interrupted import, check Fleet for an existing result before repeating the operation.
