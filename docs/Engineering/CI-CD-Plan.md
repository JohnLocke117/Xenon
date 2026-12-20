# CI/CD plan

## Goal and current state

Build and verify Xenon on pull requests targeting `dev` or `main` and on pushes to `main`. Publish a matched backend and web image pair from a passing `main` commit, create a versioned GitHub release, and promote its digests to the LAN K3s cluster through the Deployments repository and Argo CD.

The backend and web workflows run their respective checks and scan images; trusted pushes to `main` also publish candidate images and record their digests. The release workflow coordinates passing `main` runs and promotes the latest published release. The full flow still needs an end-to-end verification with a deliberate application change.

## Development and deployment flow

Halo has one Xenon environment. It runs the latest promoted release while feature work continues on `dev`:

1. Develop on a feature branch and open a pull request targeting `dev`. Backend and web CI run for the PR, including image builds and tests, but do not publish images.
2. Merge the PR into `dev` after checks pass. A push to `dev` does not trigger another component CI run, publish images, create a release, or deploy the change.
3. When ready to release, open a PR from `dev` to `main`. Component CI runs for the PR without publishing images.
4. Merge to `main`. Backend and web CI run again on the merged commit. If their required checks pass, each publishes its tested candidate image to GHCR; the release workflow verifies the matching pair, tags the images and publishes a GitHub release.
5. The promotion job authenticates with the GitHub App and updates both image digests together in the Deployments repository's `main` branch. Argo CD tracks that branch and automatically syncs the resulting Xenon configuration to Halo.

The cluster uses immutable image digests, not a mutable image tag. Merging to `dev` does not update the single deployed environment. Pull requests targeting branches other than `dev` or `main` and feature-branch pushes do not trigger the component workflows. Manual workflow dispatch remains available for diagnostics and release recovery.

## Agreed decisions

- Xenon is open source. Use SonarQube Cloud and public GHCR images.
- Maintain component-specific backend and web CI. Use `web` for the component name, workflow, image and paths.
- A release from `main` requires all required checks to pass.
- Build release images for `linux/amd64`, matching the K3s node. Verify local builds on the ARM64 Mac separately.
- Use a separate release workflow that coordinates backend and web CI. Publish one Xenon version and one GitHub release for the image pair, starting at `0.1.0` after checking remote tags and releases.
- Release every passing merge to `main`, including documentation changes, with at least a patch increment. Squash-merge PRs using Conventional Commit titles; use `!` to mark a breaking change.
- While pre-1.0, increment minor for features and breaking changes, and patch for fixes and other changes. Record breaking changes in release notes. Move to `1.0.0` deliberately when the public API is stable; thereafter increment major for breaking changes.
- Keep all successful release images initially. Clean up temporary candidate images separately while preserving released, deployed and rollback digests. Define candidate cleanup timing during implementation.
- Scan images with Trivy, report all severities and block releases on CRITICAL vulnerabilities initially. Review the first results before considering a HIGH threshold.
- For fork PRs, run lint, Gitleaks, tests, image builds and Trivy without repository secrets. A maintainer runs the trusted Sonar review against the exact fork commit before merge. Run the full Sonar quality gate again on `main` before release.
- Require backend and web CI and a maintainer-approved fork PR check that passes only after trusted Sonar analysis succeeds for the exact PR head commit. Repeat that check after any new commit. Require both Sonar gates again on `main` before release.
- Process releases in `main` commit order. Wait for both component workflows for each commit, release passing commits in order, and skip failed commits once their checks finish. Serialize version calculation and release creation to prevent version collisions.
- Use the Git release tag as the authoritative release version. Supply that version to the running application through deployment configuration, with `dev` as the local development value.

- Run CI on GitHub-hosted x64 runners. Require Sonar quality gates for trusted `main` and same-repository PRs.

## Workflow design

Use three workflow files. Backend and web remain independently visible in GitHub Actions. The release workflow coordinates the outputs of both.

### Backend CI

Trigger on pull requests targeting `dev` or `main` and every push to `main`. Support manual dispatch for diagnosis.

```mermaid
flowchart TD
    A[PR or main push] --> B[Checkout]
    B --> C[Gitleaks]
    B --> D[Ruff and mypy]
    C --> E[Backend unit tests and Compose integration]
    D --> E
    E --> F[Sonar gate for trusted runs; skip on fork]
    F --> G[Build linux/amd64 backend image]
    G --> H[Trivy and image smoke test]
    H --> I{Main push?}
    I -->|Yes| J[Push candidate to GHCR and record digest]
    I -->|No| K[Complete PR checks]
```

1. Check out the relevant commit and run repository-wide Gitleaks. Run Ruff lint and formatting and mypy in parallel where practical.
2. Run backend unit tests. Preserve the Compose authentication integration suite and its cleanup. Run it on PRs and on `main`, including changes to shared configuration and infrastructure.
3. Analyze backend code with SonarQube Cloud and wait for the quality gate. Provide coverage when a meaningful coverage report is available.
4. Build the backend image for `linux/amd64`, scan the built image with Trivy and perform a container smoke test. The Compose suite currently builds its own images, so ensure integration verification uses the candidate images or explicitly add a test using them.
5. On `main` only, publish the scanned image to GHCR under a commit-SHA candidate tag and record the immutable digest, commit SHA and workflow run ID as outputs accessible to the release workflow.

### Web CI

Trigger on pull requests targeting `dev` or `main` and every push to `main`. Support manual dispatch for diagnosis.

```mermaid
flowchart TD
    A[PR or main push] --> B[ESLint, Prettier and TypeScript]
    B --> C[Web tests when available]
    C --> D[Sonar gate for trusted runs; skip on fork]
    D --> E[Build linux/amd64 web image]
    E --> F[Trivy and image smoke test]
    F --> G{Main push?}
    G -->|Yes| H[Push candidate to GHCR and record digest]
    G -->|No| I[Complete PR checks]
```

1. Run ESLint, Prettier, TypeScript checks and web tests with coverage.
2. Analyze web code with SonarQube Cloud and wait for the quality gate. Provide coverage when a meaningful coverage report is available.
3. Build the web image for `linux/amd64`, scan the built image with Trivy and perform a container smoke test.
4. On `main` only, publish the scanned image to GHCR under a commit-SHA candidate tag and record the immutable digest, commit SHA and workflow run ID as outputs accessible to the release workflow.

PR workflows do not publish images. Fork PRs run the remaining checks without secrets; the maintainer-approved Sonar check is a separate merge requirement. Keep the image built, scanned, tested and pushed as the same artifact, and verify the resulting registry digest. Use immutable commit-SHA candidate tags so parallel runs cannot overwrite each other. Candidate images are publicly accessible once pushed; they become a Xenon release only when the coordinator publishes the matched pair.

### Release workflow

Trigger on completion of either component workflow and support manual retry of the `main` release backlog. GitHub's `workflow_run` event fires for one workflow at a time, so the release workflow queries both workflows and verifies successful completed runs for the **same exact commit SHA**, repository and `main` push event. If the counterpart is still running, it exits without releasing; its completion triggers another evaluation. A missing, failed or cancelled counterpart blocks release for that commit. Manual retry applies the same checks.

```mermaid
flowchart TD
    A[Backend or web workflow completes] --> B[Acquire release lock]
    B --> C[Re-evaluate unreleased main commits in order]
    C --> D{Both workflows complete for commit?}
    D -->|Waiting or missing| E[Wait for completion or investigate missing run]
    D -->|Both complete| F{Both passed for same SHA?}
    F -->|No| G[Skip failed commit]
    G --> C
    F -->|Yes| H[Verify candidate image digests]
    H --> I[Calculate shared version]
    I --> J[Tag both digests with version]
    J --> K[Create Git tag and GitHub release]
    K --> L[Record image pair and digests]
    L --> C
    L --> M[Promote digests to Deployments main]
    M --> N[Argo CD syncs Xenon]
```

Every completion re-evaluates the unreleased `main` backlog in commit order. This lets a later commit proceed when an earlier commit finishes, including when the earlier commit fails. A missing run requires investigation or a retry before later releases proceed. Release retries must resume partial work without changing the assigned version or digests.

1. Identify trusted backend and web runs for the commit, verify their conclusions and retrieve their recorded digests. Verify each digest exists in the expected GHCR package and corresponds to that run and commit.
2. Serialize release creation. Under the lock, recheck existing releases and the `main` history, and calculate the next version from the last successful release and unreleased commit range. A rerun for an already released SHA must reuse its release and digests.
3. Apply the same immutable version tag to each recorded image digest without rebuilding. Verify both tags resolve to the expected digests.
4. Create the Git tag on the tested commit and publish one GitHub release with release notes, both image names and digests. Treat the release as complete only after both images and the release record exist. On partial failure, retry safely with the same version and digests.
5. After release completion, promote both digests together to Deployments `main`. Argo CD detects the change and syncs Xenon. Promotion can be retried independently of release publication.

The release workflow is privileged. Accept only outputs from trusted `main` push runs, never execute downloaded build artifacts as scripts, and grant minimal permissions. Do not promote a stale run over a newer deployed commit. Enforce and test the agreed ordering policy for overlapping commits before enabling automatic deployment. `workflow_run` is emitted separately for each completed workflow and can access write permissions, so verify run identity before using artifacts. [GitHub workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) · [Cross-run artifacts](https://docs.github.com/en/actions/tutorials/store-and-share-data)

## Version source and release mechanics

Git release tags are the source of release versions. Do not create a version-bump commit after testing, since it would make the release point at untested source. Record the version and revision with the released image digests. Supply the release version to the running application through deployment configuration, and use `dev` for local development. Reconcile the existing backend `0.0.0`, web `0.1.0` and application `0.1.0` values during implementation.

Fetch full history and tags for version calculation. Map squash-merged Conventional Commit titles to change types and apply the highest increment in an unreleased commit range. Check whether the initial release tag is available and define what happens if a version tag or image tag already exists. Never overwrite a version tag with a different digest. Use explicit recovery for partial publication and preserve older released digests needed for rollback.

## GitHub and SonarQube setup

- Connect the Xenon repository to SonarQube Cloud. Configure backend and web analysis scopes, project keys, quality gates and a GitHub Actions secret. Confirm the account's monorepo and PR-analysis features. [SonarQube Cloud GitHub integration](https://docs.sonarsource.com/sonarqube-cloud/discovering-sonarcloud/integration-with-devops-platforms/github)
- Set the repository secret `SONAR_TOKEN` and repository variables `SONAR_ORGANIZATION`, `SONAR_BACKEND_PROJECT_KEY` and `SONAR_WEB_PROJECT_KEY` to the values from SonarQube Cloud before enabling the new checks.
- Configure the workflows with read-only permissions by default. Grant `packages: write` only to trusted publishing jobs and `contents: write` only to the release job. Allow release coordination to read Actions runs and artifacts. Verify package permissions and set both GHCR packages public. [Publishing to GHCR](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images)
- Configure branch protection or rulesets for backend and web CI and the approved Sonar check. Bind fork PR approval to the exact PR head SHA and require a fresh trusted Sonar result when it changes, without exposing secrets to untrusted code.
- Pin third-party actions to reviewed commit SHAs. Configure Gitleaks for the repository and confirm any action-specific license requirements.
- Store image and test artifacts only as long as needed for retries and investigation. Record Trivy reports and define a reviewed exception process.

## Operating the workflows

- For a fork PR, a maintainer runs **Backend CI** using workflow dispatch on `main`, setting `fork_pr` to the PR number. The workflow copies only regular source files from the exact fork head for both Sonar analyses, then sets `fork-sonar-review` on that head SHA. A new push requires another review. Same-repository PRs receive a passing `fork-sonar-review` status and use their component Sonar jobs.
- Require the `Backend checks`, `Authentication integration`, `Backend Sonar`, `Backend image`, `Web checks`, `Web Sonar`, `Web image` and `fork-sonar-review` checks in branch protection. Confirm check names appear after the first PR run and test the required checks for both same-repository and fork PRs.
- The release workflow can be dispatched on `main` to re-evaluate the backlog after a transient failure. Draft releases reserve versions during promotion. A retry verifies the reserved SHA and digests before completing the same release.
- The weekly cleanup deletes package versions older than 30 days only when every tag is a `sha-` candidate, all associated component runs are complete and at least one failed, and no release reserves the commit. Versions with release tags are retained. Grant the repository Actions access to administer both GHCR packages and validate cleanup against disposable candidates first. GHCR deletes the entire package version, including all its tags.
- Successful release images retain their candidate tags because GHCR package-version deletion also removes the release tag. A rerun that builds different image contents for an existing commit-SHA candidate stops instead of replacing that tag.
- The promotion job uses `DEPLOYMENTS_APP_ID` and `DEPLOYMENTS_APP_PRIVATE_KEY` to authenticate a GitHub App with access to the Deployments repository. Argo CD tracks Deployments `main` with automated sync and self-healing; automated pruning is disabled. If promotion fails after publication, resolve the cause and manually dispatch the Release workflow on `main` to retry.

## Implementation and verification checkpoints

1. Configure SonarQube Cloud, repository permissions and branch rules. Verify a trusted PR receives both quality-gate results and fork PRs follow the selected policy.
2. Refactor the existing backend, web and authentication workflows into the two component workflows. Verify all existing lint, build, unit and integration checks still run on PRs and `main`.
3. Add AMD64 image builds, image scanning and smoke tests. Verify each scanner failure stops publication and the published candidate digest matches the scanned image.
4. Add the release coordinator and version calculation. Exercise success, failed and missing counterparts, out-of-order completion, duplicate triggers, reruns and partial publishing. Verify two versioned images and one release reference the same tested commit.
5. Confirm public image pulls from an AMD64 environment. Build and smoke-test ARM64 images locally on the Mac. Test image-pair rollback after the K3s deployment exists.
6. Verify the GitOps digest update and Argo CD rollout end to end with a deliberate application change. Verify an older run cannot replace a newer deployment.

## Implementation details to verify

- Confirm the repository's GitHub and SonarQube plans support the required checks and monorepo analysis.
- Verify draft-release recovery and candidate cleanup with disposable artifacts before relying on automatic releases.
