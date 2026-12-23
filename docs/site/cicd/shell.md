---
title: Any shell
---

# Any shell

Any pipeline, cron job or script with Node 20 or later can deploy with the CLI as one file. Each release carries it as `vigil-<version>.mjs`, signed with the project's key (`vigil-<version>.mjs.sigstore.json`; `cosign.pub` is in the repository) and with its SHA-256 beside it. Download the three files, check the signature, then install it:

```sh
curl -fLO https://github.com/mako-code/vigil/releases/download/v1.1.5/vigil-1.1.5.mjs
curl -fLO https://github.com/mako-code/vigil/releases/download/v1.1.5/vigil-1.1.5.mjs.sigstore.json
curl -fLO https://raw.githubusercontent.com/mako-code/vigil/v1.1.5/cosign.pub
cosign verify-blob --key cosign.pub --insecure-ignore-tlog=true \
  --bundle vigil-1.1.5.mjs.sigstore.json vigil-1.1.5.mjs
install -m 0755 vigil-1.1.5.mjs /usr/local/bin/vigil
vigil --version
```

## A scoped, expiring key

A person makes the pipeline's key once: it reaches only what the pipeline deploys, may only view and operate, and ends.

```sh
vigil key make ci-api --access operate --resources App:api --expires 90d
```

The secret is printed once. Keep both in the pipeline's secret store, and give them to the CLI in the environment, never on the command line (other people on the machine can read a command line):

```sh
export VIGIL_URL=https://vigil.example.com
export VIGIL_API_KEY=K-…
export VIGIL_API_SECRET=…        # from the secret store
vigil app deploy api --image ghcr.io/acme/api:1.4.3 --timeout 10m
```

A run-only key may name an image app's image when the app takes CI deploys; see [Who may choose an image](./#who-may-choose-an-image).

## Waiting and the exit status

```sh
if vigil app deploy api --image ghcr.io/acme/api:1.4.3 --timeout 10m; then
  echo deployed
else
  case $? in
    2) echo "still running or held up: look at the run in Vigil" ;;
    *) echo "the deploy failed"; exit 1 ;;
  esac
fi
```

`--output json` gives the result to a script:

```sh
vigil app deploy api --image ghcr.io/acme/api:1.4.3 --output json 2>deploy.log | jq -r '.status, .url'
```

`--no-wait` only starts it and prints the run's id; the run's page follows it from there, and `vigil activity` lists it.

## Without Node

A pipeline that cannot run the CLI can send [a signed request](/deploying/webhooks#from-ci) with `curl` and `openssl`. It starts the deploy and answers 202 with the run's id, without waiting for the result.

## Related

- [CI/CD](./)
- [API keys and service users](/security/api-keys)
- [CLI reference](/reference/cli)
