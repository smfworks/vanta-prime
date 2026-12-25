import { constants } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export type ConfinedWriteResult =
  | { ok: true; path: string }
  | { ok: false; reason: string };

function errnoCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

function isWithinRealRoot(rootReal: string, candidateReal: string): boolean {
  return (
    candidateReal === rootReal ||
    candidateReal.startsWith(`${rootReal}${path.sep}`)
  );
}

function parseConfinedSegments(
  relativePath: string
): { normalized: string; segments: string[]; fileName: string } | null {
  const normalized = path.normalize(relativePath);
  if (
    path.isAbsolute(normalized) ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith(`..${path.sep}`)
  ) {
    return null;
  }
  const segments = normalized
    .split(path.sep)
    .filter((segment) => segment.length > 0);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }
  const fileName = segments.pop()!;
  return { normalized, segments, fileName };
}

/**
 * Walks parent directory segments on non-Linux platforms (macOS, Windows) where
 * /proc/self/fd is unavailable, rejecting symlinks at every segment and
 * verifying realpath confinement under rootReal.
 */
async function walkParentDirNonLinux(
  rootReal: string,
  segments: string[],
  createMissing: boolean
): Promise<
  | { ok: true; dirPath: string | null }
  | { ok: false; reason: string }
> {
  let current = rootReal;
  for (const segment of segments) {
    const next = path.join(current, segment);
    let st: Awaited<ReturnType<typeof fsp.lstat>> | null = null;
    try {
      st = await fsp.lstat(next);
    } catch (err) {
      if (errnoCode(err) !== "ENOENT") throw err;
      if (!createMissing) return { ok: true, dirPath: null };
      try {
        await fsp.mkdir(next, { mode: 0o700 });
      } catch (mkdirErr) {
        if (errnoCode(mkdirErr) !== "EEXIST") throw mkdirErr;
      }
      st = await fsp.lstat(next);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return { ok: false, reason: "Path symlink blocked" };
    }
    const nextReal = await fsp.realpath(next);
    if (!isWithinRealRoot(rootReal, nextReal)) {
      return { ok: false, reason: "Path symlink blocked" };
    }
    current = nextReal;
  }
  return { ok: true, dirPath: current };
}

function noFollowFlag(): number {
  return process.platform !== "win32" && typeof constants.O_NOFOLLOW === "number"
    ? constants.O_NOFOLLOW
    : 0;
}

/**
 * Writes a file inside workspaceRoot without following symlinks in any parent
 * directory or the final file. On Linux, directory file descriptors keep the
 * path walk anchored to the real root via /proc/self/fd; on macOS and Windows,
 * each segment is verified via lstat and realpath confinement.
 */
export async function writeFileWithinRoot(
  workspaceRoot: string,
  relativePath: string,
  content: string,
  mode: "append" | "replace"
): Promise<ConfinedWriteResult> {
  let rootReal: string;
  try {
    rootReal = await fsp.realpath(workspaceRoot);
  } catch {
    return { ok: false, reason: "Workspace root does not exist" };
  }

  const parsed = parseConfinedSegments(relativePath);
  if (!parsed) {
    return { ok: false, reason: "Path leaves workspace" };
  }
  const { normalized, segments, fileName } = parsed;

  if (process.platform !== "linux") {
    const walked = await walkParentDirNonLinux(rootReal, segments, true);
    if (!walked.ok) return walked;
    const destPath = path.join(walked.dirPath!, fileName);
    try {
      const existing = await fsp.lstat(destPath);
      if (existing.isSymbolicLink() || !existing.isFile()) {
        return { ok: false, reason: "Path symlink blocked" };
      }
    } catch (err) {
      if (errnoCode(err) !== "ENOENT") throw err;
    }
    const flags =
      mode === "append"
        ? constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | noFollowFlag()
        : constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | noFollowFlag();
    let fileHandle: Awaited<ReturnType<typeof fsp.open>>;
    try {
      fileHandle = await fsp.open(destPath, flags, 0o600);
    } catch (err) {
      const code = errnoCode(err);
      if (code === "ELOOP" || code === "ENOTDIR") {
        return { ok: false, reason: "Path symlink blocked" };
      }
      throw err;
    }
    try {
      if (mode === "append") {
        await fileHandle.appendFile(content, "utf8");
      } else {
        await fileHandle.writeFile(content, "utf8");
      }
    } finally {
      await fileHandle.close();
    }
    return { ok: true, path: normalized.replaceAll(path.sep, "/") };
  }

  let dirHandle: Awaited<ReturnType<typeof fsp.open>> | undefined;
  try {
    dirHandle = await fsp.open(
      rootReal,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
    );

    for (const segment of segments) {
      const parentViaFd = `/proc/self/fd/${dirHandle.fd}`;
      const childViaFd = path.join(parentViaFd, segment);
      let childHandle: Awaited<ReturnType<typeof fsp.open>>;
      try {
        childHandle = await fsp.open(
          childViaFd,
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
        );
      } catch (err) {
        const code = errnoCode(err);
        if (code === "ENOENT") {
          try {
            await fsp.mkdir(childViaFd, { mode: 0o700 });
          } catch (mkdirErr) {
            if (errnoCode(mkdirErr) !== "EEXIST") throw mkdirErr;
          }
          try {
            childHandle = await fsp.open(
              childViaFd,
              constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
            );
          } catch (openErr) {
            if (errnoCode(openErr) === "ELOOP" || errnoCode(openErr) === "ENOTDIR") {
              return { ok: false, reason: "Path symlink blocked" };
            }
            throw openErr;
          }
        } else if (code === "ELOOP" || code === "ENOTDIR") {
          return { ok: false, reason: "Path symlink blocked" };
        } else {
          throw err;
        }
      }

      await dirHandle.close();
      dirHandle = childHandle;
    }

    const fileViaFd = path.join(`/proc/self/fd/${dirHandle.fd}`, fileName);
    const flags =
      mode === "append"
        ? constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_APPEND |
          constants.O_NOFOLLOW
        : constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_TRUNC |
          constants.O_NOFOLLOW;

    let fileHandle: Awaited<ReturnType<typeof fsp.open>>;
    try {
      fileHandle = await fsp.open(fileViaFd, flags, 0o600);
    } catch (err) {
      const code = errnoCode(err);
      if (code === "ELOOP" || code === "ENOTDIR") {
        return { ok: false, reason: "Path symlink blocked" };
      }
      throw err;
    }

    try {
      if (mode === "append") {
        await fileHandle.appendFile(content, "utf8");
      } else {
        await fileHandle.writeFile(content, "utf8");
      }
    } finally {
      await fileHandle.close();
    }

    return { ok: true, path: normalized.replaceAll(path.sep, "/") };
  } finally {
    await dirHandle?.close();
  }
}

export async function readFileWithinRoot(
  workspaceRoot: string,
  relativePath: string
): Promise<{ ok: true; content: string | null } | { ok: false; reason: string }> {
  let rootReal: string;
  try {
    rootReal = await fsp.realpath(workspaceRoot);
  } catch {
    return { ok: false, reason: "Workspace root does not exist" };
  }

  const parsed = parseConfinedSegments(relativePath);
  if (!parsed) {
    return { ok: false, reason: "Path leaves workspace" };
  }
  const { segments, fileName } = parsed;

  if (process.platform !== "linux") {
    const walked = await walkParentDirNonLinux(rootReal, segments, false);
    if (!walked.ok) return walked;
    if (walked.dirPath === null) return { ok: true, content: null };
    const destPath = path.join(walked.dirPath, fileName);
    try {
      const st = await fsp.lstat(destPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        return { ok: false, reason: "Path symlink blocked" };
      }
    } catch (err) {
      if (errnoCode(err) === "ENOENT") return { ok: true, content: null };
      throw err;
    }
    try {
      const fileHandle = await fsp.open(destPath, constants.O_RDONLY | noFollowFlag());
      try {
        const content = await fileHandle.readFile("utf8");
        return { ok: true, content };
      } finally {
        await fileHandle.close();
      }
    } catch (err) {
      const code = errnoCode(err);
      if (code === "ENOENT") return { ok: true, content: null };
      if (code === "ELOOP" || code === "ENOTDIR") {
        return { ok: false, reason: "Path symlink blocked" };
      }
      throw err;
    }
  }

  let dirHandle: Awaited<ReturnType<typeof fsp.open>> | undefined;
  try {
    dirHandle = await fsp.open(
      rootReal,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
    );

    for (const segment of segments) {
      const childViaFd = path.join(`/proc/self/fd/${dirHandle.fd}`, segment);
      try {
        const childHandle = await fsp.open(
          childViaFd,
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
        );
        await dirHandle.close();
        dirHandle = childHandle;
      } catch (err) {
        const code = errnoCode(err);
        if (code === "ENOENT") return { ok: true, content: null };
        if (code === "ELOOP" || code === "ENOTDIR") {
          return { ok: false, reason: "Path symlink blocked" };
        }
        throw err;
      }
    }

    const fileViaFd = path.join(`/proc/self/fd/${dirHandle.fd}`, fileName);
    try {
      const fileHandle = await fsp.open(
        fileViaFd,
        constants.O_RDONLY | constants.O_NOFOLLOW
      );
      try {
        const content = await fileHandle.readFile("utf8");
        return { ok: true, content };
      } finally {
        await fileHandle.close();
      }
    } catch (err) {
      const code = errnoCode(err);
      if (code === "ENOENT") return { ok: true, content: null };
      if (code === "ELOOP" || code === "ENOTDIR") {
        return { ok: false, reason: "Path symlink blocked" };
      }
      throw err;
    }
  } finally {
    await dirHandle?.close();
  }
}

/**
 * Writes `content` to a temp file in the destination directory, then
 * atomically renames it into place. Used by self-modification commits.
 */
export async function stageAndCommitWithinRoot(
  workspaceRoot: string,
  relativePath: string,
  content: string
): Promise<ConfinedWriteResult> {
  let rootReal: string;
  try {
    rootReal = await fsp.realpath(workspaceRoot);
  } catch {
    return { ok: false, reason: "Workspace root does not exist" };
  }

  const parsed = parseConfinedSegments(relativePath);
  if (!parsed) {
    return { ok: false, reason: "Path leaves workspace" };
  }
  const { normalized, segments, fileName } = parsed;
  const tempName = `.${fileName}.${process.pid}.${Date.now()}.tmp`;

  if (process.platform !== "linux") {
    const walked = await walkParentDirNonLinux(rootReal, segments, true);
    if (!walked.ok) return walked;
    const dirPath = walked.dirPath!;
    const tempPath = path.join(dirPath, tempName);
    const destPath = path.join(dirPath, fileName);

    try {
      const existing = await fsp.lstat(destPath);
      if (existing.isSymbolicLink()) {
        return { ok: false, reason: "Path symlink blocked" };
      }
    } catch (err) {
      if (errnoCode(err) !== "ENOENT") throw err;
    }

    let fileHandle: Awaited<ReturnType<typeof fsp.open>>;
    try {
      fileHandle = await fsp.open(
        tempPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollowFlag(),
        0o600
      );
    } catch (err) {
      const code = errnoCode(err);
      if (code === "ELOOP" || code === "ENOTDIR") {
        return { ok: false, reason: "Path symlink blocked" };
      }
      throw err;
    }

    try {
      await fileHandle.writeFile(content, "utf8");
      await fileHandle.sync();
    } finally {
      await fileHandle.close();
    }

    try {
      const dirReal = await fsp.realpath(dirPath);
      if (!isWithinRealRoot(rootReal, dirReal)) {
        await fsp.unlink(tempPath).catch(() => {});
        return { ok: false, reason: "Path symlink blocked" };
      }
      try {
        const destNow = await fsp.lstat(destPath);
        if (destNow.isSymbolicLink()) {
          await fsp.unlink(tempPath).catch(() => {});
          return { ok: false, reason: "Path symlink blocked" };
        }
      } catch (err) {
        if (errnoCode(err) !== "ENOENT") throw err;
      }
      await fsp.rename(tempPath, destPath);
    } catch (err) {
      try {
        await fsp.unlink(tempPath);
      } catch {
        // best effort cleanup
      }
      throw err;
    }

    return { ok: true, path: normalized.replaceAll(path.sep, "/") };
  }

  let dirHandle: Awaited<ReturnType<typeof fsp.open>> | undefined;
  try {
    dirHandle = await fsp.open(
      rootReal,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
    );

    for (const segment of segments) {
      const parentViaFd = `/proc/self/fd/${dirHandle.fd}`;
      const childViaFd = path.join(parentViaFd, segment);
      let childHandle: Awaited<ReturnType<typeof fsp.open>>;
      try {
        childHandle = await fsp.open(
          childViaFd,
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
        );
      } catch (err) {
        const code = errnoCode(err);
        if (code === "ENOENT") {
          try {
            await fsp.mkdir(childViaFd, { mode: 0o700 });
          } catch (mkdirErr) {
            if (errnoCode(mkdirErr) !== "EEXIST") throw mkdirErr;
          }
          try {
            childHandle = await fsp.open(
              childViaFd,
              constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
            );
          } catch (openErr) {
            if (errnoCode(openErr) === "ELOOP" || errnoCode(openErr) === "ENOTDIR") {
              return { ok: false, reason: "Path symlink blocked" };
            }
            throw openErr;
          }
        } else if (code === "ELOOP" || code === "ENOTDIR") {
          return { ok: false, reason: "Path symlink blocked" };
        } else {
          throw err;
        }
      }

      await dirHandle.close();
      dirHandle = childHandle;
    }

    const dirViaFd = `/proc/self/fd/${dirHandle.fd}`;
    const tempViaFd = path.join(dirViaFd, tempName);
    const destViaFd = path.join(dirViaFd, fileName);

    try {
      const existing = await fsp.lstat(destViaFd);
      if (existing.isSymbolicLink()) {
        return { ok: false, reason: "Path symlink blocked" };
      }
    } catch (err) {
      if (errnoCode(err) !== "ENOENT") throw err;
    }

    let fileHandle: Awaited<ReturnType<typeof fsp.open>>;
    try {
      fileHandle = await fsp.open(
        tempViaFd,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        0o600
      );
    } catch (err) {
      const code = errnoCode(err);
      if (code === "ELOOP" || code === "ENOTDIR") {
        return { ok: false, reason: "Path symlink blocked" };
      }
      throw err;
    }

    try {
      await fileHandle.writeFile(content, "utf8");
      await fileHandle.sync();
    } finally {
      await fileHandle.close();
    }

    try {
      await fsp.rename(tempViaFd, destViaFd);
    } catch (err) {
      try {
        await fsp.unlink(tempViaFd);
      } catch {
        // best effort cleanup
      }
      throw err;
    }

    return { ok: true, path: normalized.replaceAll(path.sep, "/") };
  } finally {
    await dirHandle?.close();
  }
}
