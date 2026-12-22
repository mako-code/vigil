---
title: A private release channel
---

# A private release channel

Core reads new versions of Vigil from a registry: `ghcr.io/mako-code` unless you say otherwise. You can run a registry of your own on the machine where Vigil runs, put versions you build from a checkout into it, signed with a key of your own, and have Core upgrade itself and its agents from them. Core then reads that channel, checks each image's signature against your key and upgrades exactly as it would from the public one, and nothing leaves the machine. This is how you run your own changes to Vigil, or try a version before you roll it out.

You need a checkout of Vigil, Node 26, Go, Docker with buildx, and [cosign](https://docs.sigstore.dev/cosign/) 3.

## 1. Make a signing key

Make a key pair once, in a folder only you can read:

```sh
mkdir -p ~/.vigil-release/cosign && chmod 700 ~/.vigil-release/cosign && cd ~/.vigil-release/cosign
cosign generate-key-pair                   # asks for a password; writes cosign.key and cosign.pub
printf '%s' 'the password you chose' > cosign.password && chmod 600 cosign.key cosign.password
```

`cosign.key` signs your images; `cosign.pub` is the half Core checks them against. Keep the key and its password out of any repository. Other places for them: `VIGIL_COSIGN_DIR` (a folder holding both), or `VIGIL_COSIGN_KEY` and `VIGIL_COSIGN_PASSWORD_FILE`.

## 2. Start the registry

```sh
npm run registry:local -- start
```

This starts `vigil-registry`, a plain registry on your Docker:

- published on `127.0.0.1:5000` only, so nothing outside the machine can reach it;
- its images in the volume `vigil-registry-data`, so they survive the container and the machine restarting (`--restart unless-stopped`);
- plain http and no login, which is why it stays on loopback.

Running it again does nothing while it runs. `npm run registry:local -- stop` stops it and keeps its images. `VIGIL_REGISTRY_PORT` and `VIGIL_REGISTRY_NAME` choose another port or name.

## 3. Find its address

The registry has two names, and Vigil needs both:

| Who | Address | Why |
|---|---|---|
| Your Docker, when it pulls or pushes | `localhost:5000` | Docker allows plain http to `127.0.0.0/8` without any setting. |
| Core, in a container on that Docker | the registry's name as containers see it | `localhost` inside Core's container is Core itself. |

`status` tries the names a container can use, from a throwaway container, and tells you which one Core can read. This is what it prints with Docker Desktop on a Mac; on Linux the name and addresses differ:

```sh
npm run registry:local -- status
```

```txt
registry:local: vigil-registry runs; from this machine localhost:5000: answers
  from a container, host.docker.internal:5000: 192.168.65.254, answers
  from a container, 172.17.0.2:5000: 172.17.0.2, answers
  a Core in a container reads the channel at host.docker.internal:5000 (VIGIL_UPDATE_REGISTRY=host.docker.internal:5000, VIGIL_UPDATE_PULL_REGISTRY=localhost:5000)
  vigil-core: no versions
  vigil-agent: no versions
```

Core never asks an address in `0.0.0.0/8` or a link-local one, so a name that resolves there is shown as one Core can't use. When Core runs from a checkout on the machine itself, use `localhost:5000` for both.

## 4. Release a version into it

```sh
VIGIL_COSIGN_PUB=~/.vigil-release/cosign/cosign.pub npm run release:local -- 1.0.1 --registry host
```

This builds `vigil-core`, `vigil-agent` and `vigil-cli` from `HEAD` (or `--ref <commit or tag>`) with your Docker, for linux/amd64 and linux/arm64, with an SBOM and provenance. It then:

1. checks that the key opens with its password and is the one `VIGIL_COSIGN_PUB` holds;
2. pushes the images to `localhost:5000`, tagged as a release is: `1.0.1`, `1.0`, `1` and `latest`; a pre-release such as `1.0.2-rc.1` gets only its own tag;
3. signs them with your key, with nothing sent to a transparency log;
4. checks every signature against your `cosign.pub`.

It starts the registry first when it isn't running. A build of all three images for both platforms takes a few minutes; the platform that is not your machine's runs under emulation. `--platforms linux/arm64` builds one platform only, for a channel only this machine reads.

The report goes to `.reports/release/1.0.1.md` in your checkout: the digests, platforms, attestations and the verify output. To check a signature yourself:

```sh
cosign verify --key ~/.vigil-release/cosign/cosign.pub --insecure-ignore-tlog=true --allow-http-registry localhost:5000/vigil-core:1.0.1
```

`npm run registry:local -- status` now lists `1.0.1` under all three images.

## 5. Point Core at it

Give Core's container the channel's two addresses and your public key (see [Configuration](/start/configuration)). For `VIGIL_UPDATE_REGISTRY`, use the address `status` printed; `host.docker.internal:5000` below is Docker Desktop's:

```yaml
services:
  vigil:
    environment:
      VIGIL_UPDATE_REGISTRY: host.docker.internal:5000    # where Core reads versions and signatures
      VIGIL_UPDATE_PULL_REGISTRY: localhost:5000           # where your Docker pulls the images
      VIGIL_UPDATE_KEY: /etc/vigil-release.pub             # the key the images must be signed with
    volumes:
      - ~/.vigil-release/cosign/cosign.pub:/etc/vigil-release.pub:ro
```

Then `docker compose up -d`. Core trusts a registry you name here as it trusts one in `VIGIL_REGISTRY_ALLOW`: it may be on your network and plain http. `VIGIL_UPDATE_KEY` replaces the key Core ships with, so from then on Core accepts only images your key signed; unset it to go back to the public releases.

Open **Settings › Core** and press **Check now**. **Newest Core** and **Newest agent** show the version, and **Release channel** shows the address you gave, such as `host.docker.internal:5000/vigil-core`.

Only full versions count as the newest. To try a pre-release such as `1.0.2-rc.1`, turn on **Offer pre-releases** on the same page.

## 6. Upgrade from it

Everything in [Upgrading Vigil](/operations/upgrading) works from this channel:

- **Upgrade Core** on **Settings › Core**: Core checks the signature in your registry, your Docker pulls `localhost:5000/vigil-core@sha256:…`, and the helper swaps the container.
- **Upgrade agent** on a server's page, for an agent container on the same Docker.

The run says what it checked:

```txt
localhost:5000/vigil-agent:1.0.1 is sha256:9a54f0b6…
Signature checked: a sigstore bundle signed with the key (key G2FmYDgTRQoU…)
```

When Core runs from docker compose, change its image line afterwards, as **Settings › Core** says, or the old version comes back the next time compose makes the container again:

```yaml
    image: localhost:5000/vigil-core:1.0.1
```

`localhost:5000` is a name only this machine's Docker has. Agents on other machines can't pull from it: upgrade those by hand, or run the registry where they can all reach it, over https.

## Removing a version

To take out a version you made to try something:

```sh
npm run registry:local -- delete 1.0.2-rc.1
```

This removes the version's tags from all three images, with their signatures and attestations, then frees the space nothing uses any more. To empty the registry completely, remove it and its volume, and start it again:

```sh
docker rm -f vigil-registry && docker volume rm vigil-registry-data
npm run registry:local -- start
```
