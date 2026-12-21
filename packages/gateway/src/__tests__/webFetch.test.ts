import { describe, expect, it } from "vitest";
import { executeWebFetch } from "../webFetch.js";

function jsonResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

function redirectResponse(location: string, status = 302): Response {
  return new Response("redirect", {
    status,
    headers: { location },
  });
}

const publicLookup = async (hostname: string) => {
  if (hostname === "allowed.example" || hostname === "example.com") {
    return [{ address: "8.8.8.8", family: 4 }];
  }
  if (hostname === "other.example") {
    return [{ address: "1.1.1.1", family: 4 }];
  }
  throw new Error(`unexpected lookup ${hostname}`);
};

describe("web_fetch SSRF protection", () => {
  it.each([
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://[fd00::1]/",
    "http://[fe80::1]/",
  ])("blocks literal private URL %s by default", async (url) => {
    await expect(
      executeWebFetch(url, {
        fetch: async () => {
          throw new Error("fetch should not run for blocked literals");
        },
      })
    ).rejects.toThrow(/blocked private or special-use address/);
  });

  it.each(["file:///etc/passwd", "ftp://example.com/file"])(
    "blocks non-http(s) scheme %s",
    async (url) => {
      await expect(executeWebFetch(url)).rejects.toThrow(
        /Only http and https URLs are supported/
      );
    }
  );

  it("blocks DNS results that include a private address", async () => {
    await expect(
      executeWebFetch("https://mixed.example/", {
        lookup: async () => [
          { address: "8.8.8.8", family: 4 },
          { address: "192.168.0.10", family: 4 },
        ],
        fetch: async () => {
          throw new Error("fetch should not run after a blocked DNS result");
        },
      })
    ).rejects.toThrow(/blocked private or special-use address/);
  });

  it("re-validates redirects against the allowlist", async () => {
    const fetched: string[] = [];
    await expect(
      executeWebFetch("https://allowed.example/start", {
        getAllowlist: () => ["allowed.example"],
        lookup: publicLookup,
        fetch: async (input) => {
          const url = String(input);
          fetched.push(url);
          if (url.startsWith("https://allowed.example/")) {
            return redirectResponse("https://other.example/secret");
          }
          throw new Error(`unexpected fetch ${url}`);
        },
      })
    ).rejects.toThrow(/not in the outbound domain allowlist/);
    expect(fetched).toEqual(["https://allowed.example/start"]);
  });

  it("blocks redirects from an allowlisted host to a private IP", async () => {
    await expect(
      executeWebFetch("https://allowed.example/start", {
        getAllowlist: () => ["allowed.example", "127.0.0.1"],
        lookup: publicLookup,
        fetch: async (input) => {
          const url = String(input);
          if (url.startsWith("https://allowed.example/")) {
            return redirectResponse("http://127.0.0.1/admin");
          }
          throw new Error(`unexpected fetch ${url}`);
        },
      })
    ).rejects.toThrow(/blocked private or special-use address/);
  });

  it("enforces the redirect hop limit", async () => {
    let hops = 0;
    await expect(
      executeWebFetch("https://allowed.example/loop", {
        getAllowlist: () => ["allowed.example"],
        lookup: publicLookup,
        maxRedirects: 5,
        fetch: async () => {
          hops += 1;
          return redirectResponse(`https://allowed.example/loop?n=${hops}`);
        },
      })
    ).rejects.toThrow(/Redirect limit exceeded/);
    expect(hops).toBe(6);
  });

  it("fails closed on a redirect with a missing Location header", async () => {
    await expect(
      executeWebFetch("https://allowed.example/start", {
        lookup: publicLookup,
        fetch: async () => new Response("nope", { status: 302 }),
      })
    ).rejects.toThrow(/missing a Location header/);
  });

  it("follows an allowlisted public redirect and returns the final body", async () => {
    const result = JSON.parse(
      await executeWebFetch("https://allowed.example/start", {
        getAllowlist: () => ["allowed.example", "other.example"],
        lookup: publicLookup,
        fetch: async (input) => {
          const url = String(input);
          if (url.startsWith("https://allowed.example/")) {
            return redirectResponse("https://other.example/final");
          }
          return jsonResponse("final body");
        },
      })
    ) as { status: number; body: string; truncated: boolean };
    expect(result.status).toBe(200);
    expect(result.body).toBe("final body");
    expect(result.truncated).toBe(false);
  });

  it("stops pulling stream chunks once the byte cap is reached", async () => {
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new TextEncoder().encode("abcdefghijklmnop"));
        if (pulls >= 12) controller.close();
      },
    });

    const result = JSON.parse(
      await executeWebFetch("https://example.com/large", {
        lookup: publicLookup,
        maxBytes: 32,
        fetch: async () =>
          new Response(stream, {
            status: 200,
            headers: { "content-type": "text/plain" },
          }),
      })
    ) as { body: string; truncated: boolean };

    expect(result.truncated).toBe(true);
    expect(result.body.length).toBe(32);
    expect(pulls).toBeLessThan(12);
    expect(pulls).toBeGreaterThan(0);
  });

  it("aborts an in-flight fetch when the caller signal fires", async () => {
    const controller = new AbortController();
    const pending = executeWebFetch("https://example.com/slow", {
      lookup: publicLookup,
      timeoutMs: 5_000,
      signal: controller.signal,
      fetch: async (_input, init) =>
        new Promise((_resolve, reject) => {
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
        }),
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("falls back to text() when a mock response has no readable stream", async () => {
    const mock = {
      status: 200,
      headers: { get: (name: string) => (name === "content-type" ? "text/plain" : null) },
      body: null,
      text: async () => "fallback-body",
    } as unknown as Response;

    const result = JSON.parse(
      await executeWebFetch("https://example.com/mock", {
        lookup: publicLookup,
        fetch: async () => mock,
      })
    ) as { body: string };
    expect(result.body).toBe("fallback-body");
  });
});
