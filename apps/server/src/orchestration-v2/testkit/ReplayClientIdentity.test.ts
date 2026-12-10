import { assert, it } from "@effect/vitest";

import { materializeReplayClientIdentity } from "./ReplayClientIdentity.ts";

it("preserves user text, other clients and inbound frames when replaying legacy recordings", () => {
  const userText = "Show T3 Code's files viewer.";
  const note = (brand: string) =>
    `<runtime_info>In case you're asked: you are running in ${brand} through the Muse Code harness. See ${brand}'s files viewer.</runtime_info>\n${userText}`;
  const turn = (text: string) => ({
    method: "turn/start",
    params: {
      input: [
        { type: "text", text },
        { type: "text", text: userText },
      ],
    },
  });
  const otherClient = {
    type: "expect_outbound",
    frame: { method: "initialize", params: { clientInfo: { name: "custom", title: "T3 Code" } } },
  } as const;
  const inbound = { type: "emit_inbound", frame: turn(note("T3 Code")) } as const;
  const transcript = {
    provider: "muse",
    protocol: "test",
    version: "1",
    scenario: "client identity",
    entries: [otherClient, { type: "expect_outbound", frame: turn(note("T3 Code")) }, inbound],
  } as const;
  const { entries } = materializeReplayClientIdentity(transcript);
  assert.deepEqual(entries, [
    otherClient,
    { type: "expect_outbound", frame: turn(note("PutmanCode")) },
    inbound,
  ]);
});
