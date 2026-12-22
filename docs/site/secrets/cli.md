---
title: Secrets from the CLI
---

# Secrets from the CLI

`vigil secrets` works with secrets from a terminal and from CI. Every command takes `--env <slug>` (default `base`) and `--path /folder` (default `/`). Without `--env`, `list` and `history` show every environment.

## Set and get

```sh
# from a pipe
printf %s "$NEW_PASSWORD" | vigil secrets set DB_PASSWORD --env production
# or typed, without echo
vigil secrets set DB_PASSWORD --env production
# a plain value
vigil secrets set WEB_DOMAIN --plain <<< web.example.com
# another value for it: it stays plain
vigil secrets set WEB_DOMAIN <<< www.example.com
```

`set` never takes the value as an argument. An argument stays in your shell history and shows in `ps` to everyone on the machine. One line end at the end of piped input is dropped; a value of several lines keeps them.

```sh
export PGPASSWORD="$(vigil secrets get DB_PASSWORD --env production)"
```

`get` prints the value and nothing else. It is recorded as a read.

## List and history

```sh
vigil secrets list --path /shop
vigil secrets history DB_PASSWORD --env production
vigil secrets rollback DB_PASSWORD --to 2 --env production
```

None of these print a secret's value. `list` shows the folder's own secrets; `--recursive` adds those of its subfolders (`vigil secrets list --path /shop --recursive` lists `/shop/payments` too).

## Run a command with secrets

```sh
vigil secrets run --env production --path /shop/payments -- npm run migrate
```

The command gets the folder's values as environment variables: the names in `/shop/payments`, then those in `/shop` and `/` that it does not have, each with its Production value or else its base value.

- The values are in the child's environment only. They are not arguments and not written to disk.
- Everything the command prints passes through with the secrets' values (three characters or longer) replaced by `********`, however the output is cut into pieces. Plain values are printed as they are.
- The exit status is the command's.
- What follows `--` is the command's own. `vigil` reads none of it.

`--no-inherit` gives the folder's own names only.

## Export and import

```sh
vigil secrets export --env staging --path /shop -o .env
vigil secrets export --env staging --format json
vigil secrets import .env --env staging --path /shop
```

`export -o` writes a file only you can read (mode `0600`), also when the file was there before with wider permissions. Formats are `dotenv`, `json` and `yaml`. An export is recorded with every secret's name. Like `run`, it takes the names of the folders above too; `--no-inherit` gives the folder's own names only.

`import` shows what it would do, by name, and asks before doing it:

```txt
NAME          IN STAGING
DB_PASSWORD   changed
STRIPE_KEY    new
WEB_DOMAIN    same, stays plain
Set 2 values in staging under /shop? [y/N]
```

Values are kept as they are written: `PIN: 0123` in a YAML file is `0123`, not `123`. A line of a `.env` file that is no `NAME=value` (a name cannot start with a digit or hold a space) is not imported, and `import` names those lines by number:

```txt
Not read, and not imported (no NAME=value): lines 5, 9
```

With `set` and `import`, a new name is a secret, or a plain value with `--plain`. A name that is there stays what it is, and the command says which ones are plain:

```txt
Set STRIPE_KEY in staging.
/STRIPE_KEY is a plain value and stays one: everyone who may see the name reads it. To make it a secret, earlier versions too: vigil secrets set STRIPE_KEY --secret --env staging
```

`--secret` makes a plain name a secret, with every earlier version of it:

```txt
Set STRIPE_KEY in staging.
STRIPE_KEY was a plain value, shown to everyone who may read it. It is a secret now, earlier versions too. If one of those was meant to be secret, replace it: it could be read until now.
```

On a name that is a secret, `--plain` changes nothing: it stays one. (`--secret` followed by a word is your API key's secret, as in every command.)

`--yes` does not ask. An import is one change, so one `RevertSecretChange` undoes it.

## Share

```sh
vigil secrets share DB_PASSWORD --env staging --hours 2 --sign-in
```

It prints the link once. `--sign-in` makes a link only someone signed in to Vigil can open. See [Sharing](./sharing).

## The secrets password

Once a [secrets password](/security/secrets#the-secrets-password) is set, a command that reads a value asks for it, or takes it from `VIGIL_SECRETS_PASSWORD`. With an API key this works only for an admin's key with Manage access on all resources and no reveal paths (it is that admin); any other key reads only inside its reveal paths, so the CLI does not ask it for the password and shows Core's reason instead (the key has no reveal paths, or the secret is outside them).

In CI, prefer an API key with [reveal paths](./access#api-keys): it reads inside its paths without the password and nothing else.

```sh
VIGIL_API_KEY=K-… VIGIL_API_SECRET=S-… \
  vigil secrets run --env staging --path /shop -- ./deploy.sh
```

## Related

- [CLI reference](/reference/cli)
