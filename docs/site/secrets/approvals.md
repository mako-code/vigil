---
title: Protected environments
---

# Protected environments

Mark an environment **protected** when a wrong value there would hurt: usually Production.

```sh
vigil write UpdateSecretEnvironment '{"env": "production", "protected": true}'
```

In the app, an admin or someone whose role [manages secret environments](/security/users#capabilities) opens the environment, turns on **Protected** on its **Settings** tab, and presses **Save**. A protected environment shows **Protected** in its header, and a lock beside its name on a secret's page.

Three things change.

**Changes wait for someone else.** A change is kept as a sealed draft with the status `pending`, and an [approval request](/security/approvals) is made for it. Nothing is live until someone other than whoever asked approves it. Rollbacks, restores, imports, rotations and blueprint runs wait the same way.

```sh
printf %s 'sk_live_new' | vigil secrets set STRIPE_KEY --env production --path /shop/payments
```

```txt
STRIPE_KEY: the change waits (production is protected) until someone else approves it: vigil approvals show 9d1e…. Change 4f0c….
```

**The catch-all grant does not reach.** `*:/**` covers unprotected environments only. To use, change or read anything in a protected environment you need a grant that names it, such as `production:/shop/**`.

**Nothing deploys by itself.** An app with `deploy_on.secret_change` shows the notice and waits for you.

## Unprotecting {#unprotecting}

Unprotecting an environment waits for approval, like a change in it does. Otherwise whoever manages environments could unprotect Production, change a value, and protect it again, alone.

```sh
vigil write UpdateSecretEnvironment '{"env": "production", "protected": false}'
```

```txt
■ Weakening the protection of Production waits for approval: someone else decides it under the policy as it is now (request 3b7a9c…)
Someone else approves it: vigil approvals approve 3b7a9c…
```

The environment stays protected until one of its approvers (the admins, or the groups under **Settings › Protection**) approves the request. It asks for no grant on any secret: it touches no name.

These wait the same way, for the same people:

- deleting a protected environment (made again under the same name it would be unprotected);
- removing its approval policy, or changing who approves it, when the groups you ticked decide and the change would hand that to other people;
- asking for fewer approvals.

Protecting an environment, asking for more approvals and unticking some of several approver groups apply at once. Set who approves **before** you protect an environment: on an unprotected one the policy changes freely.

In an emergency an admin can [break glass](/security/approvals#break-glass) and unprotect at once. The full table is in [Weakening a protection](/security/approvals#weakening-a-protection).

## Approving a change

A waiting change appears under **Changes waiting** on the environment's **Overview** and **Changes** tabs, on the secret's page, and under **Security › Approvals**. Each entry shows who asked, when, their comment and the names it touches. **Open request** opens it under Approvals. If you asked for the change yourself, you can withdraw it. Someone else must approve it.

Choose **Approve** to review the environment, the number of changes and each affected name. Values stay hidden. You can add a comment or cancel without voting. If more people need to approve, **Approve** records your vote and the change stays pending. For the final vote, **Approve and apply** makes the changes live immediately. **Reject** and **Withdraw** also ask for confirmation.

```sh
vigil approvals                  # what waits
vigil approvals show 9d1e…       # the names it touches
vigil approvals approve 9d1e…
```

What you see of a waiting change is its names and what each line does: a first value, a changed value, a value removed. You never see a value in a request. To see one, read it with Reveal, which is recorded.

- It is applied exactly as it was asked for: the draft is checked against the digest the request was made on.
- If a value the change would replace was changed after it was asked for, the request closes as changed since. Ask for it again. The same goes for a name that was made plain meanwhile, or that got a plain value in another environment: approving never makes a name a secret, or shows a value, unless the request said so.
- Rejecting or withdrawing destroys the draft.
- The change keeps who asked for it; the request says who approved it.

## Who approves

By default **the admins** approve, and never the one who asked. To name others, open the environment's **Settings › Protection** and tick the groups whose members approve, how many approvals are needed, and how long a request waits:

```sh
vigil approvals policy set --env production --groups secret-keepers --required 2
```

An approver also needs **View** on every name the change touches: nobody approves what they cannot see. The full rules are in [Who may decide](/security/approvals#who-may-decide).

In an emergency an admin can [break glass](/security/approvals#break-glass): their own changes then apply at once, with a reason, an alert to every notification channel and a line in the audit log for each.

Deleting or moving a secret that has a value in a protected environment is refused, for an admin too: it would take the value away at once, with nothing to approve. Remove its value there first, which waits like any change. In an emergency an admin does it inside a [break-glass](/security/approvals#break-glass) window, where it is counted and audited (`approval.bypassed`).

The base environment cannot be protected: every other environment falls back to it. A protected environment's own values are safe from it all the same. In a protected environment, the environment's value wins over a base value in a nearer folder and over a value for a server or swarm: see [the order values are looked up in](./using-secrets#the-order-values-are-looked-up-in). A name the environment does not set still comes from the base, so set every name that matters in the protected environment itself.

A change that a [blueprint](/automation/blueprints) or a workflow's script asks for is also the request of whoever started that run, and of whoever saved the blueprint or the workflow when nobody pressed anything (a push, a schedule). None of them approves it.

## Related

- [Approvals and break-glass](/security/approvals)
- [History](./history)
- [Access](./access)
