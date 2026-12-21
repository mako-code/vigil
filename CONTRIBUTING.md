# Contributing to Vigil

[Report a bug](https://github.com/mako-code/vigil/issues/new?template=bug.yml) ·
[Suggest a feature](https://github.com/mako-code/vigil/issues/new?template=feature.yml) ·
[Development guide](docs/site/prologue/contributing.md)

> [!IMPORTANT]
> If a bug could expose data or give someone unauthorized access, [report it privately](SECURITY.md).

## Start with the problem

For a bug, include the smallest set of steps that reproduces it, what you expected and what happened.
Find the version in **Settings → Core** or `GET /health`. Remove credentials and private details from logs and screenshots.

For a feature, open an issue before writing code. Describe the task, how you handle it today and where you get stuck.
A concrete example helps us decide whether to change an existing flow or add something new.

## Set up your checkout

Install Git, Node.js 26 or later, Docker and the [Go version the agent uses](agent/go.mod).
From the repository root, install the dependencies and build the agent.

```sh
npm ci
npm run agent:go
```

Development and tests use a dedicated Docker daemon. Start it once, bound to loopback.
Keep this privileged test daemon separate from the hosts you manage with Vigil.

```sh
docker run -d --privileged --name vigil-dev-dind \
  -p 127.0.0.1:23750:2375 -e DOCKER_TLS_CERTDIR= \
  docker:29-dind --tls=false
```

[Run Core and the web app](docs/site/prologue/contributing.md#running-it) ·
[Find your way around the repository](docs/site/prologue/contributing.md#the-layout)

## Check your change

| When | What to check |
| --- | --- |
| While editing | Run `npm run typecheck` and the [tests for the code you changed](docs/site/prologue/contributing.md#checks). Use erasable TypeScript syntax and include `.ts` in imports that Node runs directly. |
| Changing the UI | Add English and German messages together. Check both themes and [run the browser tests](docs/site/prologue/contributing.md#browser-checks). Leave the licensed files in `packages/web/src/etro/` to [the installer](scripts/etro.mjs). |
| Changing behavior | Update `docs/site/` in the same branch. Run `npm run docs:gen` for generated references and `npm run docs:check` to validate the docs. |
| After committing | Run `npm run ci` against your latest commit. It uses a clean checkout and excludes uncommitted edits. |

## Send a pull request

Keep each pull request focused on one change. Use small commits with a `type(scope): subject` title and a plain-English body.
Explain the effect on users, link the issue, list the checks you ran and include light and dark screenshots for interface changes.

See the [repository conventions](CLAUDE.md) and [code of conduct](CODE_OF_CONDUCT.md).
By contributing, you agree to license your contribution under the [MIT licence](LICENSE).
