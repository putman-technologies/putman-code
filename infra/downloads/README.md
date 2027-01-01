# Stoke and PutmanSmooth downloads

`worker.js` serves the private R2 bucket `putman-downloads` at <https://downloads.putmantech.com>. The source repositories are private; only published release files are here. Stoke's desktop apps, servers, phones and site read it, so old versions keep working only while it stays up.

| Address                               | What it is                                                          |
| ------------------------------------- | ------------------------------------------------------------------- |
| `/stoke/v<version>/<file>`            | A release's files. Never changed once published.                    |
| `/stoke/latest.yml`, `latest-mac.yml` | The feed for stable desktop apps.                                   |
| `/stoke/beta.yml`, `beta-mac.yml`     | The feed for beta desktop apps. Full releases update it too.        |
| `/stoke/releases.json`                | Every release, newest first, in the shape of GitHub's release list. |
| `/stoke/`, `/stoke/v<version>/`       | Download pages for people, and Linux server install steps.          |
| `/stoke/android-v<version>/<file>`    | Android builds. Desktop apps and servers skip them.                 |
| `/putmansmooth/…`                     | The same layout without the desktop feeds.                          |

## Publish a release

Put exactly the release's files in one folder, then:

```sh
node scripts/publish-downloads.ts stoke v2.0.5 FOLDER --title "Stoke 2.0.5" --notes-file notes.md --dry-run
```

Run it again without `--dry-run` to publish. It needs `R2_ENDPOINT`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in the environment and the AWS CLI. It checks every update manifest and `SHA256SUMS` against the files, refuses to change a published file, writes its own complete `SHA256SUMS`, and announces the release only after the public address serves every file. Publishing an older version never moves a feed backwards. Running it again after a failure is safe.

Run one publish at a time: each rewrites `releases.json`.

## Undo a release

Installed apps never downgrade, so publish a fixed higher version. To stop offering a bad one meanwhile, publish the last good version's folder again after deleting the bad version's root manifests and its entry in `releases.json`.

## Deploy the Worker

`wrangler deploy` from this folder. It needs the bucket first (`wrangler r2 bucket create putman-downloads`) and creates the `downloads.putmantech.com` address itself.
