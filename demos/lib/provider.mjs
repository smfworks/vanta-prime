import { distUrl } from "./paths.mjs";

export function demoLlmConfig() {
  const url = process.env.VANTA_DEMO_LLM_URL?.trim();
  const model = process.env.VANTA_DEMO_LLM_MODEL?.trim() || "demo-model";
  return url ? { url, model } : null;
}

export async function createDemoProvider(mockFactory) {
  const live = demoLlmConfig();
  if (!live) return mockFactory();
  const { OpenAiCompatibleProvider } = await import(
    distUrl("packages/runtime/dist/index.js")
  );
  return new OpenAiCompatibleProvider({
    baseUrl: live.url,
    apiKey: process.env.VANTA_DEMO_LLM_API_KEY,
  });
}

export function scriptedProvider(script) {
  let index = 0;
  return {
    id: "demo-mock",
    async complete(req) {
      const step = script[Math.min(index, script.length - 1)];
      index += 1;
      if (typeof step === "function") return step(req, index);
      return step;
    },
  };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
