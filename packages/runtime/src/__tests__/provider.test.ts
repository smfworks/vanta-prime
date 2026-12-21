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
    expect(res.usage).toEqual({
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
    });
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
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

  it("aborts the in-flight fetch when the caller signal fires", async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        const abort = (): void => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        };
        if (signal?.aborted) {
          abort();
          return;
        }
        signal?.addEventListener("abort", abort, { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new OpenAiCompatibleProvider({
      baseUrl: "http://local/v1",
      timeoutMs: 30_000,
    });
    const controller = new AbortController();
    const pending = provider.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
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
    expect(body.max_tokens).toBeUndefined();
  });

  it("forwards per-request and per-provider maxTokens", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: "ok" } }] }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const provider = new OpenAiCompatibleProvider({
      baseUrl: "http://local/v1",
      maxTokens: 512,
    });
    await provider.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
    });
    let body = JSON.parse(
      (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string
    );
    expect(body.max_tokens).toBe(512);

    await provider.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      maxTokens: 128,
    });
    body = JSON.parse(
      (fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body as string
    );
    expect(body.max_tokens).toBe(128);
  });

  it("reassembles SSE text deltas, multi-chunk tool calls, and final usage", async () => {
    const deltas: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse([
          sseEvent({ choices: [{ delta: { content: "Hel" } }] }),
          sseEvent({ choices: [{ delta: { content: "lo" } }] }),
          sseEvent({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_1",
                      function: { name: "fs_read", arguments: "" },
                    },
                  ],
                },
              },
            ],
          }),
          sseEvent({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { arguments: '{"path":' } }],
                },
              },
            ],
          }),
          sseEvent({
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { arguments: '"a.txt"}' } }],
                },
              },
            ],
          }),
          sseEvent({
            choices: [],
            usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
          }),
          "data: [DONE]\n\n",
        ])
      )
    );

    const provider = new OpenAiCompatibleProvider({ baseUrl: "http://local/v1" });
    const res = await provider.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      onTextDelta: (delta) => deltas.push(delta),
    });

    expect(deltas).toEqual(["Hel", "lo"]);
    expect(res.content).toBe("Hello");
    expect(res.toolCalls).toEqual([
      { id: "call_1", name: "fs_read", arguments: { path: "a.txt" } },
    ]);
    expect(res.usage).toEqual({
      promptTokens: 11,
      completionTokens: 7,
      totalTokens: 18,
    });
  });

  it("falls back to JSON when the server replies with application/json", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: "plain json" } }],
              usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
      )
    );
    const provider = new OpenAiCompatibleProvider({ baseUrl: "http://local/v1" });
    const res = await provider.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
    });
    expect(res.content).toBe("plain json");
    expect(res.usage).toEqual({
      promptTokens: 3,
      completionTokens: 2,
      totalTokens: 5,
    });
  });

  it("resets the idle timeout on each SSE chunk and allows slow streams", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse(
          [
            sseEvent({ choices: [{ delta: { content: "A" } }] }),
            sseEvent({ choices: [{ delta: { content: "B" } }] }),
            sseEvent({ choices: [{ delta: { content: "C" } }] }),
            sseEvent({ choices: [{ delta: { content: "D" } }] }),
            "data: [DONE]\n\n",
          ],
          { delayMs: 40 }
        )
      )
    );
    const provider = new OpenAiCompatibleProvider({
      baseUrl: "http://local/v1",
      idleTimeoutMs: 100,
    });
    const started = Date.now();
    const res = await provider.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
    });
    expect(Date.now() - started).toBeGreaterThan(150);
    expect(res.content).toBe("ABCD");
  });

  it("aborts cleanly when an SSE stream stalls past the idle timeout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse([sseEvent({ choices: [{ delta: { content: "Hi" } }] })], {
          hangAfter: true,
        })
      )
    );
    const provider = new OpenAiCompatibleProvider({
      baseUrl: "http://local/v1",
      idleTimeoutMs: 80,
    });
    await expect(
      provider.complete({
        model: "m",
        messages: [{ role: "user", content: "x" }],
      })
    ).rejects.toThrow(/idle timeout after 80ms/);
  });

  it("honors the caller AbortSignal while reading an SSE stream", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse([sseEvent({ choices: [{ delta: { content: "Hi" } }] })], {
          hangAfter: true,
        })
      )
    );
    const provider = new OpenAiCompatibleProvider({
      baseUrl: "http://local/v1",
      idleTimeoutMs: 5_000,
    });
    const controller = new AbortController();
    const pending = provider.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

function sseEvent(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function sseResponse(
  events: string[],
  options: { delayMs?: number; hangAfter?: boolean } = {}
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const event of events) {
        if (options.delayMs) {
          await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        }
        controller.enqueue(encoder.encode(event));
      }
      if (!options.hangAfter) controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}
