# Secrets

Keep credentials in 1Password instead of storing raw values in PutmanCode, let chats look up and save passwords, and let agents request one-off secrets in a private card instead of chat history.

> Note: PutmanCode turns **Settings → Secrets** on by default. Set `T3CODE_FEATURE_FLAGS=secret_providers=0` on a server to hide it there.

## Connect 1Password

Install the [1Password CLI](https://developer.1password.com/docs/cli/) (`op`) on the **machine that runs the PutmanCode server**: your Mac for its own chats, your server for chats that run there. Then open **Settings → Secrets → Add provider** (configured per environment) and pick how it signs in:

- **1Password app**: for a Mac or PC with the 1Password app. Turn on **Settings → Developer → Integrate with 1Password CLI** in the app, then enter the account shorthand, sign-in address (without `https://`), or ID from `op account list`. It sees every vault, and 1Password can ask for Touch ID.
- **Service account**: for a server with no 1Password app. Paste a [service account token](./secrets-1password-service-account.md). PutmanCode keeps it in an owner-only file on the server (not encrypted) and never shows it again. It sees only the vaults you shared with it, never Personal or Private.

On headless servers you can also use [1Password Connect](./secrets-1password-connect.md) for secret references; the password tools below need the app or a service account.

## Use secret references

Credential fields in Settings (provider env vars, source control tokens, usage keys, device host tokens) include a source picker: choose **Value** for a literal value or select your 1Password provider and paste a reference like `op://vault/item/field`.

- Click the check button to verify a reference immediately.
- T3 Code reads secrets on demand (e.g. when starting a provider). If 1Password is locked, unlock it on the server and click **Refresh** in **Settings → Providers**.
- After changing a secret that Settings uses, in 1Password or with `password_save`, click **Refresh** in **Settings → Providers** so PutmanCode reads the new value.
- Removing a secret provider clears fields referencing it in T3 Code without touching 1Password.

## When an agent asks for a secret

When an agent calls `request_secret`, T3 Code displays a private card in the thread (web, desktop, and mobile) instead of asking you to paste into chat.

- Enter a value (or pick a 1Password reference if configured and permitted) and click **Save securely**, or **Decline**.
- Values never appear in conversation history. For T3 tools, the secret is passed directly without exposing it to the agent; for shell commands, the card tells you that the value is written to a private temporary file readable by the agent's commands for ~24 hours.

## Passwords in chats

Chats can use your 1Password directly with three tools:

- **`password_search`** finds items by title, username, website, or tag. It returns titles, usernames, and websites, never secrets.
- **`password_get`** reads one field, by default the password (`field: "otp"` reads the current one-time code). The value goes to an owner-only file (readable by anything running as the server's user) for about 24 hours, or to a one-use secret ref for another T3 tool. `delivery: "reveal"` returns the value to the agent instead: agents are told to use it only when you ask to see the value, but the server doesn't check that.
- **`password_save`** creates or changes a login, password, or API credential. With `generate`, 1Password makes the password, so no chat ever sees it. It returns the item's `op://` reference, ready to use in Settings. A change touches only the fields named, so 1Password keeps the item's passkeys; a new value given to it is an `op` argument for the second it runs.

Each tool runs on the machine whose 1Password is set up in **Settings → Secrets**. A chat on a server that only has a service account can pass your Mac's `environmentId` to search and read every vault through the Mac's 1Password app, while the Mac is awake and linked with full access. The value comes back to the server and is delivered there as a file or secret ref, so it reaches the chat only with `reveal`.

Because nothing asks you before each lookup, only **Full access** threads (and links paired with full access) can use these tools. Saving a secret ref or file to a linked machine isn't supported; use `generate`, or save on the machine where the chat runs.
