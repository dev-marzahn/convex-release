# Contributing

Bug reports, fixes and pull requests are welcome. For a larger change, open an issue first so we can agree on the approach before you write it.

By sending a pull request, you agree to license your contribution under the [MPL-2.0](LICENSE), the license of this repository.

## Setup

You need [Bun](https://bun.sh) 1.4, Node 22.18 or later and, for the end-to-end tests, Docker.

```sh
bun install
bun run ready   # build, then lint, format check and type check, then unit tests
```

The repo uses [Vite+](https://viteplus.dev): `vp check` runs Oxfmt, Oxlint and the TypeScript 7 type check, and `vp check --fix` formats.

## Repository

| Path                      | Contents                                                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/convex-release` | The npm package: the CLI, the libraries the generated migrations and seeds files import, and the release images' entrypoint.                                    |
| `images/`                 | The Dockerfile for the release images and the build step they run in an app's build.                                                                            |
| `examples/basic`          | An app with three migrations and two seeds.                                                                                                                     |
| `e2e/`                    | Fixture apps v1 to v5, a fixture library with a predeploy check, a hook script, and the script that builds them from the images and upgrades them on real data. |

## End-to-end tests

```sh
bun run e2e                 # all scenarios, a few minutes
bun run e2e steps oneshot   # only the named scenarios
```

The script builds the package and the base images, builds the fixture apps from them, and upgrades v1 through v4 on one volume. It uses v5 for the predeploy check scenarios, and as the fix release in the crash-loop scenario. The hook scenarios mount `e2e/hooks.mjs` into the containers; the backup scenarios keep their backups on a Docker volume.

The images' start-up sequence lives in `src/image/apply.ts`, with the steps injected, so its unit tests cover the order and both modes without Docker. `src/image/entrypoint.ts` implements those steps as HTTP calls to the backend, which only the end-to-end tests cover.

## Pull requests

- Run `bun run ready` before you push. Run `bun run e2e` too if you touched `images/`, `src/image/`, `src/predeploy*.ts` or the deploy steps: CI runs it only in the [nightly](#checks-and-nightlies), after the merge.
- Add a test for a bug fix or a new option.
- Add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md) for a change users will notice.
- If you change how a command behaves, update [README.md](README.md) in the same pull request. It's the only README: packing the package copies it, and `LICENSE`, into `packages/convex-release`.

## Checks and nightlies

The workflows in `.github/workflows` call the [shared workflows](https://github.com/dev-marzahn/conventions/blob/107.4.0/docs/workflows.md) of dev-marzahn/conventions.

A pull request needs two checks to merge:

- **`check / Run fastCheck`** builds the package, then runs the unit tests, `vp check`, and `convex-release verify` on `examples/basic`, which fails if a shipped migration of the example was removed or renumbered. It runs again in the merge queue and on `main`. A failed test that your change can't reach can count as flaky: it then gets an issue labelled `flaky-test` and doesn't fail the check. Two exceptions: on a pull request from a fork, where GitHub limits the token to reading, any failed test fails the check, and a failure in `readme.test.ts` or `bundle.test.ts` never counts as flaky. [Flaky tests](https://github.com/dev-marzahn/conventions/blob/107.4.0/docs/workflows.md#flaky-tests) has the rules.
- **`pr-size / Count changed lines`** fails above 1,500 changed lines, not counting tests and lockfiles. Split a larger pull request. For a mechanical change, such as a rename, a maintainer can add the label `oversize`; say why in the description.

Two workflows run every night on `main`. A maintainer can also start either by hand in the **Actions** tab:

- **[Nightly](.github/workflows/nightly.yml)** runs all end-to-end tests, unless a nightly has already passed on the commit. If they pass, it builds the four images for amd64 and arm64, replaces the GitHub prerelease `nightly`, moves the image tags `nightly` and `nightly-runtime`, and publishes the package to npm under the tag `next`, as `100.3.1-nightly.5` for the fifth commit after 100.3.0.
- **[Drift](.github/workflows/drift.yml)** fails when the version of the shared workflows used here has been out of date for more than 7 days. Renovate opens the pull request that updates it.

## Backend version

The images pin a Convex backend build in `images/Dockerfile`. To move to a newer one, change `BACKEND_IMAGE`, update the tag in README.md (a unit test checks they match), and run `bun run e2e`.

## Releasing

A release is a nightly that passed, published under a version of its own. No commit goes in before it. Maintainers release from `main`:

1. Pick the version by [Epoch SemVer](https://antfu.me/posts/epoch-semver): `{EPOCH * 100 + MAJOR}.MINOR.PATCH`, starting at `100.0.0`. Bump the first number by one for a breaking change, and to the next hundred for a new epoch. It can't have a suffix such as `-rc.1`.
2. Pick the nightly: the notes of the [GitHub prerelease `nightly`](https://github.com/dev-marzahn/convex-release/releases/tag/nightly) start with its commit. To release commits merged since, start the Nightly workflow by hand on `main`. Either way, the nightly's whole run must have passed, its `npm` job included.
3. In the **Actions** tab, open **Release**, choose **Run workflow** on `main`, and enter the version and the nightly's commit. Without a commit, it takes the current nightly. Or from a checkout:

   ```sh
   gh workflow run release.yml -f version=<version> -f nightly=<commit>
   ```

   The [release workflow](.github/workflows/release.yml) checks that a nightly passed on the commit and that the version is higher than the last release's. Then it:
   - puts the version on the nightly's four images, without building them again
   - builds the package from the nightly's commit with the new version
   - writes the release notes from the commit messages

   If it stops with an error, here or after the review, look its message up in [When a promotion is refused](https://github.com/dev-marzahn/conventions/blob/107.4.0/docs/workflows.md#when-a-promotion-is-refused).

4. The run now waits for a review in the GitHub environment `release`. Of the new version, only the images are public so far, and only under their digests: there is no tag, no GitHub release and nothing on npm. A required reviewer of `release` opens the run, reads the notes in its summary under **Prepare the release**, chooses **Review deployments**, selects `release`, and then chooses **Approve and deploy**. **Reject** stops the release; [When a release is rejected or expires](https://github.com/dev-marzahn/conventions/blob/107.4.0/docs/workflows.md#when-a-release-is-rejected-or-expires) says how to start it again.

   After the approval, the run:
   - tags the commit `v<version>` and publishes the GitHub release
   - moves the [image tags](README.md#image-tags)
   - stages the package on npm

5. When the run has finished, a maintainer of the npm package approves the staged version with 2FA under **Staged Packages** on [npmjs.com](https://www.npmjs.com), or with `npm stage approve <id>`. This is a second approval, separate from the review on GitHub, and the package goes live with it. The GitHub release and the image tags are public before that, so approve it soon.
6. After the release, open a pull request that:
   - sets `version` in `packages/convex-release/package.json` to the released version, and updates `bun.lock` with `bun install`
   - sets the version in README.md's image tags to it, only where it follows `convex-release:` or `convex-release-oneshot:` (a unit test checks that these match `package.json`). Other mentions of a version, such as the release `runtime` stays on, don't change.
   - moves the changelog entries that the release contains from "Unreleased" to a heading with the version and its date

The release itself reads none of these: the workflow sets the package's version when it builds. The README on npm comes from the nightly's commit, so it shows the image tags of the release before.

The shared workflows' docs have more on [promoting a nightly](https://github.com/dev-marzahn/conventions/blob/107.4.0/docs/workflows.md#promoting-a-nightly), [npm packages](https://github.com/dev-marzahn/conventions/blob/107.4.0/docs/workflows.md#releasing-an-npm-package) and [Docker images](https://github.com/dev-marzahn/conventions/blob/107.4.0/docs/workflows.md#docker-images).
