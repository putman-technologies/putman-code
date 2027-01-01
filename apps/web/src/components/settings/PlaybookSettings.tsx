import { useAtomValue } from "@effect/atom-react";
import {
  playbookErrorMessage,
  playbookSyncErrorMessage,
} from "@t3tools/client-runtime/state/playbook";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessReadScope,
  type AuthSessionId,
  type EnvironmentId,
  PLAYBOOK_LIMITS,
  PLAYBOOK_REPOSITORY_PATTERN,
  type PlaybookAccessPolicy,
  type PlaybookAdminOverview,
  type PlaybookConfig,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { authEnvironment } from "~/state/auth";
import { playbook } from "~/state/playbook";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp } from "~/timestampFormat";

import { PlaybookListSkeleton, PlaybookQueryError } from "../playbook/PlaybookAssessments";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Switch } from "../ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { toastManager } from "../ui/toast";
import { clientSessionPrimaryLabel } from "./AuthorizedClientsSettings";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

const BLOCK = "grid gap-3 px-3 py-3 sm:px-4";

/**
 * Where the server reads the Engineering Playbook from and who may use it. Only administrators
 * (settings and access writes) see this page; the server checks the same pair on every call.
 */
export function PlaybookSettingsPanel() {
  const gt = useGT();
  const { environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const admin = useAtomValue(playbook.configure.permissionAtom(environmentId));
  return (
    <SettingsPageContainer>
      <SettingsSection
        id="playbook"
        title={gt`Engineering Playbook`}
        description={gt`A library of reviewed prompts kept in a private repository on GitHub, Forgejo or Gitea. The server reads it with its existing sign-in for that host, so no token is stored for it here, and prompts never ship in the app. Prompt changes go through reviewed pull requests in that repository.`}
      >
        {environmentId === null ? (
          <p className={`${BLOCK} text-sm text-muted-foreground`}>
            {gt`Connect to an environment to set up its playbook.`}
          </p>
        ) : !admin ? (
          <p className={`${BLOCK} text-sm text-muted-foreground`}>
            {gt`Only an administrator of this server can set up its playbook.`}
          </p>
        ) : (
          <PlaybookAdmin key={environmentId} environmentId={environmentId} />
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function PlaybookAdmin({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const query = useEnvironmentQuery(playbook.adminOverview({ environmentId, input: {} }));
  if (query.data === null) {
    return query.error !== null ? (
      <PlaybookQueryError failure={query.failure} onRetry={query.refresh} />
    ) : (
      <PlaybookListSkeleton />
    );
  }
  return (
    <>
      {/* A saved config comes back as a new overview, which starts the form from it. */}
      <PlaybookConfigForm
        key={JSON.stringify(query.data.config)}
        environmentId={environmentId}
        config={query.data.config}
      />
      <PlaybookSyncBlock environmentId={environmentId} overview={query.data} />
      <PlaybookUsageBlock overview={query.data} />
    </>
  );
}

function PlaybookConfigForm({
  environmentId,
  config,
}: {
  readonly environmentId: EnvironmentId;
  readonly config: PlaybookConfig;
}) {
  const gt = useGT();
  const m = useMessages();
  const configure = useAtomCommand(playbook.configure, { reportFailure: false });
  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const [repository, setRepository] = useState(config.repository ?? "");
  const [host, setHost] = useState(config.host);
  const [ref, setRef] = useState(config.ref);
  const [accessPolicy, setAccessPolicy] = useState<PlaybookAccessPolicy>(config.accessPolicy);
  const [allowed, setAllowed] = useState<ReadonlySet<AuthSessionId>>(
    new Set(config.allowedSessionIds),
  );
  const [allowDraftRuns, setAllowDraftRuns] = useState(config.allowDraftRuns);
  const [saving, setSaving] = useState(false);
  const access = useEnvironmentQuery(
    accessPolicy === "selected" && canReadAccess
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : null,
  );
  const sessions =
    access.data?.type === "snapshot"
      ? access.data.payload.clientSessions.filter((session) => !session.current)
      : [];
  const known = new Set(sessions.map((session) => session.sessionId));
  const unpaired = [...allowed].filter((sessionId) => !known.has(sessionId));
  const trimmedRepository = repository.trim();
  const repositoryValid =
    trimmedRepository === "" || PLAYBOOK_REPOSITORY_PATTERN.test(trimmedRepository);
  const canSave =
    repositoryValid &&
    host.trim().length > 0 &&
    ref.trim().length > 0 &&
    allowed.size <= PLAYBOOK_LIMITS.allowedSessions &&
    !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const result = await configure({
      environmentId,
      input: {
        repository: trimmedRepository === "" ? null : trimmedRepository,
        host: host.trim().toLowerCase(),
        ref: ref.trim(),
        accessPolicy,
        allowedSessionIds: accessPolicy === "selected" ? [...allowed] : [],
        allowDraftRuns,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        toastManager.add({
          type: "error",
          title: gt`The playbook settings weren't saved`,
          description: playbookErrorMessage(squashAtomCommandFailure(result), m),
        });
      return;
    }
    toastManager.add({ type: "success", title: gt`Playbook settings saved` });
  };

  const toggleSession = (sessionId: AuthSessionId, on: boolean) => {
    const next = new Set(allowed);
    if (on) next.add(sessionId);
    else next.delete(sessionId);
    setAllowed(next);
  };

  return (
    <form
      className={BLOCK}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5 sm:col-span-3">
          <Label htmlFor="playbook-repository">{gt`Repository`}</Label>
          <Input
            id="playbook-repository"
            placeholder="owner/engineering-playbook"
            maxLength={201}
            value={repository}
            aria-invalid={!repositoryValid}
            onChange={(event) => setRepository(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {repositoryValid
              ? gt`owner/name of the private repository. Leave blank to turn the playbook off.`
              : gt`Use the owner/name form, such as acme/engineering-playbook.`}
          </p>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="playbook-host">{gt`Host`}</Label>
          <Input
            id="playbook-host"
            maxLength={253}
            value={host}
            onChange={(event) => setHost(event.target.value)}
          />
        </div>
        <div className="grid gap-1.5 sm:col-span-2">
          <Label htmlFor="playbook-ref">{gt`Branch or tag`}</Label>
          <Input
            id="playbook-ref"
            maxLength={200}
            value={ref}
            onChange={(event) => setRef(event.target.value)}
          />
        </div>
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{gt`Who can use it`}</legend>
        <RadioGroup
          aria-label={gt`Who can use it`}
          value={accessPolicy}
          onValueChange={(value) => {
            if (value === "everyone" || value === "selected" || value === "admins")
              setAccessPolicy(value);
          }}
        >
          <label className="flex cursor-pointer items-start gap-3 text-sm">
            <Radio value="admins" className="mt-0.5" />
            <span>
              <T>
                Administrators only <span className="text-muted-foreground">(default)</span>
              </T>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-3 text-sm">
            <Radio value="selected" className="mt-0.5" />
            <span>{gt`Administrators and the devices chosen below`}</span>
          </label>
          <label className="flex cursor-pointer items-start gap-3 text-sm">
            <Radio value="everyone" className="mt-0.5" />
            <span>{gt`Every device that can read threads on this server`}</span>
          </label>
        </RadioGroup>
        <p className="text-xs text-muted-foreground">
          {gt`Other devices are told only that no playbook is available, whether or not one is set up.`}
        </p>
      </fieldset>

      {accessPolicy === "selected" ? (
        <div className="grid gap-2">
          <span className="text-sm font-medium">{gt`Devices`}</span>
          {!canReadAccess ? (
            <p className="text-sm text-muted-foreground">
              {gt`This device can't list paired devices.`}
            </p>
          ) : access.data === null ? (
            access.error !== null ? (
              <p role="alert" className="text-sm text-muted-foreground">
                {access.error}
              </p>
            ) : (
              <PlaybookListSkeleton />
            )
          ) : sessions.length === 0 && unpaired.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {gt`No other devices are paired with this server.`}
            </p>
          ) : (
            <ul className="grid gap-1.5">
              {sessions.map((session) => (
                <li key={session.sessionId}>
                  <label className="flex cursor-pointer items-center gap-3 text-sm">
                    <Checkbox
                      checked={allowed.has(session.sessionId)}
                      onCheckedChange={(on) => toggleSession(session.sessionId, on === true)}
                    />
                    <span className="min-w-0 truncate">{clientSessionPrimaryLabel(session)}</span>
                    <span className="text-xs text-muted-foreground">{session.subject}</span>
                  </label>
                </li>
              ))}
              {unpaired.map((sessionId) => (
                <li key={sessionId}>
                  <label className="flex cursor-pointer items-center gap-3 text-sm">
                    <Checkbox
                      checked
                      onCheckedChange={(on) => toggleSession(sessionId, on === true)}
                    />
                    <span className="text-muted-foreground">
                      {gt`A device that is no longer paired`}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <label className="flex items-start justify-between gap-4 text-sm">
        <span className="grid gap-0.5">
          <span className="font-medium">{gt`Let non-administrators run workflows in review`}</span>
          <span className="text-xs text-muted-foreground">
            {gt`Administrators can always run them after acknowledging they are still in review.`}
          </span>
        </span>
        <Switch
          checked={allowDraftRuns}
          onCheckedChange={(checked) => setAllowDraftRuns(Boolean(checked))}
          aria-label={gt`Let non-administrators run workflows in review`}
        />
      </label>

      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={!canSave}>
          {saving ? gt`Saving…` : gt`Save`}
        </Button>
      </div>
    </form>
  );
}

function PlaybookSyncBlock({
  environmentId,
  overview,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: PlaybookAdminOverview;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const sync = useAtomCommand(playbook.sync, { reportFailure: false });
  const [syncing, setSyncing] = useState(false);
  const running = syncing || overview.sync.running;

  const runSync = async () => {
    setSyncing(true);
    const result = await sync({ environmentId, input: {} });
    setSyncing(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result))
      toastManager.add({
        type: "error",
        title: gt`The playbook didn't sync`,
        description: playbookErrorMessage(squashAtomCommandFailure(result), m),
      });
  };

  return (
    <div className={BLOCK}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="grid min-w-0 flex-1 gap-0.5 text-sm">
          <span className="font-medium">{gt`Sync`}</span>
          <span className="text-xs text-muted-foreground">
            {overview.sync.lastSuccessAt === null ? (
              <T>Never synced.</T>
            ) : overview.revision === null ? (
              <T>
                Last synced{" "}
                <Var>{formatDateTimeTimestamp(overview.sync.lastSuccessAt, timestampFormat)}</Var>
              </T>
            ) : (
              <T>
                Last synced{" "}
                <Var>{formatDateTimeTimestamp(overview.sync.lastSuccessAt, timestampFormat)}</Var>{" "}
                at <Var>{overview.revision.commit.slice(0, 12)}</Var> (catalog{" "}
                <Var>{overview.revision.catalogVersion}</Var>)
              </T>
            )}
          </span>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={running || overview.config.repository === null}
          onClick={() => void runSync()}
        >
          <RefreshCwIcon aria-hidden />
          {running ? gt`Syncing…` : gt`Sync now`}
        </Button>
      </div>
      {overview.sync.lastError !== null ? (
        <p role="alert" className="text-sm text-warning-foreground">
          {playbookSyncErrorMessage(overview.sync.lastError.code, m)}
        </p>
      ) : null}
      {overview.warnings.length > 0 ? (
        <div className="grid gap-1">
          <span className="text-xs font-medium text-muted-foreground">{gt`Catalog warnings`}</span>
          <ul className="grid gap-0.5 text-xs text-warning-foreground">
            {overview.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {overview.syncLog.length > 0 ? (
        <div className="grid gap-1">
          <span className="text-xs font-medium text-muted-foreground">{gt`Recent syncs`}</span>
          <ul className="grid gap-0.5 text-xs">
            {overview.syncLog.map((entry) => (
              <li
                key={`${entry.at}:${entry.outcome}`}
                className={
                  entry.outcome === "failed"
                    ? "text-destructive-foreground"
                    : "text-muted-foreground"
                }
              >
                {formatDateTimeTimestamp(entry.at, timestampFormat)} ·{" "}
                {entry.outcome === "updated"
                  ? gt`Updated to ${{ commit: (entry.commit ?? "").slice(0, 12) }}`
                  : entry.outcome === "unchanged"
                    ? gt`No changes`
                    : entry.code !== null
                      ? playbookSyncErrorMessage(entry.code, m)
                      : gt`Failed`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function PlaybookUsageBlock({ overview }: { readonly overview: PlaybookAdminOverview }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <div className={BLOCK}>
      <span className="text-sm font-medium">{gt`Usage`}</span>
      {overview.usage.length === 0 ? (
        <p className="text-sm text-muted-foreground">{gt`No workflow has been run yet.`}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{gt`Workflow`}</TableHead>
              <TableHead className="text-end">{gt`Runs`}</TableHead>
              <TableHead className="text-end">{gt`Last 30 days`}</TableHead>
              <TableHead className="text-end">{gt`People`}</TableHead>
              <TableHead className="text-end">{gt`Completed`}</TableHead>
              <TableHead className="text-end">{gt`Failed`}</TableHead>
              <TableHead>{gt`Last used`}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {overview.usage.map((row) => (
              <TableRow key={row.workflowId}>
                <TableCell>
                  <span className="text-xs text-muted-foreground">{row.workflowId}</span>{" "}
                  {row.workflowTitle}
                </TableCell>
                <TableCell className="text-end">{row.total}</TableCell>
                <TableCell className="text-end">{row.last30Days}</TableCell>
                <TableCell className="text-end">{row.people}</TableCell>
                <TableCell className="text-end">{row.completed}</TableCell>
                <TableCell className="text-end">{row.failed}</TableCell>
                <TableCell>
                  {row.lastUsedAt === null
                    ? gt({ context: "workflow never used" })`Never`
                    : formatDateTimeTimestamp(row.lastUsedAt, timestampFormat)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
