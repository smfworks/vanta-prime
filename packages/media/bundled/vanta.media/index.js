const MEDIA_GENERATE_HOST = Symbol.for("vanta.media.generate");

function hostGenerate() {
  return globalThis[MEDIA_GENERATE_HOST];
}

export async function activate() {
  return { ok: true };
}

export async function deactivate() {
  return { ok: true };
}

export async function health() {
  return { ok: true, details: { role: "media" } };
}

export async function call(method, params) {
  const input = params && typeof params === "object" ? params : {};
  if (method === "tools.list") {
    return [
      {
        name: "media_generate",
        description:
          "Generate an image, audio, or video artifact through the media provider role.",
        inputSchema: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            kind: { type: "string", enum: ["image", "audio", "video"] },
            mimeType: { type: "string" },
            model: { type: "string" },
          },
          required: ["prompt"],
        },
        requiredCapabilities: ["media.generate"],
        verify: [
          { name: "prompt-required", field: "prompt", assert: "required" },
          { name: "prompt-string", field: "prompt", assert: "string" },
          { name: "prompt-max", field: "prompt", assert: "maxLength", value: 4000 },
        ],
        risk: "medium",
        mutating: true,
      },
    ];
  }
  if (method === "tools.execute") {
    const name = typeof input.name === "string" ? input.name : "";
    if (name !== "media_generate") {
      throw new Error(`Unknown tool '${name}'.`);
    }
    const generate = hostGenerate();
    if (typeof generate !== "function") {
      throw new Error("media.generate host is not bound.");
    }
    const args = input.args && typeof input.args === "object" ? input.args : {};
    const result = await generate({
      prompt: typeof args.prompt === "string" ? args.prompt : "",
      kind: args.kind === "audio" || args.kind === "video" ? args.kind : "image",
      mimeType: typeof args.mimeType === "string" ? args.mimeType : undefined,
      model: typeof args.model === "string" ? args.model : undefined,
    });
    return {
      output: JSON.stringify({
        artifactId: result.artifact.artifactId,
        artifactSha256: result.artifact.artifactSha256,
        sidecarSha256: result.artifact.sidecarSha256,
        mimeType: result.artifact.mimeType,
        kind: result.artifact.kind,
        providerId: result.providerId,
      }),
    };
  }
  if (method === "providers.list") {
    return [
      {
        id: "vanta-media",
        kind: "media",
        models: ["media-default"],
        outboundHosts: [],
        secretRefs: [],
      },
    ];
  }
  if (method === "policyHooks.list") return [];
  if (method === "channels.list") return [];
  if (method === "triggers.list") return [];
  if (method === "ui.list") return [];
  throw new Error(`Unsupported plugin method '${method}'.`);
}

export default {
  activate,
  deactivate,
  health,
  call,
};
