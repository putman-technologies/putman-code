import * as Schema from "effect/Schema";

/**
 * The SSH host the removed Lyd assistant used. Stoke+ account sync may still carry it from older
 * devices, so its shape stays readable.
 */
export const AssistantHost = Schema.String.check(
  Schema.isMaxLength(255),
  Schema.isPattern(/^(?:[a-zA-Z0-9_][a-zA-Z0-9._-]*@)?[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
);
