import type { ProviderReplayTranscript } from "@t3tools/contracts";
import { isObject } from "effect/Predicate";

/** Historic recordings describe the upstream client. Translate only what this fork sends. */
export function materializeReplayClientIdentity(
  transcript: ProviderReplayTranscript,
): ProviderReplayTranscript {
  const provider = transcript.provider;
  return {
    ...transcript,
    entries: transcript.entries.map((entry) => {
      if (entry.type !== "expect_outbound") return entry;
      const { frame } = entry;
      if (!isObject(frame) || !isObject(frame.params)) return entry;
      const params = frame.params;
      if (frame.method === "initialize") {
        const info = params.clientInfo;
        if (!isObject(info) || info.title !== "T3 Code") return entry;
        const codex = provider === "codex" && info.name === "T3 Code";
        const muse = provider === "muse" && info.name === "t3_code";
        if (!codex && !muse) return entry;
        const clientInfo = { ...info, name: codex ? "PutmanCode" : info.name, title: "PutmanCode" };
        return { ...entry, frame: { ...frame, params: { ...params, clientInfo } } };
      }

      // Muse prepends runtime notes to the first input. Kiro appends them after the user prompt.
      const muse = provider === "muse" && frame.method === "turn/start";
      const kiro = provider === "kiro" && frame.method === "session/prompt";
      if (!muse && !kiro) return entry;
      const key = muse ? "input" : "prompt";
      const parts: unknown = params[key];
      if (!Array.isArray(parts)) return entry;
      const index = muse ? 0 : parts.length - 1;
      if (kiro && index < 1) return entry;
      const part: unknown = parts[index];
      if (!isObject(part) || part.type !== "text" || typeof part.text !== "string") return entry;
      const prefix = `<runtime_info>In case you're asked: you are running in T3 Code through the ${muse ? "Muse Code" : "Kiro"} harness`;
      const end = part.text.indexOf("</runtime_info>");
      if (!part.text.startsWith(prefix) || end === -1) return entry;
      const text =
        part.text
          .slice(0, end)
          .replace("running in T3 Code through", "running in PutmanCode through")
          .replace("T3 Code's files viewer.", "PutmanCode's files viewer.") + part.text.slice(end);
      return {
        ...entry,
        frame: { ...frame, params: { ...params, [key]: parts.with(index, { ...part, text }) } },
      };
    }),
  };
}
