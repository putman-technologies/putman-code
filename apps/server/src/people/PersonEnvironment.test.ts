import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { PersonId, ProviderDriverKind, type ProviderInstanceConfig } from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  peopleFolders,
  personInstanceEnvironment,
  personTerminalEnvironment,
  unboundDriverReason,
  withEnvFiles,
  withPersonHomes,
} from "./PersonEnvironment.ts";

const joelene = PersonId.make("0d6f7a52-3b1e-4c1a-9d1e-6a4f1f3f2c11");

// What the server inherited: the owner's cloud keys and sign-ins, and ordinary settings.
const ownerEnvironment = {
  PATH: "/usr/bin",
  HOME: "/home/owner",
  AWS_ACCESS_KEY_ID: "owner-access-key",
  AWS_SECRET_ACCESS_KEY: "owner-secret",
  CLOUDFLARE_API_TOKEN: "owner-cloudflare",
  GH_TOKEN: "owner-github",
  CLAUDE_CONFIG_DIR: "/home/owner/.claude",
  SSH_AUTH_SOCK: "/tmp/ssh-owner/agent.1",
  BASH_ENV: "/home/owner/.config/cloudflare/bash_env",
  GOOGLE_APPLICATION_CREDENTIALS: "/home/owner/gcp.json",
  AZURE_CLIENT_SECRET: "owner-azure",
  OPENROUTER_API_KEY: "owner-openrouter",
  STRIPE_SECRET_KEY: "owner-stripe",
};

// Where each CLI keeps its sign-ins, inside the person's folder.
const configPaths = (stateDir: string) => {
  const person = `${stateDir}/people/${joelene}`;
  return {
    GH_CONFIG_DIR: `${person}/gh`,
    AWS_SHARED_CREDENTIALS_FILE: `${person}/aws/credentials`,
    AWS_CONFIG_FILE: `${person}/aws/config`,
    CLOUDSDK_CONFIG: `${person}/gcloud`,
    AZURE_CONFIG_DIR: `${person}/azure`,
    KUBECONFIG: `${person}/kube/config`,
    DOCKER_CONFIG: `${person}/docker`,
  };
};

const withState = <A, E>(
  run: (input: {
    readonly stateDir: string;
    readonly folders: ReturnType<typeof peopleFolders>;
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-person-env-" });
    return yield* run({ stateDir, folders: peopleFolders(path, stateDir) });
  }).pipe(
    Effect.scoped,
    Effect.provideService(HostProcess.Environment, ownerEnvironment),
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provide(NodeServices.layer),
  );

const writeEnvFile = (folders: ReturnType<typeof peopleFolders>, contents: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = folders.envFile(joelene);
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, contents, { mode: 0o600 });
  });

it.effect("gives a member's Claude and Codex instances their own sign-in folders", () =>
  withState(({ stateDir, folders }) =>
    Effect.sync(() => {
      const owner: ProviderInstanceConfig = { driver: ProviderDriverKind.make("claudeAgent") };
      const claude: ProviderInstanceConfig = { ...owner, personId: joelene };
      const sharedCodexHome: ProviderInstanceConfig = {
        driver: ProviderDriverKind.make("codex"),
        personId: joelene,
        config: { homePath: "/srv/codex" },
      };
      const cursor: ProviderInstanceConfig = {
        driver: ProviderDriverKind.make("cursor"),
        personId: joelene,
      };

      expect(withPersonHomes(owner, folders)).toBe(owner);
      expect(withPersonHomes(claude, folders).config).toEqual({
        homePath: `${stateDir}/people/${joelene}/claude`,
      });
      expect(withPersonHomes(sharedCodexHome, folders).config).toEqual({
        homePath: "/srv/codex",
        shadowHomePath: `${stateDir}/people/${joelene}/codex`,
      });
      expect(withPersonHomes(cursor, folders)).toBe(cursor);
    }),
  ),
);

it("runs no person's instance of a driver that would use the owner's sign-ins", () => {
  const driver = ProviderDriverKind.make;
  expect(unboundDriverReason(driver("claudeAgent"), joelene)).toBeUndefined();
  expect(unboundDriverReason(driver("codex"), joelene)).toBeUndefined();
  expect(unboundDriverReason(driver("cursor"), undefined)).toBeUndefined();
  expect(unboundDriverReason(driver("cursor"), joelene)).toContain("owner's sign-ins");
});

it.effect("tells the owner where each member's env file is", () =>
  withState(({ stateDir, folders }) =>
    Effect.sync(() => {
      expect(
        withEnvFiles(folders, {
          revision: 3,
          people: [{ personId: joelene, name: "Joelene" }],
        }),
      ).toEqual({
        revision: 3,
        people: [
          { personId: joelene, name: "Joelene", envFile: `${stateDir}/people/${joelene}/env` },
        ],
      });
    }),
  ),
);

it.effect("keeps a strange person id inside the people folder", () =>
  withState(({ stateDir, folders }) =>
    Effect.sync(() => {
      expect(folders.envFile(PersonId.make("../../etc"))).toBe(
        `${stateDir}/people/${Buffer.from("../../etc").toString("base64url")}/env`,
      );
    }),
  ),
);

it.effect("runs a member's agents on their env file, with none of the owner's credentials", () =>
  withState(({ stateDir, folders }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* writeEnvFile(
        folders,
        "AWS_ACCESS_KEY_ID=member-access-key\nAWS_SECRET_ACCESS_KEY=member-secret\nAWS_REGION=us-east-1\n",
      );

      const environment = yield* personInstanceEnvironment(folders, joelene, [
        { name: "FEATURE_FLAG", value: "on", sensitive: false },
      ]);
      const spawned = yield* mergeProviderInstanceEnvironment(environment, ownerEnvironment);

      expect(spawned).toEqual({
        PATH: "/usr/bin",
        HOME: "/home/owner",
        FEATURE_FLAG: "on",
        ...configPaths(stateDir),
        AWS_ACCESS_KEY_ID: "member-access-key",
        AWS_SECRET_ACCESS_KEY: "member-secret",
        AWS_REGION: "us-east-1",
        STOKE_PERSON_ID: joelene,
      });
      expect(environment.filter(({ unset }) => unset === true).map(({ name }) => name)).toEqual([
        "CLOUDFLARE_API_TOKEN",
        "GH_TOKEN",
        "CLAUDE_CONFIG_DIR",
        "SSH_AUTH_SOCK",
        "BASH_ENV",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "AZURE_CLIENT_SECRET",
        "OPENROUTER_API_KEY",
        "STRIPE_SECRET_KEY",
      ]);
      // File values are secrets: the registry never shows them back.
      expect(
        environment
          .filter(({ name }) => name.startsWith("AWS_") && !name.endsWith("_FILE"))
          .every((v) => v.sensitive),
      ).toBe(true);
      expect(yield* fs.exists(`${stateDir}/people/${joelene}/claude`)).toBe(true);
      expect(yield* fs.exists(`${stateDir}/people/${joelene}/codex`)).toBe(true);
    }),
  ),
);

it.effect("still drops the owner's credentials when a member has no env file", () =>
  withState(({ stateDir, folders }) =>
    Effect.gen(function* () {
      const environment = yield* personInstanceEnvironment(folders, joelene, []);
      const spawned = yield* mergeProviderInstanceEnvironment(environment, ownerEnvironment);

      expect(spawned).toEqual({
        PATH: "/usr/bin",
        HOME: "/home/owner",
        ...configPaths(stateDir),
        STOKE_PERSON_ID: joelene,
      });
    }),
  ),
);

it.effect("opens a member's terminals on their own homes and env file", () =>
  withState(({ stateDir, folders }) =>
    Effect.gen(function* () {
      yield* writeEnvFile(folders, "AWS_PROFILE=joelene\n");

      const terminal = yield* personTerminalEnvironment(folders, joelene);

      expect(terminal.env).toEqual({
        CLAUDE_CONFIG_DIR: `${stateDir}/people/${joelene}/claude`,
        CODEX_HOME: `${stateDir}/people/${joelene}/codex`,
        ...configPaths(stateDir),
        AWS_PROFILE: "joelene",
        STOKE_PERSON_ID: joelene,
      });
      expect(terminal.unset).toEqual([
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "CLOUDFLARE_API_TOKEN",
        "GH_TOKEN",
        "SSH_AUTH_SOCK",
        "BASH_ENV",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "AZURE_CLIENT_SECRET",
        "OPENROUTER_API_KEY",
        "STRIPE_SECRET_KEY",
      ]);
    }),
  ),
);

it.effect("unsets the owner's private keys and service DSNs too", () =>
  withState(({ folders }) =>
    Effect.gen(function* () {
      const terminal = yield* personTerminalEnvironment(folders, joelene).pipe(
        Effect.provideService(HostProcess.Environment, {
          PATH: "/usr/bin",
          GITHUB_APP_PRIVATE_KEY: "owner-app-key",
          SENTRY_DSN: "https://owner@sentry.example/1",
          DATABASE_DSN: "postgres://owner:secret@db/app",
        }),
      );

      expect(terminal.unset).toEqual(["GITHUB_APP_PRIVATE_KEY", "SENTRY_DSN", "DATABASE_DSN"]);
    }),
  ),
);

// Shell start-up files read STOKE_PERSON_ID to skip the owner's keys, so a member must not clear it.
it.effect(
  "marks every member process with the person, whatever the env file or instance says",
  () =>
    withState(({ folders }) =>
      Effect.gen(function* () {
        yield* writeEnvFile(folders, "STOKE_PERSON_ID=\n");

        const instance = yield* personInstanceEnvironment(folders, joelene, [
          { name: "STOKE_PERSON_ID", value: "", sensitive: false, unset: true },
        ]);
        const spawned = yield* mergeProviderInstanceEnvironment(instance, {
          ...ownerEnvironment,
          STOKE_PERSON_ID: "someone-else",
        });
        const terminal = yield* personTerminalEnvironment(folders, joelene).pipe(
          Effect.provideService(HostProcess.Environment, {
            ...ownerEnvironment,
            STOKE_PERSON_ID: "someone-else",
          }),
        );

        expect(spawned.STOKE_PERSON_ID).toBe(joelene);
        expect(terminal.env.STOKE_PERSON_ID).toBe(joelene);
        expect(terminal.unset).not.toContain("STOKE_PERSON_ID");
      }),
    ),
);
