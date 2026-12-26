// A local bare repo for tests that read GitHub with git: `<owner>/<name>.git` in a temporary folder, one commit on master.

import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The commit on master: the same on every run, since its tree, author, committer and dates are fixed. */
export const firstCommit = "eb7c9821dc1f8913774fe2302ca00b9bac68f0e3";

const author = { name: "Pi", email: "pi@example.com", date: "2026-12-25T12:00:00Z" };

const fixedAuthor = {
	GIT_AUTHOR_NAME: author.name,
	GIT_AUTHOR_EMAIL: author.email,
	GIT_AUTHOR_DATE: author.date,
	GIT_COMMITTER_NAME: author.name,
	GIT_COMMITTER_EMAIL: author.email,
	GIT_COMMITTER_DATE: author.date,
};

/** Makes `repo` (`owner/name`) as a bare repo whose master holds `firstCommit`; `url` is what `GITHUB_GIT_URL` takes. */
export async function bareRepo(repo: string) {
	const folder = await mkdtemp(join(tmpdir(), "cubicle-git-"));
	const path = join(folder, `${repo}.git`);
	const env = { ...process.env, ...fixedAuthor };

	const git = (args: string[]) =>
		execFileSync("git", ["-C", path, ...args], { env, input: "" })
			.toString()
			.trim();

	execFileSync("git", ["init", "--bare", "--quiet", path]);
	const commit = git(["commit-tree", git(["mktree"]), "-m", "First commit"]);
	git(["update-ref", "refs/heads/master", commit]);
	git(["symbolic-ref", "HEAD", "refs/heads/master"]);

	return { url: `file://${folder}`, remove: () => rm(folder, { recursive: true, force: true }) };
}
