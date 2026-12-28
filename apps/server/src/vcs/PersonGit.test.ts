import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { PersonId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ActingMember from "../people/ActingMember.ts";
import { peopleFolders, personGitPolicy } from "../people/PersonEnvironment.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as PersonGit from "./PersonGit.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-person-git-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const joelene = PersonId.make("0d6f7a52-3b1e-4c1a-9d1e-6a4f1f3f2c11");

// The owner's sign-ins, as `gh auth setup-git` and a global helper leave them.
const OWNER_GITCONFIG = [
  "[credential]",
  '\thelper = "!f() { echo username=owner; echo password=owner-global; }; f"',
  '[credential "https://github.com"]',
  '\thelper = "!f() { echo username=owner; echo password=owner-gh; }; f"',
  "[user]",
  "\tname = Owner",
  "\temail = owner@example.com",
  "",
].join("\n");

it.layer(layer)("a member's Git", (it) => {
  it.effect("asks GitHub only for the member's token and refuses a push without one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-person-git-home-" });
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-person-git-state-" });
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-person-git-repo-" });
      yield* fs.writeFileString(path.join(home, ".gitconfig"), OWNER_GITCONFIG);
      const folders = peopleFolders(path, stateDir);
      yield* fs.makeDirectory(path.dirname(folders.envFile(joelene)), { recursive: true });
      const env = {
        ...(yield* HostProcess.Environment),
        HOME: home,
        XDG_CONFIG_HOME: home,
        GIT_CONFIG_NOSYSTEM: "1",
        GH_TOKEN: "owner-env",
      };
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const asMember = (contents: string) =>
        Effect.provideService(
          PersonGit.PersonGit,
          fs
            .writeFileString(folders.envFile(joelene), contents)
            .pipe(Effect.orDie, Effect.andThen(personGitPolicy(folders, joelene))),
        );
      const run = (args: ReadonlyArray<string>, stdin?: string) =>
        driver
          .execute({
            operation: "PersonGit.test",
            cwd,
            args,
            allowNonZeroExit: true,
            ...(stdin === undefined ? {} : { stdin }),
          })
          .pipe(Effect.provideService(HostProcess.Environment, env));
      const fill = () =>
        run(["credential", "fill"], "protocol=https\nhost=github.com\n\n").pipe(
          Effect.map((result) => result.stdout),
        );
      yield* run(["init", "-q"]);

      expect(yield* fill()).toContain("password=owner-");
      const member = yield* fill().pipe(
        asMember(
          "GH_TOKEN=member-token\nGIT_AUTHOR_NAME=Joelene\nGIT_AUTHOR_EMAIL=j@example.com\n",
        ),
      );
      expect(member).toContain("username=x-access-token");
      expect(member).toContain("password=member-token");
      expect(member).not.toContain("owner");
      const identity = yield* run(["var", "GIT_COMMITTER_IDENT"]).pipe(
        asMember(
          "GH_TOKEN=member-token\nGIT_AUTHOR_NAME=Joelene\nGIT_AUTHOR_EMAIL=j@example.com\n",
        ),
      );
      expect(identity.stdout).toContain("Joelene <j@example.com>");
      // No token: no helper answers at all, and a push stops before Git starts.
      expect(yield* fill().pipe(asMember(""))).not.toContain("password=");
      const refused = yield* driver
        .execute({ operation: "PersonGit.test.push", cwd, args: ["push"], pushes: true })
        .pipe(asMember(""), Effect.provideService(HostProcess.Environment, env), Effect.flip);
      expect(refused.detail).toContain("Pushing needs your own GitHub token");
    }),
  );

  it.effect("gives a member's call that reaches a remote their policy when none was set", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-person-git-repo-" });
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const run = (args: ReadonlyArray<string>, pushes?: true) =>
        driver.execute({
          operation: "PersonGit.test",
          cwd,
          args,
          allowNonZeroExit: true,
          ...(pushes === undefined ? {} : { pushes }),
        });
      const asJoelene = Effect.provideService(ActingMember.ActingMember, {
        personId: joelene,
        gitHubToken: () => Effect.succeedNone,
      });
      yield* run(["init", "-q"]);
      yield* run(["remote", "add", "origin", "git@github.com:acme/private.git"]);
      const getUrl = run(["-c", "core.quotePath=false", "ls-remote", "--get-url", "origin"]);
      const url = (effect: typeof getUrl) =>
        effect.pipe(Effect.map((result) => result.stdout.trim()));

      // The owner reaches the remote as configured; a member only over HTTPS, without SSH keys.
      expect(yield* url(getUrl)).toBe("git@github.com:acme/private.git");
      expect(yield* url(getUrl.pipe(asJoelene))).toBe("https://github.com/acme/private.git");
      // With no token in their env file, their push stops before Git starts.
      const refused = yield* run(["push", "origin", "HEAD"], true).pipe(asJoelene, Effect.flip);
      expect(refused.detail).toContain("Pushing needs your own GitHub token");
      // Shared work a member's call starts runs as the server.
      expect(yield* url(getUrl.pipe(ActingMember.asServer, asJoelene))).toBe(
        "git@github.com:acme/private.git",
      );
    }),
  );
});
