export class VerificationTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VerificationTimeoutError";
  }
}

export async function withVerificationTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    const err = new Error("This operation was aborted");
    err.name = "AbortError";
    throw err;
  }

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new VerificationTimeoutError(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
  });

  const aborted = signal
    ? new Promise<never>((_, reject) => {
        const onAbort = (): void => {
          const err = new Error("This operation was aborted");
          err.name = "AbortError";
          reject(err);
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      })
    : undefined;

  try {
    return await Promise.race(
      aborted ? [work, timeout, aborted] : [work, timeout]
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}
