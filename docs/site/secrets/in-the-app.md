---
title: The Secrets page
---

# The Secrets page

**Secrets** is in the sidebar's **Security** group, with **Approvals** and **Audit log** (`/secrets`, or <kbd>G</kbd> <kbd>K</kbd>). Its count is the number of names you may see, in every folder. The command palette (⌘K) finds it as **Secrets** too.

The page has two tabs for admins: **Secrets**, described here, and **Syncs** (`/secrets?tab=syncs`), the folders pushed to GitHub Actions secrets ([Pushing secrets to GitHub](./github-sync)). Everyone else sees the secrets alone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/secrets-dark.jpg">
  <img src="../public/shots/secrets-light.jpg" alt="The Secrets page">
</picture>

## The matrix

The page shows one folder at a time, in a card. Its top says where you are: **All folders** › `shop` › `payments`, each folder above you one press away (the address keeps it as `?path=/shop/payments`). Under it are **Find a name** and the environments as toggles: press some to show only those columns (`?env=`), press them again to show every one.

The table is the matrix:

- **A row per name** in the folder, the folders under it first (a row with a folder icon: press it to go in).
- **A column per environment**, in their order (Base first), and **Servers** at the end: how many servers and swarms have a value of their own.

When the environments take up more space than the card allows, the checkboxes, folder names and secret names stay in place as you scroll sideways. Use the arrow at the right edge to see more columns, including **Servers** at the far end. The return arrow appears just after **Name**. You can also focus the table and use the arrow keys.

To compare two environments, select them above the table. On a phone, each name lists its environments and **Servers** underneath it.

Each cell says what that name gets in that environment:

| In the cell | What it means |
|---|---|
| `••••••••` with an eye, and `v3` | A secret with a value of its own here, at version 3. The eye reads that one value. |
| `info`, `v1` | A plain value, shown as typed. |
| ↳ *From base* | No value of its own here: it takes the base value. |
| **Not set** | No value here and none in the base: a config that names it here does not deploy. |
| ● **Changed since deploy** (amber) | An app was deployed with this value, and it has changed since. They run with the old value until they deploy again. |
| ◌ **Waiting** (amber) | A change to it waits in this protected environment. |

**The eye** reads one value, and Core records who read which one. When a secrets password is set, the eye asks for it first (**Show secrets**); after that, values show without asking for a few minutes, until **Lock now** in the **Secrets password** section ends it. The value resolves out of its mask in its cell with **Copy** beside it, and is masked again after 20 seconds or when you press the eye again. You only get the eye where you have **Reveal** ([Access](./access)); without it the cell stays masked.

A row opens the secret's page. Check the boxes of some rows and the card's foot offers **Move…**, **Export…** and **Delete** (Esc or ✕ lets go of them): Move asks for the folder (and, for one name, a new name), Export for the environment and the format (`.env`, JSON or YAML), reads each secret like the eye does, then gives **Copy** and **Download**; Delete asks first and names them. Move and Delete show only when you may change every chosen name in every environment it has a value in.

**New secret** asks for the name, the folder, **Secret** or **Plain**, a value per environment you may write (type it, or **Generate** one), and what it is for. Values left empty take the base value. A pasted key or certificate keeps its lines and stays hidden, here and in **Set a value**; the eye shows it. A value for a protected environment waits until someone else approves it.

If only some values are saved, the dialog stays open. Each environment shows **Saved**, **Waiting for approval**, or the reason its value failed. Correct the affected values and choose **Retry failed values**. Vigil skips saved values and existing approval requests. **Close** discards the unsaved values.

**Import** takes a pasted `.env` file into an environment and folder. **Preview** says what it would do per name (**new**, **changed** or **the same**, compared by digest, without sending a value back), says which plain values [become secrets](./history#plain-to-secret) with **Import as secrets** on, and lists the lines it cannot read, which are not imported, such as `2FA_KEY=…` (a name cannot start with a digit). Then **Import 3 values** does it as one change. Change the text, the folder or the environment, and the preview has to be asked for again: what is imported is what you saw.

With nothing in a folder, the page shows how to write a reference:

```ini
# an app's environment
POSTGRES_PASSWORD=${{ secrets.DB_PASSWORD }}
STRIPE_KEY=${{ secrets['/shop/payments/STRIPE_KEY'] }}
```

To send a password or message without saving it as a secret, choose [Share once](./sharing) at the top of **Secrets**.

Under the matrix are the **Changes waiting** in every environment and the **Environments** in their order (each opens its page; admins, and roles that manage secret environments, make a **New environment**, also from **More** (⋯) at the top), beside them the **Secrets password** with the vault key (admins), the **Share links not yet opened** (**Take back** one before it is used), and **Core's own secrets** (`VIGIL_SECRET_*`, names only).

## Syncs

Admins have a **Syncs** tab beside **Secrets**. Each sync pushes a folder of one environment to a GitHub repository's Actions secrets. The table lists them with where they push to, how many names wait and the last push; a row opens under itself with every name and where it stands, and **Push N names**, **Ask GitHub**, **Change** and **Remove**. **New sync** is at the top of the tab. [Pushing secrets to GitHub](./github-sync) has the whole of it.

## A secret's page

`/secrets/s/<id>`. Its header says where it lives ("Secret in /shop"), in how many environments it has a value, what was deployed with it and when it last changed. **Rotate now** makes a new value with its generator in the environments its rotation names (asks first; a protected one's new value waits). **Share** makes a one-view link ([Sharing](./sharing)); on a phone it is in **More**. **More** copies the reference, moves it and deletes it.

- **Overview**: its value in each environment (with the eye, **Change**, **Remove**), its values on single servers and swarms (**Add a value for a server**), the changes that wait for it, **Used by** (a chip per app, amber when its value changed since that deploy) and its details: the reference to copy (`${{ secrets['/shop/SESSION_SECRET'] }}`), kind, generator, rotation.
- **History**: its versions in one environment, newest first, with who wrote each and when and its digest. **Compare** puts a version beside the current one: **The same value** or **A different value**, by digest; **Show both values** reads the two values (recorded). **Roll back** writes that version's value again as a new version.
- **Settings**: what it is for, **Secret** or **Plain** (making a secret plain counts as reading it, and is recorded), the generator (Password, Hex, Base64url, UUID, Words, and its length), and the rotation: a schedule (`every 30 days`, `0 3 1 * *`), which environments, and then **Tell me** or **Redeploy**.
- **Runs**: every change, read and share of it you may see.

## An environment's page

`/secrets/e/<slug>`, from a column's name or the Environments list. Its header says how many secrets have a value there and whether it is **Protected**. **Take a snapshot** names this moment; admins find **Rotate data key…** and **Delete the environment…** under More.

- **Overview**: how many secrets, changes waiting and snapshots; its latest changes; its slug, data key and place in the order.
- **Changes**: the changes that wait (who asked, the names, the digest of each new value, never a value), with **Approve** and **Reject** for whoever may [decide it](/security/approvals#who-may-decide) (never whoever asked), **Withdraw** for whoever asked, and **Open request** for its page under Approvals; the state turns to **Applied**, **Rejected** or **Withdrawn** in place. Then every change made, with **Revert**.
- **Snapshots**: each label with when and who. **Restore…** first shows what going back would change (each name, from which version to which, by digest), then **Restore** writes it as one change (in a protected environment, **Ask to restore**).
- **Access** (admins): the grants that count here, each with its folder pattern, a level (**View**, **Use**, **Manage**) and **Reveal**, changed in place; **Add a grant**. In a protected environment only grants that name it count.
- **Settings**: its name, its place in the order (**Earlier**, **Later**: its column moves), and **Protected**.

**Delete the environment…** asks you to type its slug: its data key is destroyed, and every value it held can never be read again. An app, server or swarm that uses it must use another environment first.

## An app's Settings

Each has a **Secrets** section:

- **Secrets environment**: the environment its references read, from those you may use; **From its server** (or swarm) by default, or **Base values only**.
- **Folder**: where `${{ secrets.NAME }}` is looked for first, then each folder above it.
- **When a secret changes**: **Tell me** (an amber notice and an alert) or **Redeploy**.

When a secret it was deployed with changes, its header and its row in the list say so in amber, and its Overview names the secrets with **Redeploy** beside them.

## Who sees what

What you may not do is not shown: someone with **Use** sees the names and where they are set, but no eye, no **New secret**, no **Change**. What you may do but cannot just now stays, greyed out, with its reason (**Restore** when nothing would change).
