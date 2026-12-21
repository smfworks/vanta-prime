export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function printLine(message: string): void {
  process.stdout.write(`${message}\n`);
}

export function printError(message: string): void {
  process.stderr.write(`${message}\n`);
}

export function fail(message: string, json: boolean, extra?: Record<string, unknown>): number {
  if (json) {
    printJson({ ok: false, error: message, ...extra });
  } else {
    printError(message);
  }
  return 1;
}
