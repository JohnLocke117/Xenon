"""Remove old, failed-only candidate package versions without touching releases."""

import datetime as dt
import json
import re
import urllib.parse
import urllib.request

from release import REPO, TOKEN, releases, workflow_run

owner, repository = REPO.split("/", 1)
base = "https://api.github.com"
headers = {
    "Authorization": f"Bearer {TOKEN}",
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
}


def request(path, method="GET"):
    req = urllib.request.Request(base + path, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as response:
        return json.load(response) if response.status != 204 else None


owner_data = request("/users/" + urllib.parse.quote(owner))
owner_path = (
    ("orgs" if owner_data["type"] == "Organization" else "users")
    + "/"
    + urllib.parse.quote(owner)
)
reserved = {item.get("target_commitish") for item in releases()}
cutoff = dt.datetime.now(dt.UTC) - dt.timedelta(days=30)

for component in ("backend", "web"):
    package = urllib.parse.quote(f"{repository.lower()}-{component}", safe="")
    endpoint = f"/{owner_path}/packages/container/{package}/versions"
    page = 1
    all_versions = []
    while True:
        versions = request(f"{endpoint}?per_page=100&page={page}")
        all_versions.extend(versions)
        if len(versions) < 100:
            break
        page += 1
    for version in all_versions:
        tags = version["metadata"]["container"]["tags"]
        updated = dt.datetime.fromisoformat(
            version["updated_at"].replace("Z", "+00:00")
        )
        if (
            not tags
            or updated >= cutoff
            or not all(re.fullmatch(r"sha-[0-9a-f]{40}", tag) for tag in tags)
        ):
            continue
        shas = [tag[4:] for tag in tags]
        if any(sha in reserved for sha in shas):
            continue
        safe = True
        for sha in shas:
            runs = [workflow_run(name, sha) for name in ("backend", "web")]
            if any(run is None or run["status"] != "completed" for run in runs):
                safe = False
                break
            if all(run["conclusion"] == "success" for run in runs):
                safe = False
                break
        if safe:
            request(f"{endpoint}/{version['id']}", method="DELETE")
            print(f"Deleted failed candidate version {version['id']} from {component}")
