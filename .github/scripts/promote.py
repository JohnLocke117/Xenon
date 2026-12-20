"""Reconcile the latest published Xenon release into the Deployments repository."""

import json
import os
from pathlib import Path
import re
import subprocess
import urllib.request

VERSION = re.compile(r"v?(\d+)\.(\d+)\.(\d+)\Z")
SHA = re.compile(r"[0-9a-f]{40}\Z")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}\Z")
METADATA = re.compile(r"^# Xenon (\d+\.\d+\.\d+), linux/amd64 manifests\.$", re.M)


def version(value):
    match = VERSION.fullmatch(value)
    if not match:
        raise ValueError(f"Invalid release version: {value}")
    return tuple(map(int, match.groups()))


def parse_release(release, repository):
    if release.get("draft") or release.get("prerelease"):
        raise ValueError("Expected a published stable release")
    tag = release["tag_name"]
    version(tag)
    body = release.get("body") or ""
    fields = {}
    for name in ("Commit", "Backend", "Web"):
        matches = re.findall(rf"^{name}: (\S+)[ \t]*$", body, re.M)
        if len(matches) != 1:
            raise ValueError(f"Expected exactly one {name} in release notes")
        fields[name] = matches[0]
    if not SHA.fullmatch(fields["Commit"]):
        raise ValueError("Invalid source commit")
    for label, component in (("Backend", "backend"), ("Web", "web")):
        prefix = f"ghcr.io/{repository.lower()}-{component}@"
        if not fields[label].startswith(prefix) or not DIGEST.fullmatch(fields[label][len(prefix):]):
            raise ValueError(f"Invalid {label} image reference")
    return tag, fields


def render(content, tag, fields):
    matches = list(METADATA.finditer(content))
    if len(matches) != 1:
        raise ValueError("Expected one Xenon version marker in values")
    current = version(matches[0].group(1))
    incoming = version(tag)
    if incoming < current:
        raise ValueError("Refusing to replace a newer deployed release")
    updated = METADATA.sub(f"# Xenon {tag.lstrip('v')}, linux/amd64 manifests.", content)
    for key, label in (("api", "Backend"), ("web", "Web")):
        pattern = rf"^(  {key}: )\S+[ \t]*$"
        updated, count = re.subn(pattern, lambda m: m.group(1) + fields[label], updated, flags=re.M)
        if count != 1:
            raise ValueError(f"Expected exactly one {key} image")
    if incoming == current and updated != content:
        raise ValueError("Release version matches but its image digests differ")
    return updated


def command(*args, cwd):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def main():
    repository = os.environ["GITHUB_REPOSITORY"]
    if not re.fullmatch(r"[A-Za-z0-9-]+/[A-Za-z0-9_.-]+", repository):
        raise ValueError("Invalid repository")
    request = urllib.request.Request(
        f"https://api.github.com/repos/{repository}/releases/latest",
        headers={"Authorization": f"Bearer {os.environ['GH_TOKEN']}", "Accept": "application/vnd.github+json"},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        tag, fields = parse_release(json.load(response), repository)
    source = Path(__file__).resolve().parents[2]
    tagged_commit = command("git", "rev-list", "-n", "1", f"refs/tags/{tag}", cwd=source)
    if tagged_commit != fields["Commit"]:
        raise ValueError("Release tag does not match its source commit")
    for label in ("Backend", "Web"):
        ref = fields[label]
        release_ref = ref.split("@", 1)[0] + ":" + tag.lstrip("v")
        actual = command("docker", "buildx", "imagetools", "inspect", "--format", "{{.Manifest.Digest}}", release_ref, cwd=None)
        if actual != ref.split("@", 1)[1]:
            raise ValueError(f"Registry digest mismatch for {label}")
    repo = Path(os.environ["DEPLOYMENTS_DIR"])
    command("git", "config", "user.name", "xenon-promotion[bot]", cwd=repo)
    command("git", "config", "user.email", "xenon-promotion[bot]@users.noreply.github.com", cwd=repo)
    path = repo / "charts/xenon/values-halo.yaml"
    for _ in range(4):
        command("git", "fetch", "origin", "main", cwd=repo)
        command("git", "reset", "--hard", "origin/main", cwd=repo)
        original = path.read_text()
        updated = render(original, tag, fields)
        if updated == original:
            print(f"{tag} already promoted")
            return
        path.write_text(updated)
        command("helm", "lint", "--strict", "charts/xenon", "-f", "charts/xenon/values-halo.yaml", cwd=repo)
        command("helm", "template", "xenon", "charts/xenon", "--namespace", "xenon", "-f", "charts/xenon/values-halo.yaml", cwd=repo)
        command("git", "add", "charts/xenon/values-halo.yaml", cwd=repo)
        command("git", "commit", "-m", f"Promote Xenon {tag} ({fields['Commit']})", cwd=repo)
        result = subprocess.run(["git", "push", "origin", "HEAD:main"], cwd=repo, check=False)
        if result.returncode == 0:
            print(f"Promoted {tag} ({fields['Commit']})")
            return
    raise RuntimeError("Promotion push failed after retries; check branch protection and permissions")


if __name__ == "__main__":
    main()
