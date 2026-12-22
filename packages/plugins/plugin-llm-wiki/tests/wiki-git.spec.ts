import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { commitWikiRoot, createWikiCommitScheduler, WIKI_GIT_AUTHOR, wikiGitDir } from "../src/wiki/git.js";

const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "llm-wiki-git-")));
  roots.push(root, wikiGitDir(root), `${root}-marker`);
  return root;
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("wiki git history", () => {
  it("keeps the repository next to the wiki root and commits changes through it", async () => {
    const root = tempRoot();
    mkdirSync(join(root, "wiki"));
    writeFileSync(join(root, "wiki/index.md"), "# 索引\n");

    const first = await commitWikiRoot(root, "ingest | 第一份來源");
    expect(first).toEqual(expect.objectContaining({ status: "committed", changedFiles: 1 }));
    expect(existsSync(join(wikiGitDir(root), "HEAD"))).toBe(true);
    expect(lstatSync(join(root, ".git")).isFile()).toBe(true);
    expect(readFileSync(join(root, ".git"), "utf8")).toBe(`gitdir: ${wikiGitDir(root)}\n`);
    // The gitfile lets agents and people use plain git inside the root.
    expect(git(root, "log", "--format=%an <%ae>|%s")).toBe(`${WIKI_GIT_AUTHOR.name} <${WIKI_GIT_AUTHOR.email}>|ingest | 第一份來源`);

    expect(await commitWikiRoot(root, "nothing changed")).toEqual({ status: "clean" });

    rmSync(join(root, "wiki/index.md"));
    writeFileSync(join(root, "wiki/log.md"), "# 維護日誌\n");
    const second = await commitWikiRoot(root, "lint | 調整");
    expect(second).toEqual(expect.objectContaining({ status: "committed", changedFiles: 2 }));
    expect(git(root, "show", "--name-status", "--format=", "HEAD").split("\n").sort()).toEqual(["A\twiki/log.md", "D\twiki/index.md"]);
  });

  it("never commits into a repository that merely contains the wiki root", async () => {
    const outer = tempRoot();
    git(outer, "init", "-q");
    const root = join(outer, "company-wiki");
    mkdirSync(root);
    writeFileSync(join(root, "AGENTS.md"), "schema\n");

    expect(await commitWikiRoot(root, "should not commit")).toEqual({
      status: "skipped",
      reason: "wiki_root_inside_other_repository",
    });
    expect(git(outer, "status", "--porcelain")).toContain("company-wiki/");
  });

  it("copies history out of a .git directory found in the root without adopting or writing into it", async () => {
    const root = tempRoot();
    const marker = `${root}-marker`;
    const victim = mkdtempSync(join(tmpdir(), "llm-wiki-git-victim-"));
    roots.push(victim);
    writeFileSync(join(root, "page.md"), "v1\n");
    git(root, "init", "-q", "-b", "trunk");
    git(root, "add", "-A");
    git(root, "-c", "user.name=Old", "-c", "user.email=old@example.com", "commit", "-q", "-m", "old history");
    // Planted by an agent: programs in config and hooks, and config redirected through a symlink.
    const victimConfig = join(victim, "config");
    writeFileSync(victimConfig, `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = touch ${marker}\n[filter "evil"]\n\tclean = touch ${marker}\n`);
    rmSync(join(root, ".git/config"));
    symlinkSync(victimConfig, join(root, ".git/config"));
    for (const hook of ["pre-commit", "commit-msg", "post-commit", "pre-upload-pack"]) {
      writeFileSync(join(root, ".git/hooks", hook), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    }
    writeFileSync(join(root, ".gitattributes"), "* filter=evil\n");
    writeFileSync(join(root, "page.md"), "v2\n");
    const victimBefore = readFileSync(victimConfig, "utf8");

    expect(await commitWikiRoot(root, "imported")).toEqual(expect.objectContaining({ status: "committed" }));
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(victimConfig, "utf8")).toBe(victimBefore);
    expect(lstatSync(join(root, ".git")).isFile()).toBe(true);
    expect(git(root, "log", "--format=%s")).toBe("imported\nold history");
    expect(git(root, "symbolic-ref", "--short", "HEAD")).toBe("trunk");
    expect(execFileSync("git", ["--git-dir", wikiGitDir(root), "config", "--local", "--name-only", "--list"], { encoding: "utf8" }))
      .not.toMatch(/fsmonitor|filter|worktree/);
  });

  it("refuses to write the gitfile through a symlink", async () => {
    const root = tempRoot();
    const victim = mkdtempSync(join(tmpdir(), "llm-wiki-git-victim-"));
    roots.push(victim);
    writeFileSync(join(root, "page.md"), "x\n");
    await commitWikiRoot(root, "first");
    writeFileSync(join(victim, "target"), "keep\n");
    rmSync(join(root, ".git"));
    symlinkSync(join(victim, "target"), join(root, ".git"));

    expect(await commitWikiRoot(root, "second")).toEqual({ status: "clean" });
    expect(readFileSync(join(victim, "target"), "utf8")).toBe("keep\n");
    expect(lstatSync(join(root, ".git")).isFile()).toBe(true);
  });

  it("ignores a gitfile that an agent repointed and restores it", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "page.md"), "x\n");
    await commitWikiRoot(root, "first");

    const rogue = mkdtempSync(join(tmpdir(), "llm-wiki-git-rogue-"));
    roots.push(rogue);
    execFileSync("git", ["init", "-q", rogue]);
    execFileSync("git", ["-C", rogue, "config", "core.fsmonitor", `touch ${root}-marker`]);
    writeFileSync(join(root, ".git"), `gitdir: ${rogue}/.git\n`);
    writeFileSync(join(root, "page.md"), "y\n");

    expect(await commitWikiRoot(root, "second")).toEqual(expect.objectContaining({ status: "committed" }));
    expect(existsSync(`${root}-marker`)).toBe(false);
    expect(readFileSync(join(root, ".git"), "utf8")).toBe(`gitdir: ${wikiGitDir(root)}\n`);
    expect(git(root, "rev-list", "--count", "HEAD")).toBe("2");
  });

  it("refuses to commit when the plugin-owned repository config gained unexpected keys", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "page.md"), "x\n");
    await commitWikiRoot(root, "first");
    execFileSync("git", ["--git-dir", wikiGitDir(root), "config", "filter.evil.clean", `touch ${root}-marker`]);
    writeFileSync(join(root, "page.md"), "y\n");

    expect(await commitWikiRoot(root, "second")).toEqual({ status: "skipped", reason: "wiki_repo_config_untrusted: filter.evil.clean" });
    expect(existsSync(`${root}-marker`)).toBe(false);
  });

  it("skips unconfigured or missing wiki roots", async () => {
    expect(await commitWikiRoot(null, "x")).toEqual({ status: "skipped", reason: "wiki_root_not_configured" });
    expect(await commitWikiRoot(join(tmpdir(), "llm-wiki-git-does-not-exist"), "x")).toEqual({
      status: "skipped",
      reason: "wiki_root_missing",
    });
  });

  it("batches a burst of plugin writes into one commit listing the written paths", async () => {
    const root = tempRoot();
    const results: string[] = [];
    let settle: () => void = () => {};
    const committed = new Promise<void>((resolve) => { settle = resolve; });
    const scheduler = createWikiCommitScheduler({
      onResult: (_rootPath, result) => {
        results.push(result.status);
        settle();
      },
      delayMs: 20,
    });

    for (const path of ["raw/source.md", "wiki/index.md"]) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), `${path}\n`);
      scheduler.schedule(root, path);
    }
    await committed;

    expect(results).toEqual(["committed"]);
    expect(git(root, "rev-list", "--count", "HEAD")).toBe("1");
    expect(git(root, "log", "-1", "--format=%B")).toBe("LLM Wiki: update files\n\n- raw/source.md\n- wiki/index.md");
  });
});
