"""Copy a reviewed fork PR's source as inert data for trusted Sonar analysis."""

import json
import os
import re
import subprocess
from pathlib import Path

pr_number = os.environ["PR_NUMBER"]
repository = os.environ["REPOSITORY"]
if not re.fullmatch(r"[1-9][0-9]*", pr_number):
    raise SystemExit("Invalid pull request number")

pr = json.loads(
    subprocess.check_output(["gh", "api", f"repos/{repository}/pulls/{pr_number}"])
)
sha = pr["head"]["sha"]
branch = pr["head"]["ref"]
base = pr["base"]["ref"]
if (
    pr["state"] != "open"
    or base not in {"dev", "main"}
    or pr["head"]["repo"]["full_name"].lower() == repository.lower()
    or not re.fullmatch(r"[0-9a-f]{40}", sha)
    or not re.fullmatch(r"[A-Za-z0-9._/-]+", branch)
):
    raise SystemExit("Expected an open fork PR against dev or main with a safe branch name")

subprocess.run(
    ["git", "fetch", "--no-tags", "origin", f"refs/pull/{pr_number}/head"], check=True
)
fetched = subprocess.check_output(["git", "rev-parse", "FETCH_HEAD"], text=True).strip()
if fetched != sha:
    raise SystemExit("Pull request changed while preparing review")

destination = Path(".fork-sonar")
entries = subprocess.check_output(
    ["git", "ls-tree", "-rz", "--full-tree", sha, "--", "backend/src", "web/src"]
)
for entry in entries.split(b"\0"):
    if not entry:
        continue
    metadata, name = entry.split(b"\t", 1)
    mode, object_type, object_id = metadata.decode().split()
    if mode not in {"100644", "100755"} or object_type != "blob":
        raise SystemExit(f"Unsupported source entry: {name!r}")
    path = Path(os.fsdecode(name))
    if path.is_absolute() or ".." in path.parts:
        raise SystemExit("Unsafe source path")
    output = destination / path
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(subprocess.check_output(["git", "cat-file", "blob", object_id]))

with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
    output.write(f"sha={sha}\nbranch={branch}\nbase={base}\n")
