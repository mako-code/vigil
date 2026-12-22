---
title: Using secrets
---

# Using secrets

## The syntax

| Write | Meaning |
|---|---|
| `${{ secrets.NAME }}` | The nearest `NAME`: the resource's folder, then each folder above it up to `/` |
| `${{ secrets['/shop/payments/STRIPE_KEY'] }}` | That folder's `STRIPE_KEY` and no other |

You can use either in any config field that takes text: an app's environment and compose file, an image app's image, ports and command, a build's arguments, a notification channel's endpoint. A few places take plain values only: see [Where secrets may not go](#where-secrets-may-not-go).

A config that names something Vigil does not have does not deploy:

```txt
DB_PASSWORD is not defined, so nothing was deployed. Define it under Secrets (in this environment,
or as a base value), or take ${{ secrets.DB_PASSWORD }} out of the config.
```

To leave `${{ secrets… }}` as written, because a tool of your own uses the same syntax, turn on **Leave `${{ secrets.NAME }}` as written** (`skip_secret_interp`) for that resource. Compose reads `${` as its own variable, so in a compose file or an environment write it `$${{ … }}`: compose turns `$$` into `$`, and Vigil never reads `$${{ … }}` as a reference, with the switch on or off.

In YAML, a reference is plain text in a block (`url: ${{ secrets.SLACK }}`). Inside braces or brackets it needs quotes: `params: { url: "${{ secrets.SLACK }}" }`.

## In a compose file or an environment

The container gets the value as you stored it, whatever characters it holds. Compose reads some values as something else (`0123` as a number, ` #` as the start of a comment, `$` as a variable), so Vigil writes them quoted or escaped where they need it:

```yaml
services:
  web:
    image: ghcr.io/acme/web:1
    environment:
      PIN: ${{ secrets.PIN }}                                  # 0123 arrives as 0123
      DATABASE_URL: postgres://app:${{ secrets.DB_PASSWORD }}@db/shop
    labels:
      - note=${{ secrets.NOTE }}                               # pass #word arrives whole
```

This works for a map and a list, with or without quotes, and inside a longer text. In an app's environment, a secret alone on its line (`KEY=${{ secrets.NAME }}`) or in double quotes (`KEY="x ${{ secrets.NAME }}"`) can hold any value.

A few places cannot hold every value. The deploy is then refused before anything starts, with the secret's name and what to write instead:

```txt
The secret ${{ secrets.DB_PASSWORD }} contains a quote, a backslash or a # after a space, or begins or ends
with a space, which this env file line cannot hold whole: write the line's value in double quotes
(KEY="${{ secrets.DB_PASSWORD }}"), with nothing after it
```

- **A command written as one line** (`command: serve --key "${{ secrets.KEY }}"`) is split into words by compose, also one a service takes from an `x-` field through an anchor. In quotes the value stays one word. Without quotes, a value with spaces is several words, and may hold the quotes of a command itself (`sh -c "sleep 60"`). One that would lose something there (`a b; c`) is refused: put the reference in double quotes if it is one argument, or give each argument a secret of its own.
- **A whole list or map** in a secret (`["CMD", "true"]`, `{A: b}`) stays one where the reference is all that a key holds and compose takes a list or a map there: `environment`, `ports`, `volumes`, `command`, a healthcheck's `test`, `labels`, `networks` and the like. Anywhere else, such as a variable's value, it is text.
- **Inside `${NAME:-…}`**, a value with a brace that has no partner is refused where compose would end its own variable there.
- **A plain value** (one that is not a secret) is part of the text: it goes in as it is, so it can hold `${NAME}` or a comment of its own.
- **A swarm app's environment** is read by Docker without quotes or escapes: Vigil writes the value there as it is.
- **Files Vigil does not write**, such as the compose file in your repository, are never filled in.

## The order values are looked up in

For each name, the first of these that has a value wins:

1. **Core's own secrets**: `VIGIL_SECRET_<NAME>` in Core's environment ([Security › Vault key and secrets password](/security/secrets#secrets-that-never-enter-the-database)). You need Use on `base:/<NAME>` for it, as for a base value.
2. **A value a CI job handed to this one deploy** ([values for one deploy](/cicd/ci-trust#values-for-one-deploy)). It is not stored unless the CI rule says where to keep it.
3. **The value for the server or swarm** the work runs on.
4. **The value in the resource's environment.**
5. **The base value.**

In a [protected environment](./approvals) steps 3 and 4 swap, and the folder search changes with them: **the environment's own value wins**, from the nearest folder where the environment has one. Only a name the environment sets nowhere on the way up is then looked up as above (the server's value, then the base value). A value for a server and a base value are both kept in the base environment, where nothing waits for approval, so neither can take the place of a value someone approved.

`DB_URL` is approved in Production at `/shop`. Someone later sets a base value `/shop/web/DB_URL`, or a value of `DB_URL` for the server `prod-1`. An app in Production with the folder `/shop/web` on `prod-1` still gets the approved one.

What is still unresolved goes to the server as written, where the agent fills in [its own secrets](/security/secrets#a-server-s-own-secrets) (in a command, as the same kind of variable).

A deploy says where each value came from, by name and never by value:

```txt
Secrets: Filled in 2 from Production (STRIPE_KEY, DB_PASSWORD); 1 from the base values (SENTRY_DSN).
```

## One secret inside another

A value can use `${{ secrets.NAME }}` too. It is filled in from the secret's own folder.

```sh
vigil secrets set DB_HOST --plain --path /shop <<< db.internal
printf %s 's3cret' | vigil secrets set DB_PASSWORD --path /shop
vigil secrets set DATABASE_URL --plain --path /shop <<< 'postgres://app:${{ secrets.DB_PASSWORD }}@${{ secrets.DB_HOST }}/shop'
```

`${{ secrets['/shop/DATABASE_URL'] }}` becomes `postgres://app:s3cret@db.internal/shop`.

- A value that holds a secret is hidden like one, even when it is marked plain. Logs hide the whole address and the password on its own.
- References go at most five deep.
- A circle is refused and named: `These secrets refer to each other in a circle: /cyc/A → /cyc/B → /cyc/A`.
- [Use](./access) is asked on every secret along the way. Use on `DATABASE_URL` does not give you `DB_PASSWORD`.

## Use a secret in a command

Write the reference where the value goes, as anywhere else:

```yaml
kind: App
name: shop
config:
  before_deploy:
    command: |
      ./migrate --password ${{ secrets.DB_PASSWORD }}
      curl -fsS -H "Authorization: Bearer ${{ secrets.DEPLOY_HOOK_TOKEN }}" https://hooks.internal/deploying
```

Vigil never writes the value into the command. The command runs with the value in an environment variable of its own, and the reference becomes that variable, quoted. The run shows what ran:

```txt
./migrate --password "${VIGIL_SECRET_DB_PASSWORD}" && curl -fsS -H "Authorization: Bearer ${VIGIL_SECRET_DEPLOY_HOOK_TOKEN}" https://hooks.internal/deploying
```

So a value with spaces, quotes, `$( )`, a `;` or line breaks is one word of data: it cannot change what the command does, and it is not on the process's command line, where `ps` would show it to every user of the server. Its output is hidden like any secret's.

This holds for every command Vigil runs for you: an app's **Command before deploy**, **Command after deploy** and command wrapper, a build's **Before the build**, a [checkout](/automation/workflows#checkouts)'s commands, and a [sandbox](/deploying/sandboxes)'s command (there the variable is set at the head of the script the command goes in as).

- **The variable's name** is `VIGIL_SECRET_` and the secret's name: `${{ secrets.DB_PASSWORD }}` is `VIGIL_SECRET_DB_PASSWORD`, and `${{ secrets['/shop/payments/STRIPE_KEY'] }}` is `VIGIL_SECRET_shop_payments_STRIPE_KEY` (every character that is not a letter, a digit or `_` becomes `_`; a second secret that would get the same name gets `_2`). Programs your command starts see it too.
- **Quotes are yours to keep or leave.** `${{ secrets.T }}`, `"${{ secrets.T }}"` and `'${{ secrets.T }}'` all hand over the whole value as one word. Inside double or single quotes the value joins the text around it (`"token=${{ secrets.T }}"`).
- **In a here-document** the value is filled in when the delimiter is plain (`<<EOF`). Under a quoted delimiter (`<<'EOF'`) a shell fills in nothing, so a reference there is refused; write `<<EOF` and put a `\` before every other `$`.
- **Not inside arithmetic.** A shell evaluates what a variable holds there, so `$(( ${{ secrets.N }} + 1 ))` is refused, by name. Take it into a variable first and check it is a number.
- **Your script's own `eval`** (or `sh -c "$X"`) evaluates this variable like any other. Vigil cannot see that; do not hand a secret to one.

A one-off command you type (**Run service**, a sandbox's **Run a command**, a terminal) is your own text and is run as written: a reference in it is not filled in.

## Where secrets may not go

Two places refuse a secret because they would send it somewhere it should not be:

- a [check](/observability/checks)'s address, which is sent to whatever it names;
- a [sandbox](/deploying/sandboxes)'s image, ports, mounts, working directory, labels and network rules, which show on a command line.

## A value with a line break

A compose file, an env file, a swarm app's environment, a build's arguments and labels and a Dockerfile written in Vigil are read line by line. A value with a line break would be lines of its own there (a second variable, a setting of the service), written by whoever set the value. So a value with a line break is refused where one of those names it, secret or plain, and nothing is deployed or built:

```txt
The value of ${{ secrets.TLS_KEY }} contains a line break, which a compose file cannot hold where a reference stands (it would add lines of its own there): keep the value to one line, or hand it over another way (base64 in one line, or a file the container reads)
```

For a certificate or a key, store it base64-encoded in one line and decode it where it is used, or mount it as a file.

A [workflow's script](/automation/workflows#scripts) takes a value of several lines as it is, inside a string, and so does [a command](#use-a-secret-in-a-command).

## In extra arguments

An app's **Extra up arguments** and **Extra build arguments** (`up_args`, `build_args`) and a build's **Extra build arguments** (`extra_args`) are options you add to `docker compose` or `docker build`.

- **An app's entry** is one argument as it is, spaces and quotes included: `--build-arg` and `NOTE=two words` as two entries, or `--build-arg=NOTE=two words` as one, both give `NOTE` the value `two words`, with no quotes around it. Only an entry that starts with an option's name and a space (`--pull always`) is split into words as a shell would; quote a value with a space of its own there (`--build-arg NOTE="two words"`).
- **A build's entry** is always split into words as a shell would: quote a value with a space of its own.

A secret's value filled in there is one argument, or a part of one, whatever spaces and quotes it holds:

```yaml
kind: Build
name: api
config:
  extra_args:
    - --label release.note=${{ secrets.RELEASE_NOTE }}
```

With `RELEASE_NOTE` set to `final --no-cache`, the label is `final --no-cache`: the value adds no option. A value that would begin an argument with a dash is refused, because it would be an option of its own:

```txt
The value of ${{ secrets.FLAG }} starts with a dash where it begins an argument, so it would be read as an option: write the option yourself and the reference as its value (--label note=${{ secrets.FLAG }})
```

## When a secret changes

An app remembers which secrets it was deployed with. When one changes, the resource shows **Secrets changed since deploy** with the names, and an alert of the same name stays open until its next deploy. It keeps running with the old value until then. A deploy of only some of its services (or an [auto update](/deploying/auto-updates) of one) does not end it: the others still run the old value.

To deploy by itself when a secret changes, set **Settings › Secrets › When a secret changes** to **Redeploy** (`deploy_on.secret_change`). It is **Tell me** by default.

```yaml
kind: App
name: shop
config:
  deploy_on: { secret_change: true }
```

Vigil never deploys by itself where the resource's environment is protected. You get the notice and deploy when you are ready.

`ListResourcesWithChangedSecrets` lists every resource running with a value that has changed. `ListSecretUses` says which resources were deployed with a secret.

## Related

- [Environments and folders](./environments-and-folders)
- [Access](./access)
