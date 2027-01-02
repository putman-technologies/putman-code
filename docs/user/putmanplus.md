# Keep your setup in sync with a Stoke account

You need a Stoke account to open Stoke on a computer, in a browser or on a phone. It is free, and it keeps your settings, themes and saved server
addresses the same on every computer, browser, phone and tablet you use. A change on one device
shows up on the others within a few seconds.

## Start

Stoke asks you to sign in when you first open it. Choose **Create an account**, enter your email and
a password of at least 10 characters, then the code we email you. Sign in with the same email on
your other devices. People you share a server with need their own free account.

After that Stoke opens without a connection too. Your agents keep running on your computers while
you are signed out. Guest links open without an account.

Start on the computer that already has your setup. The first device to sign in uploads its
settings. A device that signs in later takes the account's settings and adds anything the account
does not have yet, such as a server only that device knows.

## What syncs

| Synced                                                                       | Stays on each device                                                                    |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Chat, diff, sidebar, composer, browser, speech and accessibility preferences | Fonts, microphones, notification permission, the SnapShot shortcut and browser profiles |
| Theme, light/dark mode and your custom themes                                | Custom themes over 60 KB                                                                |
| Saved SSH and HTTPS server addresses and the assistant's host                | SSH keys, pairing codes and provider sign-ins                                           |
| The list of projects that have a git remote                                  | The project files, which each device clones                                             |
| API keys and tokens you type into credential fields, end-to-end encrypted    | Keys that come from a secret provider such as 1Password                                 |
| Readable chat backups, end-to-end encrypted                                  | Command output and reasoning                                                            |

Saved servers appear as suggestions under **Add environment**. Connect each device with its own
SSH key or a fresh pairing code.

Projects with a git remote sync as a list. On a device whose environments don't have one yet, it
appears under **Settings → General → Stoke account → Projects from your other devices**. Choose
**Clone here** to clone it into that environment's usual project folder. Keyboard shortcuts live on
each host, so every device connected to that host already shares them.

## On iPhone, iPad and Android

Sign in to the mobile app with the same account. The phone shares
the settings it also has: language, how tool calls show, math rendering, the working shelf and
light or dark mode. It also follows your desktop theme when the phone has the same theme. Servers
saved on your other devices appear above the address field in **Add Environment**; pair each one
with a fresh code.

Signing in on a phone also unlocks your chat backups, under **Settings → Stoke account → Chat
backups**. Phones take a while to derive the encryption key, so sign-in shows its progress. It
happens once per sign-in. Synced API keys are not used on the phone.

## API keys and your recovery key

When you type an API key or token into a credential field (a provider's API key, a source control
token, an issue tracker token or a cloud voice key), your account keeps an encrypted copy. On another
device or host the same empty field offers **Use saved key**. Keys are encrypted on your device with
a key only your devices hold, so we cannot read them.

The first time you sign in, Stoke shows a **recovery key**. Save it in a password manager. If
you forget your password and reset it, the recovery key is the only way to unlock your synced API
keys again; enter it when **Unlock your API keys** asks. If you lose both, choose **Lost both? Start
over**: keys already synced are gone, keys saved on that device upload again, and your other
devices ask for your password once. **New recovery key** replaces the old one, which stops working.

If two devices change the same setting, the later change wins. Changes made offline sync when the
device reconnects, unless a newer change was made elsewhere in the meantime.

## Chat backups

When a turn finishes, Stoke backs up a readable copy of the chat: your messages, the
assistant's replies, plans, the commands that ran and the files that changed. It skips command
output and reasoning. Backups are end-to-end encrypted like your API keys, so only your devices can
read them.

Open **Settings → General → Stoke account → Chat backups** to search and read them on any device, even
when the computer that ran the chat is off. Backups are read-only; new messages still run on that
computer. Turn off **Back up chats from this device** to stop a device from uploading. **Delete
backup** removes one backup; the chat on its computer is not affected.

## Stoke Plus

Stoke Plus is for working with other people. It costs $10 a month plus tax, and lets you
[add up to three people](./remote-access.md#share-projects-with-people) to each of your servers.
The people you add pay nothing.

Choose **Get Stoke Plus** under **Settings → General → Stoke account** to pay in your browser. The
same place has **Manage billing**, where you change your card, get receipts or cancel. If you
cancel, you keep the plan until the end of the month you paid for. People you already added stay
after that, but you can't add more.

Accounts made before Stoke Plus started have it free. A server that already had people on it can
add more without a plan, up to the same limit.

## Devices and your account

The **…** menu next to **Sync now** holds your account actions. **Sign out** ends the session on this
device only, and Stoke there asks you to sign in again. **Sign out everywhere** ends every session, including this one. **Show devices** lists where you have signed in; **Forget** removes a device
from that list.

**Delete account** permanently removes the account and everything synced to it, and ends Stoke Plus at once. Settings already on
your devices stay where they are.
