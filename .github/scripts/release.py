"""Release passing backend and web image pairs in main commit order."""

import io
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile

REPO = os.environ["GITHUB_REPOSITORY"]
TOKEN = os.environ["GH_TOKEN"]
if not re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", REPO) or REPO.split("/")[1] in {".", ".."}:
    raise ValueError("Invalid GitHub repository name")
API = f"https://api.github.com/repos/{REPO}"
VERSION = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")
DIGEST = re.compile(r"^sha256:[a-f0-9]{64}$")
SKIPPED_RELEASE_COMMITS = {
    "1f9003d5fa28683bbcdd610c29eeb8dfe40690ab": "Candidate digest artifacts are invalid",
}


class SafeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl).scheme != "https":
            raise ValueError("Non-HTTPS artifact redirect")
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if (
            redirected
            and urllib.parse.urlsplit(req.full_url).netloc
            != urllib.parse.urlsplit(newurl).netloc
        ):
            redirected.remove_header("Authorization")
        return redirected


def api(path, method="GET", payload=None):
    route = path.partition("?")[0]
    if not re.fullmatch(
        r"/(?:releases(?:/[0-9]+)?|actions/(?:workflows/(?:backend|web)\.yml/runs|runs/[0-9]+/artifacts))",
        route,
    ):
        raise ValueError("Unexpected GitHub API endpoint")
    data = None if payload is None else json.dumps(payload).encode()
    request = urllib.request.Request(
        API + path,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def releases():
    result = []
    page = 1
    while True:
        items = api(f"/releases?per_page=100&page={page}")
        result.extend(item for item in items if VERSION.fullmatch(item["tag_name"]))
        if len(items) < 100:
            return result
        page += 1


def version_key(release):
    return tuple(map(int, VERSION.fullmatch(release["tag_name"]).groups()))


def commit_of_tag(tag):
    return command("git", "rev-list", "-n", "1", tag)


def next_version(last, messages):
    if last is None:
        return "v0.1.0"
    major, minor, patch = version_key(last)
    breaking = any(
        re.search(r"(?m)^\w+(?:\([^\n)]+\))?!:|^BREAKING[ -]CHANGE:", msg)
        for msg in messages
    )
    feature = any(re.search(r"(?m)^feat(?:\([^\n)]+\))?!?:", msg) for msg in messages)
    if breaking and major:
        return f"v{major + 1}.0.0"
    if breaking or feature:
        return f"v{major}.{minor + 1}.0"
    return f"v{major}.{minor}.{patch + 1}"


def workflow_run(workflow, sha):
    query = urllib.parse.urlencode(
        {"branch": "main", "event": "push", "head_sha": sha, "per_page": 100}
    )
    runs = api(f"/actions/workflows/{workflow}.yml/runs?{query}")["workflow_runs"]
    runs = [
        run
        for run in runs
        if run["head_sha"] == sha
        and run["head_repository"]["full_name"].lower() == REPO.lower()
    ]
    return (
        max(runs, key=lambda run: (run["run_number"], run["run_attempt"]))
        if runs
        else None
    )


def candidate(run, component, sha):
    artifacts = api(f"/actions/runs/{run['id']}/artifacts?per_page=100")["artifacts"]
    matching = [
        item
        for item in artifacts
        if item["name"] == f"candidate-{component}" and not item["expired"]
    ]
    if len(matching) != 1:
        raise RuntimeError(f"Missing or ambiguous {component} artifact for {sha}")
    artifact_id = matching[0]["id"]
    if type(artifact_id) is not int or artifact_id < 1:
        raise ValueError("Invalid artifact ID")
    request = urllib.request.Request(
        f"{API}/actions/artifacts/{artifact_id}/zip",
        headers={
            "Authorization": f"Bearer {TOKEN}",
            "Accept": "application/vnd.github+json",
        },
    )
    with urllib.request.build_opener(SafeRedirect()).open(
        request, timeout=60
    ) as response:
        archive = response.read()
    with zipfile.ZipFile(io.BytesIO(archive)) as file:
        ref = file.read(f"candidate-{component}.txt").decode().strip()
    image = f"ghcr.io/{REPO.lower()}-{component}"
    prefix = image + "@"
    if not ref.startswith(prefix) or not DIGEST.fullmatch(ref[len(prefix) :]):
        raise RuntimeError(f"Invalid {component} image digest for {sha}")
    actual = command(
        "docker",
        "buildx",
        "imagetools",
        "inspect",
        "--format",
        "{{.Manifest.Digest}}",
        f"{image}:sha-{sha}",
    )
    if actual != ref[len(prefix) :]:
        raise RuntimeError(f"{component} candidate tag does not match recorded digest")
    return ref


def publish(sha, last, existing, previous_sha):
    runs = {name: workflow_run(name, sha) for name in ("backend", "web")}
    if any(run is None or run["status"] != "completed" for run in runs.values()):
        print(f"Waiting for both workflows on {sha}")
        return False
    if any(run["conclusion"] != "success" for run in runs.values()):
        print(f"Skipping failed commit {sha}")
        return True
    refs = {name: candidate(run, name, sha) for name, run in runs.items()}
    messages = (
        command("git", "log", "--format=%B%x00", f"{previous_sha}..{sha}").split("\0")
        if previous_sha
        else []
    )
    tag = existing["tag_name"] if existing else next_version(last, messages)
    notes = (
        command(
            "git", "log", "--first-parent", "--format=- %s", f"{previous_sha}..{sha}"
        )
        if previous_sha
        else command("git", "log", "-1", "--format=- %s", sha)
    )
    expected_body = f"Commit: {sha}\nBackend: {refs['backend']}\nWeb: {refs['web']}\n\nChanges:\n{notes}"
    if existing is None:
        if (
            subprocess.run(
                ["git", "rev-parse", "--verify", f"refs/tags/{tag}"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            ).returncode
            == 0
        ):
            raise RuntimeError(
                f"Git tag {tag} already exists without a matching release"
            )
        existing = api(
            "/releases",
            "POST",
            {
                "tag_name": tag,
                "target_commitish": sha,
                "name": tag,
                "draft": True,
                "body": expected_body,
            },
        )
    if existing["body"] != expected_body or not existing["draft"]:
        raise RuntimeError(f"Release reservation {tag} has unexpected contents")
    for ref in refs.values():
        image = ref.split("@", 1)[0]
        target = f"{image}:{tag[1:]}"
        probe = subprocess.run(
            [
                "docker",
                "buildx",
                "imagetools",
                "inspect",
                "--format",
                "{{.Manifest.Digest}}",
                target,
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if probe.returncode == 0 and probe.stdout.strip() != ref.split("@", 1)[1]:
            raise RuntimeError(f"Refusing to overwrite existing image tag {target}")
        if (
            probe.returncode != 0
            and "not found" not in probe.stderr.lower()
            and "manifest unknown" not in probe.stderr.lower()
        ):
            raise RuntimeError(
                f"Cannot verify existing image tag {target}: {probe.stderr.strip()}"
            )
        command(
            "docker",
            "buildx",
            "imagetools",
            "create",
            "--prefer-index=false",
            "-t",
            target,
            ref,
        )
        actual = command(
            "docker",
            "buildx",
            "imagetools",
            "inspect",
            "--format",
            "{{.Manifest.Digest}}",
            target,
        )
        if actual != ref.split("@", 1)[1]:
            raise RuntimeError(f"Release tag {target} does not match candidate digest")
    api(f"/releases/{existing['id']}", "PATCH", {"draft": False, "make_latest": "true"})
    command("git", "fetch", "--tags", "origin")
    print(f"Released {tag} for {sha}")
    return True


def main():
    command("git", "fetch", "--tags", "origin", "main")
    commits = command(
        "git", "rev-list", "--first-parent", "--reverse", "origin/main"
    ).splitlines()
    all_releases = releases()
    # Start when this release workflow was introduced, ignoring legacy CI runs.
    eligible = [
        sha
        for sha in commits
        if subprocess.run(
            ["git", "cat-file", "-e", f"{sha}:.github/scripts/release.py"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        ).returncode
        == 0
    ]
    published = [item for item in all_releases if not item["draft"]]
    last = max(published, key=version_key) if published else None
    last_sha = commit_of_tag(last["tag_name"]) if last else None
    if last_sha and last_sha not in commits:
        raise RuntimeError("Latest release tag is not on main's first-parent history")
    if last_sha:
        eligible = [
            sha for sha in eligible if commits.index(sha) > commits.index(last_sha)
        ]
    for sha in eligible:
        if sha in SKIPPED_RELEASE_COMMITS:
            print(f"Skipping release for {sha}: {SKIPPED_RELEASE_COMMITS[sha]}")
            continue
        drafts = [
            item
            for item in all_releases
            if item["draft"] and item.get("target_commitish") == sha
        ]
        if len(drafts) > 1:
            raise RuntimeError(f"Multiple release reservations for {sha}")
        existing = drafts[0] if drafts else None
        if not publish(sha, last, existing, last_sha):
            return
        all_releases = releases()
        published = [item for item in all_releases if not item["draft"]]
        last = max(published, key=version_key) if published else None
        last_sha = commit_of_tag(last["tag_name"]) if last else None


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError, urllib.error.URLError) as exc:
        print(f"Release failed: {exc}", file=sys.stderr)
        sys.exit(1)
