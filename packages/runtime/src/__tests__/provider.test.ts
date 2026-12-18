import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAiCompatibleProvider } from "../providers/openai-compatible.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("OpenAiCompatibleProvider", () => {
  it("sends an OpenAI-compatible request with tools and maps tool_calls back", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "call_1",
                  function: { name: "fs_read", arguments: '{"path":"a.txt"}' },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAiCompatibleProvider({
      baseUrl: "http://127.0.0.1:11434/v1/",
      apiKey: "test-key",
    });
    const res = await provider.complete({
      model: "m",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ],
      tools: [
        {
          name: "fs_read",
          description: "read",
          parameters: { type: "object" },
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-key"
    );
    const body = JSON.parse(init.body as string);
    expect(body.tools[0].function.name).toBe("fs_read");
    expect(res.toolCalls).toEqual([
      { id: "call_1", name: "fs_read", arguments: { path: "a.txt" } },
    ]);
    expect(res.usage).toEqual({ promptTokens: 10, completionTokens: 5 });
  });

  it("tolerates malformed tool argument JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: "",
                tool_calls: [
                  { id: "c1", function: { name: "shell_exec", arguments: "{oops" } },
                ],
              },
            },
          ],
        }),
      }))
    );
    const provider = new OpenAiCompatibleProvider({ baseUrl: "http://local/v1" });
    const res = await provider.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
    });
    expect(res.toolCalls[0].arguments).toEqual({ _raw: "{oops" });
  });

  it("throws with status and body on HTTP errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 500,
        text: async () => "model crashed",
      }))
    );
    const provider = new OpenAiCompatibleProvider({ baseUrl: "http://local/v1" });
    await expect(
      provider.complete({ model: "m", messages: [{ role: "user", content: "x" }] })
    ).rejects.toThrow(/HTTP 500.*model crashed/);
  });

  it("omits tools field when no tools are supplied", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "hi" } }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = new OpenAiCompatibleProvider({ baseUrl: "http://local/v1" });
    await provider.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
    });
    const body = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string
    );
    expect(body.tools).toBeUndefined();
  });
});
