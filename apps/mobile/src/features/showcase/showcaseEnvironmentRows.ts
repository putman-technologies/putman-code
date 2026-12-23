import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";

const SHOWCASE_LOCAL_ENVIRONMENT_DISPLAY_URLS: Readonly<Record<string, string>> = {
  "Moonbase Terminal": "https://moonbase.tail9f3a.ts.net/",
  "Summit Station": "https://summit-vps.tail9f3a.ts.net/",
  "Ledger Cabin": "http://100.82.16.5:3773/",
};

export function applyShowcaseLocalEnvironmentDisplayUrls(
  environments: ReadonlyArray<ConnectedEnvironmentSummary>,
): ReadonlyArray<ConnectedEnvironmentSummary> {
  return environments.map((environment) => ({
    ...environment,
    displayUrl: showcaseEnvironmentDisplayUrl(environment.environmentLabel, environment.displayUrl),
  }));
}

/** The address a store capture shows for an environment, instead of its local fixture port. */
export function showcaseEnvironmentDisplayUrl(label: string, displayUrl: string): string {
  return SHOWCASE_LOCAL_ENVIRONMENT_DISPLAY_URLS[label] ?? displayUrl;
}

export function resolveShowcaseEnvironmentUpdateDisplayUrl(input: {
  readonly actualDisplayUrl: string;
  readonly presentedDisplayUrl: string;
  readonly submittedDisplayUrl: string;
}): string {
  return input.submittedDisplayUrl === input.presentedDisplayUrl
    ? input.actualDisplayUrl
    : input.submittedDisplayUrl;
}
