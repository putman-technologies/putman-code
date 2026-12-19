// oxlint-disable effecttsgo/global-console effecttsgo/global-fetch -- A one-shot operator script; plain fetch keeps it small.
// Publishes the SES Easy DKIM CNAMEs for putmantech.com. Usage:
//   CLOUDFLARE_API_TOKEN=... node scripts/cloudflare-dkim.ts <token> <token> <token>
// Set CLOUDFLARE_ZONE_ID when the API token lacks Zone Read, which the zone lookup needs.
const zoneName = "putmantech.com";
const apiToken = process.env.CLOUDFLARE_API_TOKEN;
const tokens = process.argv.slice(2);
if (!apiToken || tokens.length !== 3 || !tokens.every((token) => /^[a-z0-9]{32}$/.test(token))) {
  console.error("Set CLOUDFLARE_API_TOKEN and pass the three DKIM tokens from SES.");
  process.exit(1);
}

async function cloudflare(path: string, init?: RequestInit) {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
  });
  const body = (await response.json()) as { success: boolean; result: unknown; errors: unknown };
  if (!body.success) throw new Error(`Cloudflare ${path}: ${JSON.stringify(body.errors)}`);
  return body.result;
}

const zoneId =
  process.env.CLOUDFLARE_ZONE_ID ??
  ((await cloudflare(`/zones?name=${zoneName}`)) as { id: string }[])[0]?.id;
if (!zoneId) throw new Error(`Cloudflare zone ${zoneName} is not visible to this token.`);
for (const token of tokens) {
  const name = `${token}._domainkey.${zoneName}`;
  const record = {
    type: "CNAME",
    name,
    content: `${token}.dkim.amazonses.com`,
    proxied: false,
    ttl: 1,
  };
  const [existing] = (await cloudflare(`/zones/${zoneId}/dns_records?type=CNAME&name=${name}`)) as {
    id: string;
  }[];
  await cloudflare(`/zones/${zoneId}/dns_records${existing ? `/${existing.id}` : ""}`, {
    method: existing ? "PUT" : "POST",
    body: JSON.stringify(record),
  });
  console.log(`${existing ? "updated" : "created"} ${name}`);
}
