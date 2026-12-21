/**
 * Deterministic Docker CLI stand-in. Records the hardened run flags that
 * DockerBackend emits and enforces the same isolation contract in-process so
 * the demo stays repeatable without a Docker daemon.
 */
export function createRecordingDockerRunner() {
  const runs = [];
  const containers = new Map();

  async function runner(args) {
    const command = args[0];
    if (command === "run") {
      runs.push([...args]);
      const nameIndex = args.indexOf("--name");
      const id = nameIndex >= 0 ? args[nameIndex + 1] : `cid-${runs.length}`;
      containers.set(id, { running: true, args: [...args] });
      return { exitCode: 0, stdout: `${id}\n`, stderr: "" };
    }
    if (command === "inspect") {
      const id = args[args.length - 1];
      const row = containers.get(id);
      if (!row || !row.running) {
        return { exitCode: 1, stdout: "", stderr: "No such container" };
      }
      return { exitCode: 0, stdout: "true\n", stderr: "" };
    }
    if (command === "kill" || command === "stop" || command === "rm") {
      const id = args[args.length - 1];
      const row = containers.get(id);
      if (row) row.running = false;
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (command === "exec") {
      const id = args.find((item, index) => index > 0 && containers.has(item));
      const row = id ? containers.get(id) : undefined;
      const shell = args[args.length - 1] ?? "";
      const flags = row?.args ?? [];
      const readOnly = flags.includes("--read-only") || flags.some((flag) => flag.endsWith(":ro"));
      const noNetwork = flags.includes("none") && flags.includes("--network");
      if (readOnly && /(^|[\s;|&])(>|>>|tee\b|touch\b|rm\b|mv\b|cp\b)/.test(shell)) {
        return { exitCode: 1, stdout: "", stderr: "Read-only file system" };
      }
      if (noNetwork && /\b(curl|wget|nc|ping)\b/.test(shell)) {
        return { exitCode: 1, stdout: "", stderr: "Network is unreachable" };
      }
      return { exitCode: 0, stdout: "ok\n", stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  }

  return {
    runner,
    runs,
    containers,
    lastRunArgs() {
      return runs[runs.length - 1] ?? [];
    },
  };
}

export function flagsInclude(args, needle) {
  return args.some((item) => item === needle || item.includes(needle));
}
