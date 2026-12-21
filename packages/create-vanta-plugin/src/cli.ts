#!/usr/bin/env node
import { scaffoldPlugin } from "./scaffold.js";

function takeFlag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("-")) {
    throw new Error(`Missing value for ${name}.`);
  }
  return value;
}

export async function runCreateVantaPlugin(argv: string[]): Promise<number> {
  if (argv.includes("-h") || argv.includes("--help") || argv.length === 0) {
    process.stdout.write(
      [
        "Usage: create-vanta-plugin <dir> [--id <id>] [--name <name>] [--with-hook] [--with-ui] [--json]",
        "",
      ].join("\n")
    );
    return argv.length === 0 ? 1 : 0;
  }

  try {
    const dir = argv.find((arg) => !arg.startsWith("-"));
    if (!dir) {
      throw new Error(
        "Usage: create-vanta-plugin <dir> [--id <id>] [--name <name>] [--with-hook] [--with-ui] [--json]"
      );
    }
    const result = scaffoldPlugin({
      dir,
      id: takeFlag(argv, "--id"),
      name: takeFlag(argv, "--name"),
      withHook: argv.includes("--with-hook"),
      withUi: argv.includes("--with-ui"),
    });
    if (argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ ok: true, ...result }, null, 2)}\n`);
    } else {
      process.stdout.write(`Created plugin ${result.id} in ${result.pluginDir}\n`);
    }
    return 0;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    } else {
      process.stderr.write(`${message}\n`);
    }
    return 1;
  }
}

const isDirectRun = process.argv[1] && /(?:^|\/)cli\.(?:js|ts)$/.test(process.argv[1]);
if (isDirectRun) {
  const code = await runCreateVantaPlugin(process.argv.slice(2));
  process.exit(code);
}
