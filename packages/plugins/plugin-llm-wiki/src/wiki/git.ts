import { execFile } from "node:child_process";
import { lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const WIKI_GIT_AUTHOR = { name: "LLM Wiki", email: "llm-wiki@paperclip.local" } as const;
const COMMIT_DEBOUNCE_MS = 3_000;
const GIT_TIMEOUT_MS = 30_000;
const MAX_LISTED_PATHS = 20;

export type WikiCommitResult =
  | { status: "committed"; commit: string; changedFiles: number }
  | { status: "clean" }
  | { status: "skipped"; reason: string }
  | { status: "failed"; error: string };

/*
 * The wiki root is writable by agents, so nothing inside it is trusted. The
 * repository itself lives next to the root (`<root>.git`), outside an agent's
 * workspace, and every git call names it explicitly with --git-dir/--work-tree.
 * The root only holds a `.git` gitfile pointing at it, so Codex (which needs its
 * cwd to be a repository) and people running git by hand see the same history;
 * the plugin never follows that pointer. History from a `.git` directory found
 * in the root is copied in once by a hardened fetch, then that directory is removed.
 */
const GIT_HARDENING_ARGS = [
  "-c", "core.hooksPath=/dev/null",
  "-c", "core.fsmonitor=false",
  "-c", "core.untrackedCache=false",
];

function gitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    LANG: "C.UTF-8",
  };
}

function runGit(cwd: string, args: string[]) {
  return execFileAsync("git", [...GIT_HARDENING_ARGS, ...args], {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    env: gitEnv(),
  });
}

function wikiGit(root: string, gitDir: string, args: string[]) {
  return runGit(root, [`--git-dir=${gitDir}`, `--work-tree=${root}`, ...args]);
}

export function wikiGitDir(root: string): string {
  return `${root.replace(/\/+$/, "")}.git`;
}

const SAFE_LOCAL_CONFIG_KEYS = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)$/,
  /^user\.(name|email)$/,
  /^init\.defaultbranch$/,
  /^branch\.[^\s]+\.(remote|merge)$/,
  /^remote\.[^\s]+\.(url|pushurl|fetch)$/,
];

/** Defense in depth: config keys in the plugin-owned repository that are not on the allowlist. */
async function untrustedConfigKeys(root: string, gitDir: string): Promise<string[]> {
  const { stdout } = await wikiGit(root, gitDir, ["config", "--local", "--no-includes", "--name-only", "--list"]);
  const keys = stdout.split("\n").map((key) => key.trim().toLowerCase()).filter(Boolean);
  return [...new Set(keys.filter((key) => !SAFE_LOCAL_CONFIG_KEYS.some((pattern) => pattern.test(key))))];
}

async function entryKind(path: string): Promise<"dir" | "file" | "other" | null> {
  try {
    const stat = await lstat(path);
    return stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other";
  } catch {
    return null;
  }
}

type EnsuredRepository = { status: "ready"; gitDir: string } | { status: "skipped"; reason: string };

/**
 * Create the plugin-owned repository. When the root already holds a `.git`
 * directory (e.g. from an earlier setup), its branches are copied in with a
 * hardened `git fetch` over the file transport: nothing inside that untrusted
 * directory is ever written to, renamed, or adopted as configuration, and
 * symlinks inside it cannot redirect a write.
 */
async function createRepository(root: string, gitDir: string, importFrom: string | null) {
  const staging = `${gitDir}.tmp-${process.pid}-${Date.now()}`;
  try {
    await runGit(root, [`--git-dir=${staging}`, "init", "-q", "-b", "main"]);
    // Not bare, so git used through the gitfile in the root has a work tree; the work
    // tree itself is passed on every plugin call rather than stored as core.worktree.
    await runGit(staging, [`--git-dir=${staging}`, "config", "core.bare", "false"]);
    if (importFrom) {
      await runGit(staging, [
        `--git-dir=${staging}`,
        "-c", "protocol.file.allow=always",
        "fetch", "-q", "--no-tags", "--no-recurse-submodules", "--update-head-ok",
        `file://${importFrom}`, "+refs/heads/*:refs/heads/*",
      ]);
      const { stdout } = await runGit(staging, [`--git-dir=${staging}`, "for-each-ref", "--format=%(refname)", "refs/heads"]);
      const branches = stdout.split("\n").filter(Boolean);
      if (branches.length > 0 && !branches.includes("refs/heads/main")) {
        await runGit(staging, [`--git-dir=${staging}`, "symbolic-ref", "HEAD", branches[0]!]);
      }
    }
    await rename(staging, gitDir);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

async function ensureRepository(root: string): Promise<EnsuredRepository> {
  const gitDir = wikiGitDir(root);
  const dotGit = `${root}/.git`;
  const pointer = `gitdir: ${gitDir}\n`;
  if ((await entryKind(`${gitDir}/HEAD`)) !== "file") {
    const existing = await entryKind(dotGit);
    if (existing === null) {
      const outer = await runGit(root, ["rev-parse", "--show-toplevel"]).then(({ stdout }) => stdout.trim()).catch(() => null);
      if (outer) return { status: "skipped", reason: "wiki_root_inside_other_repository" };
    }
    await createRepository(root, gitDir, existing === "dir" ? dotGit : null);
  }
  const current = (await entryKind(dotGit)) === "file" ? await readFile(dotGit, "utf8").catch(() => null) : null;
  if (current !== pointer) {
    // rm never follows symlinks, and the exclusive create refuses to write through
    // a symlink an agent might plant between the two calls.
    await rm(dotGit, { recursive: true, force: true });
    await writeFile(dotGit, pointer, { encoding: "utf8", flag: "wx" });
  }
  return { status: "ready", gitDir };
}

// One git process per wiki root at a time, so concurrent commits never race on index.lock.
const rootQueues = new Map<string, Promise<unknown>>();

function serialized<T>(root: string, task: () => Promise<T>): Promise<T> {
  const previous = rootQueues.get(root) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  rootQueues.set(root, next);
  void next.finally(() => {
    if (rootQueues.get(root) === next) rootQueues.delete(root);
  });
  return next;
}

/**
 * Commit everything that changed under the wiki root into the plugin-owned
 * repository next to it, creating or adopting that repository when needed. A
 * root nested inside some other repository is left alone so a wiki commit can
 * never sweep up unrelated files.
 */
export async function commitWikiRoot(rootPath: string | null | undefined, message: string): Promise<WikiCommitResult> {
  if (!rootPath) return { status: "skipped", reason: "wiki_root_not_configured" };
  let root: string;
  try {
    root = await realpath(rootPath);
  } catch {
    return { status: "skipped", reason: "wiki_root_missing" };
  }
  if (root === "/") return { status: "skipped", reason: "wiki_root_invalid" };
  return serialized(root, async () => {
    try {
      const repository = await ensureRepository(root);
      if (repository.status === "skipped") return repository;
      const { gitDir } = repository;
      const untrusted = await untrustedConfigKeys(root, gitDir);
      if (untrusted.length > 0) {
        return { status: "skipped", reason: `wiki_repo_config_untrusted: ${untrusted.join(", ")}` };
      }
      await wikiGit(root, gitDir, ["add", "-A"]);
      const { stdout: staged } = await wikiGit(root, gitDir, ["diff", "--cached", "--name-only"]);
      const changedFiles = staged.split("\n").filter(Boolean).length;
      if (changedFiles === 0) return { status: "clean" };
      await wikiGit(root, gitDir, [
        "-c", `user.name=${WIKI_GIT_AUTHOR.name}`,
        "-c", `user.email=${WIKI_GIT_AUTHOR.email}`,
        "commit", "-q", "--no-verify", "-m", message,
      ]);
      const { stdout: head } = await wikiGit(root, gitDir, ["rev-parse", "--short", "HEAD"]);
      return { status: "committed", commit: head.trim(), changedFiles };
    } catch (error) {
      return { status: "failed", error: error instanceof Error ? error.message : String(error) };
    }
  });
}

export function describeChangedPaths(summary: string, paths: Iterable<string>): string {
  const unique = [...new Set(paths)].sort();
  const listed = unique.slice(0, MAX_LISTED_PATHS).map((path) => `- ${path}`);
  if (unique.length > MAX_LISTED_PATHS) listed.push(`- … and ${unique.length - MAX_LISTED_PATHS} more`);
  return listed.length > 0 ? `${summary}\n\n${listed.join("\n")}` : summary;
}

type PendingCommit = { paths: Set<string>; timer: ReturnType<typeof setTimeout> };

/**
 * Batches the plugin's own file writes (UI edits, captured sources, tool writes,
 * bootstrap) into one commit per burst instead of one commit per file.
 *
 * Keyed by the wiki root path, resolved by the caller while its host invocation
 * is still active: the deferred commit only runs git and must not call host APIs,
 * whose invocation scope has expired by the time the timer fires.
 */
export function createWikiCommitScheduler(options: {
  onResult?: (rootPath: string, result: WikiCommitResult) => void;
  delayMs?: number;
} = {}) {
  const pending = new Map<string, PendingCommit>();
  const delayMs = options.delayMs ?? COMMIT_DEBOUNCE_MS;

  async function flush(rootPath: string, summary?: string): Promise<WikiCommitResult> {
    const entry = pending.get(rootPath);
    if (entry) {
      clearTimeout(entry.timer);
      pending.delete(rootPath);
    }
    const message = describeChangedPaths(summary ?? "LLM Wiki: update files", entry?.paths ?? []);
    let result: WikiCommitResult;
    try {
      result = await commitWikiRoot(rootPath, message);
    } catch (error) {
      result = { status: "failed", error: error instanceof Error ? error.message : String(error) };
    }
    options.onResult?.(rootPath, result);
    return result;
  }

  function schedule(rootPath: string, path: string) {
    const entry = pending.get(rootPath);
    if (entry) clearTimeout(entry.timer);
    const paths = entry?.paths ?? new Set<string>();
    paths.add(path);
    const timer = setTimeout(() => void flush(rootPath), delayMs);
    timer.unref?.();
    pending.set(rootPath, { paths, timer });
  }

  return { schedule, flush };
}
