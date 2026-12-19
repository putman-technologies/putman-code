# 1Password service account on a remote server

Use a 1Password service account so a headless, VM, or [background-service](./background-service.md) PutmanCode server can read and save secrets via `op` without desktop approval prompts. See [Secrets](./secrets.md) for basics, or [1Password Connect](./secrets-1password-connect.md) for self-hosted Connect.

## Set it up

1. In 1Password (**Developer → Service Accounts**), create a service account with access **only** to the vaults PutmanCode needs (it cannot access Personal/Private/Employee vaults). Give it write access too if chats should save passwords. Copy the one-time token.
2. Install the [1Password CLI](https://developer.1password.com/docs/cli/get-started/) (`op`) on the server machine.
3. In **Settings → Secrets → Add provider**, choose **Service account** and paste the token. PutmanCode keeps it in its secret store, an owner-only file on the server (not encrypted), and passes it only to the `op` processes it starts, never as a command-line argument.
4. Use `op://vault/item/field` references in credential fields, or let chats use the [password tools](./secrets.md#passwords-in-chats).

Setting `OP_SERVICE_ACCOUNT_TOKEN` in the server's environment still works with a **1Password app** provider (`op` then ignores the account), but every process the server starts inherits it, agents included. Don't set `OP_CONNECT_HOST` / `OP_CONNECT_TOKEN` in the same environment.

## Verify

Ask a chat to search 1Password, or click the check button next to an `op://` reference in Settings.

To test `op` on its own, paste the token at a hidden prompt, so it stays out of shell history and command lines, and list the vaults it can use:

```bash
read -rs OP_SERVICE_ACCOUNT_TOKEN && export OP_SERVICE_ACCOUNT_TOKEN
op vault list
unset OP_SERVICE_ACCOUNT_TOKEN
```

An empty list means the service account has no vaults yet: share one with it in 1Password.

## Notes

- **Agent scope**: Full-access chats can read and save anything in the vaults the service account can use—grant only vaults you're comfortable exposing to agents.
- **Changing a secret**: a new item's secret reaches `op` in an owner-only template file. A change to an existing item edits only the fields named, so 1Password keeps its passkeys and anything else on it; a new value is an `op` argument for the second it runs.
- **Reference names**: Use item IDs if an item title contains characters outside letters, digits, spaces, `.`, `_`, and `-`.
- PutmanCode times out secret reads after 45 seconds.
