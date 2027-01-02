# Notes vault

Notes vault (Labs) gives your agents a folder of Markdown notes, such as an Obsidian vault. Your agents search and read your notes, write new ones, and keep a daily log there. When you settle a chat, Stoke adds a summary of it to the vault. It's a beta, so it can change in any update.

## Turn it on

1. Open **Settings → Labs → Notes vault**.
2. Enter the vault's folder on that machine, such as `~/Obsidian/Notes`.

The setting belongs to each machine, because each machine has its own copy of the vault. On web and desktop, pick the machine with the **"Applying settings for …"** selector at the top of Settings. With **All environments**, the folder you enter is saved on every connected machine. On mobile, Labs shows a field for each machine.

New chats use the vault right away. Chats that are already open pick it up after their agent restarts. To turn it off, clear the folder.

Notes vault shows only for machines whose Stoke version supports it, and only the machine's owner can change it.

## What goes in the vault

- **Your notes**: Agents search, read and write notes in the vault, for example to save a decision.
- **Daily log**: Agents add lines to `Daily/<machine>/<date>.md`.
- **Chat summaries**: When you settle a chat, Stoke writes a summary note to `Chats/<machine>/`. If you settle it again that day, the new summary goes at the end of the same note, and anything you wrote there stays.

`<machine>` is the machine's name in Stoke. Each machine writes its own daily logs and summaries, so machines that share a synced vault don't overwrite each other.

## Who uses it

Only your own chats use the vault. Chats started by people you [share projects with](./remote-access.md#share-projects-with-people) never get access to it.

## Keep a vault in sync across machines

Stoke doesn't sync the folder. To use the same vault on several machines, sync it to each of them. With Obsidian Sync, the headless client keeps a vault in sync without the Obsidian app open. It needs Node.js 22 or later:

```sh
npm install -g obsidian-headless
ob login
ob sync-list-remote
ob sync-setup --vault "<name>" --path ~/Obsidian/Notes
ob sync --path ~/Obsidian/Notes --continuous
```

If you don't have a remote vault yet, create one in the Obsidian app or with `ob sync-create-remote --name "<name>"`.

On a server, run `ob sync --path <folder> --continuous` as a background service so it keeps syncing after you log out. Then enter the same folder in **Notes vault** for that machine.

On a Mac where you don't want the Obsidian app open all the time, run the headless client as a login service instead of turning on Sync in the app. Obsidian advises against using both on one device. Keep the vault outside folders macOS protects, such as Documents, Desktop and Downloads: background services can't read them without extra permission.
