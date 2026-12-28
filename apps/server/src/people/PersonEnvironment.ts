import {
  isPersonBindableDriver,
  personBoundDriverMessage,
  PROVIDER_DISPLAY_NAMES,
  type PeopleDirectory,
  type PersonId,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ResolvedProviderInstanceEnvironment,
} from "@t3tools/contracts";
import * as NodeUtil from "node:util";

import * as HostProcess from "@t3tools/shared/HostProcess";

import type { PersonGitPolicy } from "../vcs/PersonGit.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type * as Path from "effect/Path";

const HOME_FOLDERS = { claudeAgent: "claude", codex: "codex" } as const;

/**
 * A member's sign-ins and cloud credentials live under `<stateDir>/people/<personId>/`: `claude/`
 * and `codex/` homes, and an `env` file (dotenv, 0600) the owner writes or links there. The file
 * is read only into that member's agents and terminals; it is never in settings or sent anywhere.
 */
export interface PeopleFolders {
  readonly home: (
    personId: PersonId,
    folder: (typeof HOME_FOLDERS)[keyof typeof HOME_FOLDERS],
  ) => string;
  readonly envFile: (personId: PersonId) => string;
  /** A path under the person's folder for a tool's own config, such as `gh` or `aws/config`. */
  readonly config: (personId: PersonId, relative: string) => string;
}

export const peopleFolders = (path: Path.Path, stateDir: string): PeopleFolders => {
  // Person ids are UUIDs; anything else is encoded so it cannot leave the people folder.
  const personDir = (personId: PersonId) =>
    path.join(
      stateDir,
      "people",
      /^[\w-]+$/.test(personId) ? personId : Buffer.from(personId).toString("base64url"),
    );
  return {
    home: (personId, folder) => path.join(personDir(personId), folder),
    envFile: (personId) => path.join(personDir(personId), "env"),
    config: (personId, relative) => path.join(personDir(personId), ...relative.split("/")),
  };
};

/** The owner's directory, with where each member's env file is read from. */
export const withEnvFiles = (
  folders: PeopleFolders,
  directory: PeopleDirectory,
): PeopleDirectory => ({
  ...directory,
  people: directory.people.map((person) => ({
    ...person,
    envFile: folders.envFile(person.personId),
  })),
});

/** An instance a hand-edited settings file gives a person, of a driver that would use the owner's sign-ins. */
export const unboundDriverReason = (driver: ProviderDriverKind, personId: PersonId | undefined) =>
  personId === undefined || isPersonBindableDriver(driver)
    ? undefined
    : personBoundDriverMessage(PROVIDER_DISPLAY_NAMES[driver] ?? driver);

const configRecord = (config: unknown): Record<string, unknown> =>
  typeof config === "object" && config !== null && !Array.isArray(config)
    ? (config as Record<string, unknown>)
    : {};

const hasText = (config: Record<string, unknown>, key: string) => {
  const value = config[key];
  return typeof value === "string" && value.trim().length > 0;
};

/**
 * A member's Claude and Codex instances sign in under the member's folder unless the owner chose
 * one, so a member never runs on the owner's `~/.claude` or `~/.codex` login. A shared
 * CODEX_HOME the owner chose still keeps the member's `auth.json` apart, in a shadow home.
 */
export const withPersonHomes = (
  entry: ProviderInstanceConfig,
  folders: PeopleFolders,
): ProviderInstanceConfig => {
  if (entry.personId === undefined) return entry;
  const folder = Object.hasOwn(HOME_FOLDERS, entry.driver)
    ? HOME_FOLDERS[entry.driver as keyof typeof HOME_FOLDERS]
    : undefined;
  if (folder === undefined) return entry;
  const config = configRecord(entry.config);
  const home = folders.home(entry.personId, folder);
  if (!hasText(config, "homePath")) return { ...entry, config: { ...config, homePath: home } };
  if (folder === "codex" && !hasText(config, "shadowHomePath")) {
    return { ...entry, config: { ...config, shadowHomePath: home } };
  }
  return entry;
};

const OWNER_CREDENTIAL_PREFIXES = [
  "AWS_",
  "AZURE_",
  "ARM_",
  "CLOUDFLARE_",
  "CLOUDSDK_",
  "GOOGLE_",
  "INFISICAL_",
  "OP_",
];
const OWNER_CREDENTIAL_NAMES = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GITLAB_TOKEN",
  "GL_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
  "HF_TOKEN",
  "HUGGING_FACE_HUB_TOKEN",
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "SSH_AUTH_SOCK",
  // Shell start-up files that would load the owner's keys into every script a member runs.
  "BASH_ENV",
  "ENV",
  "GH_CONFIG_DIR",
  "KUBECONFIG",
  "DOCKER_CONFIG",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
]);
// Whatever else the server inherited that names a key, token, password or credentialed URL.
const OWNER_CREDENTIAL_SUFFIX =
  /_(API_?KEY|TOKEN|SECRET(_KEY)?|ACCESS_KEY|PASSWORD|AUTH_?KEY|PRIVATE_KEY|DSN)$/;

/** The owner's credentials the server inherited, which a member's processes must not see. */
const ownerCredentialNames = (environment: NodeJS.ProcessEnv, windows: boolean) =>
  Object.keys(environment).filter((name) => {
    const key = windows ? name.toUpperCase() : name;
    return (
      OWNER_CREDENTIAL_NAMES.has(key) ||
      OWNER_CREDENTIAL_PREFIXES.some((prefix) => key.startsWith(prefix)) ||
      OWNER_CREDENTIAL_SUFFIX.test(key)
    );
  });

/**
 * Where CLIs look for saved sign-ins, moved into the person's folder so `gh`, `aws`, `gcloud`,
 * `az`, `kubectl` and `docker` never read the owner's from the shared home.
 */
const personConfigPaths = (folders: PeopleFolders, personId: PersonId) => ({
  GH_CONFIG_DIR: folders.config(personId, "gh"),
  AWS_SHARED_CREDENTIALS_FILE: folders.config(personId, "aws/credentials"),
  AWS_CONFIG_FILE: folders.config(personId, "aws/config"),
  CLOUDSDK_CONFIG: folders.config(personId, "gcloud"),
  AZURE_CONFIG_DIR: folders.config(personId, "azure"),
  KUBECONFIG: folders.config(personId, "kube/config"),
  DOCKER_CONFIG: folders.config(personId, "docker"),
});

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The member's env file; missing or unreadable reads as empty, which still drops the owner's. */
const readEnvFile = Effect.fn("PersonEnvironment.readEnvFile")(function* (
  folders: PeopleFolders,
  personId: PersonId,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const contents = yield* fileSystem.readFileString(folders.envFile(personId)).pipe(
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed("")
        : Effect.logWarning("Could not read a member's env file; their agents get none of it.", {
            personId,
            reason: error.reason._tag,
          }).pipe(Effect.as("")),
    ),
  );
  return Object.entries(NodeUtil.parseEnv(contents)).flatMap(([name, value]) =>
    ENV_NAME.test(name) && value !== undefined ? [{ name, value }] : [],
  );
});

/**
 * The member's own GitHub token for `host` from their env file: GH_TOKEN or GITHUB_TOKEN, and only
 * for github.com or a GHE.com host, as gh reads them.
 */
export const personGitHubToken = Effect.fn("PersonEnvironment.gitHubToken")(function* (
  folders: PeopleFolders,
  personId: PersonId,
  host: string,
) {
  const normalized = host.trim().toLowerCase();
  if (normalized !== "github.com" && !normalized.endsWith(".ghe.com")) {
    return Option.none<Redacted.Redacted<string>>();
  }
  const file = yield* readEnvFile(folders, personId);
  const token = ["GH_TOKEN", "GITHUB_TOKEN"]
    .map((name) => file.find((entry) => entry.name === name)?.value.trim())
    .find((value) => value !== undefined && value.length > 0);
  return token === undefined ? Option.none() : Option.some(Redacted.make(token));
});

/** Codex refuses a CODEX_HOME that does not exist yet, so a member's homes are made up front. */
const ensureHomes = Effect.fn("PersonEnvironment.ensureHomes")(function* (
  folders: PeopleFolders,
  personId: PersonId,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* Effect.forEach(
    Object.values(HOME_FOLDERS),
    (folder) =>
      fileSystem.makeDirectory(folders.home(personId, folder), { recursive: true, mode: 0o700 }),
    { discard: true },
  ).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not create a member's provider folders.", {
        personId,
        reason: error.reason._tag,
      }),
    ),
  );
});

const nameKey = (windows: boolean) => (name: string) => (windows ? name.toUpperCase() : name);

/**
 * Set in every member process and never in the owner's, so a host's shell start-up files can skip
 * loading the owner's keys. Neither the env file nor the instance config can change or unset it.
 */
export const PERSON_MARKER = "STOKE_PERSON_ID";

/**
 * What a member-bound instance runs with: the instance's own variables, kept first where the
 * registry matches a live instance's secrets by position, the owner's inherited credentials
 * unset, the person's CLI config paths, the member's env file, then the person marker.
 */
export const personInstanceEnvironment = Effect.fn("PersonEnvironment.instanceEnvironment")(
  function* (
    folders: PeopleFolders,
    personId: PersonId,
    configured: ResolvedProviderInstanceEnvironment,
  ) {
    yield* ensureHomes(folders, personId);
    const file = yield* readEnvFile(folders, personId);
    const windows = (yield* HostProcess.Platform) === "win32";
    const key = nameKey(windows);
    const own = new Set([...configured, ...file].map(({ name }) => key(name)));
    const paths = Object.entries(personConfigPaths(folders, personId))
      .filter(([name]) => !own.has(key(name)))
      .map(([name, value]) => ({ name, value, sensitive: false }));
    const kept = new Set([...own, ...paths.map(({ name }) => key(name))]);
    const environment: ResolvedProviderInstanceEnvironment = [
      ...configured,
      ...ownerCredentialNames(yield* HostProcess.Environment, windows)
        .filter((name) => !kept.has(key(name)))
        .map((name) => ({ name, value: "", sensitive: false, unset: true as const })),
      ...paths,
      ...file.map(({ name, value }) => ({ name, value, sensitive: true })),
      // Last, so it wins over anything above that names it.
      { name: PERSON_MARKER, value: personId, sensitive: false },
    ];
    return environment;
  },
);

/**
 * A member's terminals: their Claude and Codex homes (so `claude` and `codex login` sign in as
 * them), their CLI config paths, their env file, and none of the owner's inherited credentials.
 */
export const personTerminalEnvironment = Effect.fn("PersonEnvironment.terminalEnvironment")(
  function* (folders: PeopleFolders, personId: PersonId) {
    yield* ensureHomes(folders, personId);
    const env: Record<string, string> = {
      CLAUDE_CONFIG_DIR: folders.home(personId, HOME_FOLDERS.claudeAgent),
      CODEX_HOME: folders.home(personId, HOME_FOLDERS.codex),
      ...personConfigPaths(folders, personId),
    };
    const windows = (yield* HostProcess.Platform) === "win32";
    const key = nameKey(windows);
    for (const { name, value } of yield* readEnvFile(folders, personId)) {
      if (key(name) !== PERSON_MARKER) env[name] = value;
    }
    env[PERSON_MARKER] = personId;
    const set = new Set(Object.keys(env).map(key));
    return {
      env,
      unset: ownerCredentialNames(yield* HostProcess.Environment, windows).filter(
        (name) => !set.has(key(name)),
      ),
    };
  },
);

/** Where a member's Git credential helper reads their token from; never on a command line. */
const GIT_TOKEN_VARIABLE = "STOKE_GIT_TOKEN";
const GIT_TOKEN_HELPER = `!f() { test "$1" = get || return 0; echo username=x-access-token; echo "password=$${GIT_TOKEN_VARIABLE}"; }; f`;
const GIT_IDENTITY = [
  ["GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"],
  ["GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"],
] as const;

/**
 * A member's Git commands, such as the commit and push buttons': their terminal environment
 * without the owner's credentials, no helper, askpass or SSH key of the owner's, and GitHub over
 * HTTPS on their own GH_TOKEN or GITHUB_TOKEN. Their env file's GIT_AUTHOR_NAME and EMAIL sign the
 * commits. Without a token they may still commit, but not push.
 */
export const personGitPolicy = Effect.fn("PersonEnvironment.gitPolicy")(function* (
  folders: PeopleFolders,
  personId: PersonId,
  /** Their github.com token, when the caller already knows how to read it. */
  gitHubToken?: Effect.Effect<Option.Option<Redacted.Redacted<string>>>,
) {
  const file = yield* readEnvFile(folders, personId);
  const windows = (yield* HostProcess.Platform) === "win32";
  const key = nameKey(windows);
  const token = yield* gitHubToken ?? personGitHubToken(folders, personId, "github.com");
  const env: Record<string, string | undefined> = Object.fromEntries(
    ownerCredentialNames(yield* HostProcess.Environment, windows).map((name) => [name, undefined]),
  );
  Object.assign(env, personConfigPaths(folders, personId));
  for (const { name, value } of file) if (key(name) !== PERSON_MARKER) env[name] = value;
  for (const [author, committer] of GIT_IDENTITY) {
    if (env[author] !== undefined && env[committer] === undefined) env[committer] = env[author];
  }
  Object.assign(env, {
    GIT_TERMINAL_PROMPT: "0",
    // Empty, so Git asks neither these nor `core.askPass`, which could hold the owner's sign-in.
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    // The owner's SSH keys sit in the shared home, so a member's Git never uses SSH.
    GIT_SSH: undefined,
    GIT_SSH_COMMAND: "false",
    [GIT_TOKEN_VARIABLE]: Option.isSome(token) ? Redacted.value(token.value) : undefined,
    [PERSON_MARKER]: personId,
  });
  const policy: PersonGitPolicy = {
    env,
    config: [
      // Empty first: drops every helper the owner's config set, URL-specific ones included.
      ["credential.helper", ""],
      ...(Option.isSome(token)
        ? ([["credential.https://github.com.helper", GIT_TOKEN_HELPER]] as const)
        : []),
      ["url.https://github.com/.insteadOf", "git@github.com:"],
      ["url.https://github.com/.insteadOf", "ssh://git@github.com/"],
    ],
    ...(Option.isSome(token)
      ? {}
      : {
          pushRefusal: `Pushing needs your own GitHub token. Ask the environment's owner to put GH_TOKEN in your env file (people/${personId}/env on the server), so the push is not made with the owner's sign-in.`,
        }),
  };
  return policy;
});
