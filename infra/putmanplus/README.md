# Stoke account cloud

Stoke accounts and cross-device sync, on AWS. Cognito owns sign-up, sign-in and password reset;
the apps talk to it directly over SRP, so passwords never reach this backend. One Lambda serves the
sync API through its function URL and the live-update WebSocket through API Gateway. All user data
lives in one DynamoDB table partitioned by Cognito `sub`.

## Sync model

- Every synced thing is an item `(collection, id)`. A push carries the time the user made each
  change; the cloud keeps the newest edit, so a device that was offline cannot overwrite newer work.
- Each user has a counter. A push commits its items and the advanced counter in one transaction
  guarded by the old value, so sequence order equals commit order and `GET /v1/items?since=` never
  skips a change.
- After a push, connected devices get `{"type":"changed","seq":n}` and pull.
- `secret` and `chat` values are encrypted on the device with the account key. The cloud stores
  only the key envelope: the account key wrapped by a password-derived key and by the recovery key.

## Deploy

Needs AWS credentials for the target account in the environment and a Cloudflare API token with
Zone Read and DNS Edit on `putmantech.com`. With DNS Edit only, also set `CLOUDFLARE_ZONE_ID` so the
script skips the zone lookup. Cognito refuses an SES sender that is not verified yet, so the first
deploy of a new account goes in three steps:

```sh
cd infra/putmanplus
export AWS_REGION=us-east-1   # plus AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY
node scripts/bootstrap-assets.ts                                # once per account
npx alchemy deploy --stage prod --include EmailIdentity
# A filtered deploy prints no outputs. Read the three DKIM tokens from SES:
aws sesv2 get-email-identity --email-identity putmantech.com \
  --query 'DkimAttributes.Tokens' --output text
CLOUDFLARE_API_TOKEN=... node scripts/cloudflare-dkim.ts <the three tokens>
# wait until SES shows the domain verified (usually minutes), then:
npx alchemy deploy --stage prod
```

The SES console shows the same tokens under the identity's DKIM records.

`scripts/bootstrap-assets.ts` stands in for `alchemy provider aws bootstrap`, which only accepts SSO
or console-login profiles. Copy the `userPoolId`, `clientId`, `apiUrl` and `socketUrl` outputs into
the apps' Stoke account cloud config.

Until AWS grants SES production access for the account, Cognito can only email verified
addresses, so public sign-up needs that request approved first.

The table and user pool have deletion protection on; `alchemy destroy` will not remove user data.

## Two-step sign-in

Users can turn on an authenticator app (TOTP, never SMS) in Stoke account settings. The pool's MFA mode
is `OPTIONAL`, which Alchemy changes in place (`updateUserPool`; its UserPool provider replaces a
pool only when the name, sign-in attributes, case sensitivity or schema change). Alchemy has no
TOTP switch, so enable it with the script first, then deploy:

```sh
node scripts/enable-totp-mfa.ts us-east-1_4WgrJIn1j          # dry run: prints the change
node scripts/enable-totp-mfa.ts us-east-1_4WgrJIn1j --apply  # SetUserPoolMfaConfig
npx alchemy deploy --stage prod
aws cognito-idp get-user-pool-mfa-config --user-pool-id us-east-1_4WgrJIn1j
# expect MfaConfiguration OPTIONAL and SoftwareTokenMfaConfiguration.Enabled true
```

For a brand-new stage, deploy once with `mfaConfiguration: "OFF"`, run the script on the new pool,
then deploy with `"OPTIONAL"`. Cognito has no self-service reset for a lost authenticator: an admin
clears it with `aws cognito-idp admin-set-user-mfa-preference --user-pool-id … --username … \
--software-token-mfa-settings Enabled=false,PreferredMfa=false`.
