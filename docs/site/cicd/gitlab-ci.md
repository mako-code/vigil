---
title: GitLab CI
---

# GitLab CI

The `vigil-cli` image holds Node and the Vigil CLI, and nothing else. A job that uses it runs `vigil` in its script; the job fails when the deploy fails.

```yaml
# .gitlab-ci.yml
stages: [build, staging, production]

build:
  stage: build
  image: docker:29
  services: [docker:29-dind]
  script:
    - docker login -u "$CI_REGISTRY_USER" -p "$CI_REGISTRY_PASSWORD" "$CI_REGISTRY"
    - docker build -t "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHA" .
    - docker push "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHA"
    - docker inspect --format '{{index .RepoDigests 0}}' "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHA" | sed 's/.*@/DIGEST=/' > build.env
  artifacts: { reports: { dotenv: build.env } }

staging:
  stage: staging
  image: ghcr.io/mako-code/vigil-cli:1.1.5
  environment: { name: staging, url: https://staging.api.example.com }
  variables: { VIGIL_URL: https://vigil.example.com }
  script:
    - vigil app deploy api-staging --image "$CI_REGISTRY_IMAGE@$DIGEST" --timeout 15m

production:
  stage: production
  image: ghcr.io/mako-code/vigil-cli:1.1.5
  environment: { name: production, url: https://api.example.com }
  when: manual
  variables: { VIGIL_URL: https://vigil.example.com }
  script:
    - vigil app promote api --from api-staging --timeout 15m
```

`VIGIL_API_KEY` and `VIGIL_API_SECRET` are CI/CD variables of the project (**Settings › CI/CD › Variables**), masked and protected, so only protected branches get them. Make the key with `vigil key make` as [CI/CD](./#the-cli-in-a-pipeline) shows: run-only, on these two apps, with an end date.

A protected environment with approvals (**Settings › CI/CD › Protected environments**) holds the production job until someone approves it; `when: manual` makes it wait for a click.

## The image

`vigil-cli` is built and signed with each Vigil release, next to `vigil-core` and `vigil-agent`, and comes from the same registry as they do. It has a shell and no entrypoint, so GitLab runs `script:` in it as it is, and it runs as the user `node`. Its version is the release's:

```sh
docker run --rm ghcr.io/mako-code/vigil-cli:1.1.5 vigil --version
```

Use the CLI of the release your Core runs, or a newer one.

## The job's result

The script's exit status is the deploy's: 0 succeeded, 1 failed, 2 still running when `--timeout` ended or held up by the vulnerability policy. With `--output json` the result is one JSON object on stdout, to keep as an artifact or read with `jq`:

```yaml
  script:
    - vigil app deploy api-staging --image "$CI_REGISTRY_IMAGE@$DIGEST" --output json > vigil.json
  artifacts: { paths: [vigil.json], when: always }
```

## Sign in with the job's identity

With a [CI trust rule](./ci-trust) for the project, the job needs no key in CI variables. Declare an ID token whose audience is Vigil's public URL, and sign in once:

```yaml
deploy:
  image: ghcr.io/mako-code/vigil-cli:1.1.5
  environment: production
  id_tokens:
    VIGIL_ID_TOKEN:
      aud: https://vigil.example.com
  script:
    - vigil login --oidc https://vigil.example.com
    - vigil app deploy api --image "$CI_REGISTRY_IMAGE@$DIGEST" --wait-approval 30m
```

In the rule, choose **GitLab CI**, give the project's path, and Vigil keeps its project id and namespace id. For a self-managed GitLab, give its address as the rule's **Issuer address**.

A new GitLab rule takes only jobs on [protected branches and tags](./ci-trust#protected-refs). Protect the branch you deploy from under **Settings › Repository › Protected branches**, or turn **Only protected branches and tags** off in the rule.

GitLab gives a job one token, and Vigil takes a token once. So sign in once with `vigil login --oidc` and let the following commands use the credential. It lasts 15 minutes and cannot be renewed inside the same job: a deploy that is still running then goes on in Vigil, and the command ends with status 2.

## Related

- [CI/CD](./)
- [Rollback and promote](./rollback-promote)
- [CLI reference](/reference/cli)
