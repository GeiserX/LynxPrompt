# Releasing LynxPrompt

This document describes the release process for LynxPrompt.

## Versioning

LynxPrompt uses [Semantic Versioning](https://semver.org/):

- **MAJOR** (x.0.0): Breaking changes, major features
- **MINOR** (0.x.0): New features, backward compatible
- **PATCH** (0.0.x): Bug fixes, security patches

The app and the CLI share one version and ship together: one tag `vX.Y.Z`, one GitHub release "LynxPrompt vX.Y.Z" (marked Latest), the image `drumsergio/lynxprompt:X.Y.Z` and `lynxprompt@X.Y.Z` on npm. Before 3.0.0, the first joined version, the two had their own versions and `app-v*` / `cli-v*` tags and releases; those stay as they are.

`.github/scripts/release-version.sh` picks the version: the highest of the root `package.json`, `cli/package.json` and the last release (the highest `v*`, `app-v*` or `cli-v*` tag) plus one patch. The release bumps both `package.json` files only in its own tagged commit, so on `main` they lag behind the tags; raise them in a pull request only to pick a minor or major version.

## Release Process

### What gets released

Every push to `main` runs `release.yml`, which runs the CI suite and the CLI build and public tests (this is `main`'s CI), except a push that only touches `docs/**`, `zensical.toml`, `charts/**` or root Markdown files. A push never releases. Releases are manual: when `main` holds what you want to ship, run the Release workflow by hand (see below). Every release ships the app and the CLI together.

One release runs at a time and none is cancelled. Pushes, dry runs and real releases queue in separate groups, so a merge landing while a release waits does not replace it.

### 1. Write the notes, then merge

`release.yml` creates the tag, the GitHub release and every package. Never create a tag by hand, never run `npm publish`, and never build or push the image yourself.

Write the `## [X.Y.Z] - YYYY-MM-DD` section of `CHANGELOG.md` for the version the release will get, with an "Upgrade notes" part when operators must act. The release publishes it as its notes; without one they list the commits since the last release. Merge the pull request once CI is green.

Then release by hand. `bump` is `patch` by default; use `minor` or `major` for a bigger step (or raise both `package.json` files in a pull request):

```bash
gh workflow run release.yml -R GeiserX/LynxPrompt -f bump=patch
gh workflow run release.yml -R GeiserX/LynxPrompt --ref <branch> -f dry_run=true   # computes and tests everything, publishes nothing
```

A manual run always releases. A real release runs only from `main`; on any other branch only `dry_run` is allowed. The branch `v5` can also make a prerelease, as below.

To try the whole way out first, add `-f prerelease=true`:

```bash
gh workflow run release.yml -R GeiserX/LynxPrompt -f bump=major -f prerelease=true   # with --ref v5 before v5 is merged
```

This releases `X.Y.Z-rc.1`, and the next try is `-rc.2`. Nobody gets it without naming it: the GitHub release is a prerelease, npm has it under `next`, and the image has only its own tag. Homebrew, Chocolatey, the Snap Store, the AUR, the Helm chart, the self-host pins and the production check are left out. Its notes are the `## [X.Y.Z]` section, so write that first. The publishes run the workflow files of `main`, also for a prerelease of `v5`. When a prerelease fails halfway, do not start it again: release the next number.

### 2. What the release triggers

1. `release.yml` tags `vX.Y.Z`, creates the release and dispatches `release-published`.
2. `docker-publish.yml` builds the image from the tag for amd64 and arm64, pushes it to Docker Hub without a tag, checks it and signs it with cosign. Only then the image gets its tag, `drumsergio/lynxprompt:X.Y.Z`. It then starts the production check and `selfhost-pins.yml`, which opens the PR that moves the self-host compose file and the Helm chart to the new image.
3. `release-chart.yml` publishes the Helm chart when a change to it is on `main`, but only after its own lint and tests, and once the image that it names is on Docker Hub. It looks again after every image.
4. `publish-cli.yml` publishes npm, the standalone binaries (attached to the same release), Homebrew, Chocolatey, the Snap Store (`snap.yml`) and the AUR (`aur.yml`). The Snap and AUR jobs build, install and run the package first, and fail the run when their secret is missing or rejected.

### 3. The order for a new major version

The other parts wait for each other. Release them in this order:

1. **npm and the image.** One release starts both.
2. **The Helm chart.** It follows the image by itself.
3. **Production.** Move it as soon as npm and the image are there, because the new CLI needs the new server.
4. **[lynxprompt-action](https://github.com/GeiserX/lynxprompt-action).** It holds the npm package, so install the released version there first. Then tag it by hand.
5. **[lynxprompt-vscode](https://github.com/GeiserX/lynxprompt-vscode).** It is built from the npm package. A merge to its `main` publishes at once, so merge only when production runs the new version.

For 5.0.0, the last release of [lynxprompt-mcp](https://github.com/GeiserX/lynxprompt-mcp) comes at the end. It sends people to `npx -y lynxprompt mcp`, so npm has to serve 5.0.0 as `latest`.

### 4. Check it

```bash
gh run list -R GeiserX/LynxPrompt -w "Release" --limit 3
gh release list -R GeiserX/LynxPrompt --limit 5
gh run list -R GeiserX/LynxPrompt -w "Docker Publish" --limit 3
gh run list -R GeiserX/LynxPrompt -w "Publish CLI" --limit 3
```

If a publish did not start or failed, run it by hand for the released version:

- `gh workflow run "Docker Publish" -R GeiserX/LynxPrompt -f version=X.Y.Z` builds the image only when `drumsergio/lynxprompt:X.Y.Z` does not exist yet. Release tags are immutable, so it refuses a version already on Docker Hub.
- `gh workflow run "Publish CLI" -R GeiserX/LynxPrompt -f version=X.Y.Z -f platforms=all` skips npm when the version is already there. With no version it takes the newest release. Homebrew, the AUR and Snap stable only move for the newest release, so publishing an older one never downgrades them.

### 5. Deploy

Production runs the image pinned by tag and digest in the GitOps repo's `docker-compose.yml`, and a webhook redeploys the stack on every push to that repo.

- **A minor or a patch** goes to production by itself. Renovate opens the pin bump and merges it, with no waiting day.
- **A major** never goes by itself. Renovate opens the bump, and a person merges it after a backup of the databases.
- **A release of version 5 with a migration** needs a person too, also when it is a minor or a patch. The server does not start before the command `migrate` has run. So stop Renovate for this image before you release it. After the release, stop the running server, back up, run `migrate` with the new image, and then move the pin. When `migrate` fails, keep the server stopped until you know why.
- **By hand.** Set the pin yourself to `drumsergio/lynxprompt:X.Y.Z@sha256:<digest>` (digest from `docker buildx imagetools inspect drumsergio/lynxprompt:X.Y.Z --format '{{.Manifest.Digest}}'`), commit and push. Changing only the tag deploys nothing new, because Docker resolves the image by digest.

The "Verify Production Deployment" workflow starts after the image and polls `/api/health` for the new version. It fails after 20 minutes without it: look whether the bump is merged and the stack redeployed. When production runs another major, it does not wait. It says that a major is deployed by hand, and ends green. A prerelease does not start it. After you deployed a major, check it with a run of your own, which does wait:

```bash
git fetch origin tag vX.0.0
gh workflow run deploy-production.yml -R GeiserX/LynxPrompt -f version=X.0.0 -f revision=$(git rev-list -n 1 vX.0.0)
```

## Hotfix Process

A hotfix is a normal pull request into `main` with the fix. Merge it, then run the Release workflow by hand.

## Rollback Process

If a release has issues:

### Quick Rollback (Docker)

Set the pin back to the tag and digest of the release before, commit and push. The webhook redeploys the stack.

- **Inside version 5.** The server never changes tables. The command `migrate` does, and it only goes forward. A server that finds tables of a newer release does not know them. So when the release that you leave had a migration, restore the database backup taken before the upgrade, then pin the older image. Take that backup before every `migrate`. The release notes' "Upgrade notes" say when a release has one.
- **From 5 to 4.x.** Version 5 has a database of its own, and the four databases of 4.x are as they were. Stop version 5 and start 4.x again. What people saved in version 5 stays there.
- **Inside 4.x.** The images of 4.x migrate at their start. A release whose migrations drop columns cannot be rolled back by the image tag: 3.0.0 drops the plan columns and 3.2.0 drops the device-tracking columns of `Session`. Restore the database backup taken before the upgrade first.

### Git Rollback

Revert the faulty commit in a pull request and merge it; the release that follows is the next patch version.

## Environment Configuration

### GitHub Secrets Required for CI/CD

| Secret | Used by |
|--------|---------|
| `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` | Image publish and the Docker Hub description |
| `HOMEBREW_TAP_TOKEN`, `CHOCOLATEY_API_KEY`, `SNAPCRAFT_STORE_CREDENTIALS`, `AUR_SSH_PRIVATE_KEY` | CLI package channels (the Snap and AUR jobs print how to create theirs when it is missing) |
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | Signing and notarizing the macOS CLI binaries |

### GitHub Environments

- **production**: lynxprompt.com, used by the "Verify Production Deployment" workflow (no approval rule)
- **development**: the server the `DEV_URL` repository variable names, deployed on every push to `develop`. There is none today: with `DEV_URL` unset, the development deploy and the integration smoke tests are skipped

## Pre-Release Checklist

- [ ] All tests pass
- [ ] Build succeeds
- [ ] Database migrations applied (if any)
- [ ] CHANGELOG updated
- [ ] Documentation updated (if needed)
- [ ] Security review (for security-related changes)

## Release Notes

Release notes should include:

1. **New Features** - What's new
2. **Bug Fixes** - What was fixed
3. **Breaking Changes** - Migration steps if needed
4. **Security** - Security-related changes
5. **Dependencies** - Notable dependency updates

---

*Last updated: December 2026*
