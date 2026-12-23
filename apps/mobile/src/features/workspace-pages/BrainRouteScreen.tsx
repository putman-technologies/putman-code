import { useAtomValue } from "@effect/atom-react";
import {
  secondBrainBacklinks,
  secondBrainConflictNote,
  secondBrainDraftKey,
  secondBrainDrafts,
  secondBrainErrorMessage,
  secondBrainNoteNodeId,
} from "@t3tools/client-runtime/state/second-brain";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  ProjectId,
  SecondBrainGraph,
  SecondBrainNote,
} from "@t3tools/contracts";
import { secondBrainLinks } from "@t3tools/shared/secondBrainLinks";
import { StackActions, useNavigation } from "@react-navigation/native";
import * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react-native";
import { use, useRef, useState } from "react";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { Pressable, View } from "react-native";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { secondBrain } from "../../state/secondBrain";
import { SettingsScreen } from "../settings/components/SettingsScreen";

const ALL = "all";
const projectKey = (project: EnvironmentProject) =>
  JSON.stringify([project.environmentId, project.id]);

/** Runs a Second Brain edit; resolves to its value, or to null after an alert says why. */
async function run<W, A, E>(
  command: AtomCommand<W, A, E>,
  target: W,
  failureTitle: string,
  resolve: ReturnType<typeof useMessages>,
): Promise<A | null> {
  const result = await runAtomCommand(appAtomRegistry, command, target, { reportFailure: false });
  if (result._tag === "Success") return result.value;
  if (!isAtomCommandInterrupted(result))
    Dialog.alert(failureTitle, secondBrainErrorMessage(squashAtomCommandFailure(result), resolve));
  return null;
}

/** The Brain tab, and the same page opened from a link. */
export function BrainRouteScreen(props: { readonly workspace?: boolean }) {
  const gt = useGT();
  // A hidden iOS tab slot builds only its header.
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  const projects = useProjects().filter((p) => p.secondBrainEnabled && !p.isScratch);
  const { environments } = useEnvironments();
  const [selected, setSelected] = useState("");
  const [openNote, setOpenNote] = useState<string | null>(null);
  const supportsNotes = (p: EnvironmentProject) =>
    environments.find((e) => e.environmentId === p.environmentId)?.serverConfig?.environment
      .capabilities.secondBrainNotes === true;
  const project =
    selected === ALL ? null : (projects.find((p) => projectKey(p) === selected) ?? projects[0]);
  const label = (p: EnvironmentProject) =>
    [
      p.title,
      environments.length > 1
        ? environments.find((e) => e.environmentId === p.environmentId)?.label
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <SettingsScreen title={gt`Second Brain`} workspaceRoot={props.workspace}>
      {headerOnly ? null : (
        <ScreenScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4">
          {projects.length === 0 ? (
            <AppText>
              {gt`Turn on “Save this project to Second Brain” in a project's settings. Its chats and attached files are saved here, and you can write linked notes about them.`}
            </AppText>
          ) : (
            <>
              <View className="flex-row flex-wrap gap-2">
                <Button
                  tone={project ? "secondary" : "contrast"}
                  size="compact"
                  label={gt`All projects`}
                  onPress={() => setSelected(ALL)}
                />
                {projects.map((p) => (
                  <Button
                    key={projectKey(p)}
                    tone={p === project ? "contrast" : "secondary"}
                    size="compact"
                    label={label(p)}
                    onPress={() => {
                      setOpenNote(null);
                      setSelected(projectKey(p));
                    }}
                  />
                ))}
              </View>
              {project && !supportsNotes(project) ? (
                <>
                  <AppText className="text-foreground-muted">
                    {gt`Update PutmanCode on this project's server to use notes, the map and search.`}
                  </AppText>
                  <Entries key={projectKey(project)} project={project} />
                </>
              ) : project ? (
                <ProjectBrain
                  key={projectKey(project) + openNote}
                  project={project}
                  initialNoteId={openNote}
                />
              ) : (
                <SearchAll
                  projects={projects.filter(supportsNotes)}
                  label={label}
                  onOpenNote={(p, noteId) => {
                    setOpenNote(noteId);
                    setSelected(projectKey(p));
                  }}
                />
              )}
            </>
          )}
        </ScreenScrollView>
      )}
    </SettingsScreen>
  );
}

function ProjectBrain({
  project,
  initialNoteId,
}: {
  readonly project: EnvironmentProject;
  readonly initialNoteId: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const [tab, setTab] = useState<"notes" | "saved">("notes");
  const [tag, setTag] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ noteId: string | null; title: string } | null>(
    initialNoteId ? { noteId: initialNoteId, title: "" } : null,
  );
  const target = { environmentId: project.environmentId, input: { projectId: project.id } };
  const result = useAtomValue(secondBrain.graph(target));
  if (result._tag === "Initial") return <AppText>{gt`Loading Second Brain…`}</AppText>;
  if (result._tag === "Failure")
    return (
      <>
        <AppText>{secondBrainErrorMessage(Cause.squash(result.cause), m)}</AppText>
        <Button
          label={gt`Retry`}
          onPress={() => appAtomRegistry.refresh(secondBrain.graph(target))}
        />
      </>
    );
  const graph = result.value;
  if (editing)
    return (
      <NoteEditor
        key={editing.noteId ?? `new:${editing.title}`}
        environmentId={project.environmentId}
        projectId={project.id}
        graph={graph}
        noteId={editing.noteId}
        initialTitle={editing.title}
        onClose={() => setEditing(null)}
        onOpenNote={(noteId, title) => setEditing({ noteId, title })}
      />
    );
  const tagged = tag
    ? new Set(
        graph.edges
          .filter((edge) => edge.kind === "tag" && edge.target === `tag:${tag}`)
          .map((edge) => edge.source),
      )
    : null;
  const notes = graph.nodes.filter(
    (node) => node.kind === "note" && !node.missing && (!tagged || tagged.has(node.id)),
  );
  const tags = graph.nodes.filter((node) => node.kind === "tag");
  const clear = () =>
    Dialog.confirm({
      title: gt`Clear Second Brain for ${{ project: project.title }}?`,
      message: gt`This deletes its saved chats, copied files and notes. Chats in the project do not change.`,
      confirmText: gt`Clear Second Brain`,
      destructive: true,
      onConfirm: () => void run(secondBrain.clear, target, gt`Could not clear Second Brain`, m),
    });
  return (
    <>
      <View className="flex-row gap-2">
        <Button
          size="compact"
          tone={tab === "notes" ? "contrast" : "secondary"}
          label={gt`Notes`}
          onPress={() => setTab("notes")}
        />
        <Button
          size="compact"
          tone={tab === "saved" ? "contrast" : "secondary"}
          label={gt`Saved chats`}
          onPress={() => setTab("saved")}
        />
      </View>
      {tab === "notes" ? (
        <>
          <Button
            tone="primary"
            icon="plus"
            label={gt`New note`}
            onPress={() => setEditing({ noteId: null, title: "" })}
          />
          {tags.length > 0 ? (
            <View className="flex-row flex-wrap gap-2">
              {tags.map((node) => (
                <Chip
                  key={node.id}
                  size="small"
                  label={"#" + node.label}
                  selected={tag === node.ref}
                  onPress={() => setTag(tag === node.ref ? null : node.ref)}
                />
              ))}
            </View>
          ) : null}
          {notes.length === 0 ? (
            <AppText className="text-foreground-muted">
              {gt`No notes yet. Notes link to each other with [[Note title]] and group with #tags.`}
            </AppText>
          ) : (
            notes.map((node) => (
              <Pressable
                key={node.id}
                accessibilityRole="button"
                onPress={() => setEditing({ noteId: node.ref, title: node.label })}
                className="rounded-2xl bg-grouped-card p-3 active:opacity-70"
              >
                <AppText numberOfLines={2}>{node.label}</AppText>
              </Pressable>
            ))
          )}
        </>
      ) : (
        <Entries project={project} />
      )}
      <Button tone="danger" label={gt`Clear Second Brain`} onPress={clear} />
    </>
  );
}

function NoteEditor({
  environmentId,
  projectId,
  graph,
  noteId,
  initialTitle,
  onClose,
  onOpenNote,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly graph: SecondBrainGraph;
  readonly noteId: string | null;
  readonly initialTitle: string;
  readonly onClose: () => void;
  readonly onOpenNote: (noteId: string | null, title: string) => void;
}) {
  if (noteId === null)
    return (
      <NoteForm
        saved={{ noteId: "", title: initialTitle, body: "" }}
        {...{ environmentId, projectId, graph, onClose, onOpenNote }}
      />
    );
  return (
    <NoteLoader noteId={noteId} {...{ environmentId, projectId, graph, onClose, onOpenNote }} />
  );
}

function NoteLoader({
  noteId,
  ...props
}: {
  readonly noteId: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly graph: SecondBrainGraph;
  readonly onClose: () => void;
  readonly onOpenNote: (noteId: string | null, title: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const result = useAtomValue(
    secondBrain.note({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, noteId },
    }),
  );
  if (result._tag === "Initial") return <AppText>{gt`Loading note…`}</AppText>;
  if (result._tag === "Failure")
    return (
      <>
        <AppText>{secondBrainErrorMessage(Cause.squash(result.cause), m)}</AppText>
        <Button label={gt`Back`} onPress={props.onClose} />
      </>
    );
  return <NoteForm saved={result.value} {...props} />;
}

interface NoteVersion {
  readonly title: string;
  readonly body: string;
  readonly updatedAt: string | null;
}

function NoteForm({
  saved,
  environmentId,
  projectId,
  graph,
  onClose,
  onOpenNote,
}: {
  /** The stored note, or one with an empty id for a note not created yet. */
  readonly saved: Pick<SecondBrainNote, "noteId" | "title" | "body"> &
    Partial<Pick<SecondBrainNote, "updatedAt">>;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly graph: SecondBrainGraph;
  readonly onClose: () => void;
  readonly onOpenNote: (noteId: string | null, title: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const isNew = saved.noteId === "";
  const draftKeyFor = (noteId: string | null) =>
    secondBrainDraftKey({ environmentId, projectId, noteId, title: saved.title });
  const draftKey = draftKeyFor(isNew ? null : saved.noteId);
  // Edits left unsaved when this note was last closed: going back keeps them for next time.
  const [restored] = useState(() => secondBrainDrafts.get(draftKey));
  // What is stored, and the version the edits build on: a restored draft keeps its own, so a
  // note that changed elsewhere meanwhile is caught by the save instead of overwritten.
  const [base, setBase] = useState<NoteVersion>({
    title: saved.title,
    body: saved.body,
    updatedAt: restored ? restored.baseUpdatedAt : (saved.updatedAt ?? null),
  });
  const [title, setTitle] = useState(restored?.title ?? saved.title);
  const [body, setBody] = useState(restored?.body ?? saved.body);
  const [busy, setBusy] = useState(false);
  const [showRestored, setShowRestored] = useState(restored !== null);
  // What the fields hold now, for a save that resolves after more typing.
  const latest = useRef({ title, body });
  /** Keeps unsaved fields as a draft, or drops the draft once they match what is stored. */
  const keepDraft = (
    fields: { readonly title: string; readonly body: string },
    against: NoteVersion,
  ) => {
    const unsaved = isNew
      ? fields.title.trim() !== "" || fields.body !== ""
      : fields.title !== against.title || fields.body !== against.body;
    if (unsaved) secondBrainDrafts.set(draftKey, { ...fields, baseUpdatedAt: against.updatedAt });
    else secondBrainDrafts.discard(draftKey);
  };
  const edit = (next: { readonly title?: string; readonly body?: string }) => {
    latest.current = { title: next.title ?? title, body: next.body ?? body };
    if (next.title !== undefined) setTitle(next.title);
    if (next.body !== undefined) setBody(next.body);
    keepDraft(latest.current, base);
  };
  /** Shows `note` as stored and forgets the edits, after a conflict or on Discard. */
  const resetTo = (note: NoteVersion) => {
    setBase(note);
    setTitle(note.title);
    setBody(note.body);
    latest.current = { title: note.title, body: note.body };
    setShowRestored(false);
    secondBrainDrafts.discard(draftKey);
  };
  /** Saves the fields. `over` is the stored note a conflict reported, to save over it on purpose. */
  const save = async (over?: SecondBrainNote) => {
    setBusy(true);
    const sent = { title, body };
    const baseUpdatedAt = over ? over.updatedAt : base.updatedAt;
    const result = await runAtomCommand(
      appAtomRegistry,
      secondBrain.saveNote,
      {
        environmentId,
        input: {
          projectId,
          noteId: isNew ? null : saved.noteId,
          ...sent,
          ...(isNew || baseUpdatedAt === null ? {} : { baseUpdatedAt }),
        },
      },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      const current = secondBrainConflictNote(error);
      if (current === null) {
        Dialog.alert(gt`Could not save the note`, secondBrainErrorMessage(error, m));
        return;
      }
      Dialog.alert(gt`This note changed somewhere else`, secondBrainErrorMessage(error, m), [
        { text: gt`Keep my version`, onPress: () => void save(current) },
        { text: gt`Use the saved version`, style: "destructive", onPress: () => resetTo(current) },
        { text: gt`Not now`, style: "cancel" },
      ]);
      return;
    }
    const stored = result.value;
    const typedSince = latest.current.title !== sent.title || latest.current.body !== sent.body;
    setShowRestored(false);
    setBase(stored);
    if (!typedSince) {
      // The server may have normalized the title or rewritten a link to this note.
      setTitle(stored.title);
      setBody(stored.body);
      latest.current = { title: stored.title, body: stored.body };
    }
    if (isNew) {
      // The created note opens in its own editor, which picks up anything typed meanwhile.
      secondBrainDrafts.discard(draftKey);
      if (typedSince)
        secondBrainDrafts.set(draftKeyFor(stored.noteId), {
          ...latest.current,
          baseUpdatedAt: stored.updatedAt,
        });
      onOpenNote(stored.noteId, stored.title);
      return;
    }
    keepDraft(latest.current, stored);
  };
  const remove = () =>
    Dialog.confirm({
      title: gt`Delete “${{ title: saved.title }}”?`,
      message: gt`Links to it from other notes stay, so you can create it again.`,
      confirmText: gt`Delete note`,
      destructive: true,
      onConfirm: () =>
        void run(
          secondBrain.deleteNote,
          { environmentId, input: { projectId, noteId: saved.noteId } },
          gt`Could not delete the note`,
          m,
        ).then((deleted) => {
          if (deleted === null) return;
          secondBrainDrafts.discard(draftKey);
          onClose();
        }),
    });
  const links = secondBrainLinks(body).filter((link) => link.kind !== "file");
  const backlinks = isNew ? [] : secondBrainBacklinks(graph, `note:${saved.noteId}`);
  const openChat = (threadId: string) =>
    navigation.dispatch(StackActions.push("Thread", { environmentId, threadId }));
  return (
    <>
      <Button
        size="compact"
        tone="text"
        icon="chevron.left"
        label={gt`All notes`}
        onPress={onClose}
      />
      {isNew ? (
        <AppText className="text-foreground-muted">
          {gt`This note does not exist yet. Create it to keep it.`}
        </AppText>
      ) : null}
      {showRestored ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <AppText className="flex-1 text-foreground-muted">
            {gt`Your unsaved edits to this note are back.`}
          </AppText>
          <Button
            size="compact"
            tone="secondary"
            label={gt`Discard edits`}
            disabled={busy}
            onPress={() =>
              resetTo({ title: saved.title, body: saved.body, updatedAt: saved.updatedAt ?? null })
            }
          />
        </View>
      ) : null}
      <AppTextInput
        accessibilityLabel={gt`Note title`}
        placeholder={gt`Note title`}
        maxLength={200}
        value={title}
        onChangeText={(value) => edit({ title: value })}
      />
      <AppTextInput
        accessibilityLabel={gt`Note text`}
        placeholder={gt`Write in Markdown. Link notes with [[Note title]] and add #tags.`}
        multiline
        textAlignVertical="top"
        className="min-h-64"
        value={body}
        onChangeText={(value) => edit({ body: value })}
      />
      <View className="flex-row gap-2">
        <Button
          tone="primary"
          loading={busy}
          disabled={!title.trim() || (!isNew && title === base.title && body === base.body)}
          label={isNew ? gt`Create note` : gt`Save`}
          onPress={() => void save()}
        />
        {isNew ? null : <Button tone="danger" label={gt`Delete`} onPress={remove} />}
      </View>
      {links.length > 0 ? (
        <View className="gap-2">
          <AppText className="font-t3-medium">{gt`Links`}</AppText>
          <View className="flex-row flex-wrap gap-2">
            {links.map((link) => {
              const noteNode =
                link.kind === "note" ? secondBrainNoteNodeId(graph, link.target) : null;
              const chatTitle =
                graph.nodes.find((node) => node.id === `chat:${link.target}`)?.label ||
                gt`Untitled chat`;
              return (
                <Chip
                  key={`${link.kind}:${link.target}`}
                  size="small"
                  label={
                    link.kind === "tag"
                      ? "#" + link.target
                      : link.kind === "chat"
                        ? chatTitle
                        : link.target
                  }
                  onPress={
                    link.kind === "note"
                      ? () => onOpenNote(noteNode?.slice("note:".length) ?? null, link.target)
                      : link.kind === "chat"
                        ? () => openChat(link.target)
                        : undefined
                  }
                />
              );
            })}
          </View>
        </View>
      ) : null}
      {backlinks.length > 0 ? (
        <View className="gap-2">
          <AppText className="font-t3-medium">{gt`Linked from`}</AppText>
          {backlinks.map((node) => (
            <Pressable
              key={node.id}
              accessibilityRole="button"
              onPress={() =>
                node.kind === "chat" ? openChat(node.ref) : onOpenNote(node.ref, node.label)
              }
              className="rounded-2xl bg-grouped-card p-3 active:opacity-70"
            >
              <AppText numberOfLines={1}>{node.label || gt`Untitled chat`}</AppText>
            </Pressable>
          ))}
        </View>
      ) : null}
    </>
  );
}

function SearchAll({
  projects,
  label,
  onOpenNote,
}: {
  readonly projects: readonly EnvironmentProject[];
  readonly label: (project: EnvironmentProject) => string;
  readonly onOpenNote: (project: EnvironmentProject, noteId: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const environmentIds = [...new Set(projects.map((project) => project.environmentId))];
  return (
    <>
      <AppTextInput
        placeholder={gt`Search all projects`}
        accessibilityLabel={gt`Search all projects`}
        returnKeyType="search"
        maxLength={512}
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={() => setQuery(draft.trim())}
      />
      {query ? (
        environmentIds.map((environmentId) => (
          <SearchHits
            key={`${environmentId}:${query}`}
            environmentId={environmentId}
            query={query}
            projects={projects}
            label={label}
            onOpenNote={onOpenNote}
          />
        ))
      ) : (
        <AppText className="text-foreground-muted">
          {gt`Search notes and saved chats in every project with Second Brain on.`}
        </AppText>
      )}
    </>
  );
}

function SearchHits({
  environmentId,
  query,
  projects,
  label,
  onOpenNote,
}: {
  readonly environmentId: EnvironmentId;
  readonly query: string;
  readonly projects: readonly EnvironmentProject[];
  readonly label: (project: EnvironmentProject) => string;
  readonly onOpenNote: (project: EnvironmentProject, noteId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const result = useAtomValue(
    secondBrain.search({ environmentId, input: { query, projectId: null, limit: 40 } }),
  );
  if (result._tag === "Initial") return <AppText>{gt`Searching…`}</AppText>;
  if (result._tag === "Failure")
    return <AppText>{secondBrainErrorMessage(Cause.squash(result.cause), m)}</AppText>;
  const hits = result.value.hits.flatMap((hit) => {
    const project = projects.find(
      (candidate) => candidate.environmentId === environmentId && candidate.id === hit.projectId,
    );
    return project ? [{ hit, project }] : [];
  });
  if (hits.length === 0)
    return (
      <AppText className="text-foreground-muted">{gt`Nothing in Second Brain matches.`}</AppText>
    );
  return hits.map(({ hit, project }) => (
    <Pressable
      key={`${hit.projectId}:${hit.kind}:${hit.noteId ?? hit.sourceId}:${hit.entryKind}`}
      accessibilityRole="button"
      onPress={() =>
        hit.noteId
          ? onOpenNote(project, hit.noteId)
          : hit.threadId &&
            navigation.dispatch(
              StackActions.push("Thread", { environmentId, threadId: hit.threadId }),
            )
      }
      className="gap-1 rounded-2xl bg-grouped-card p-3 active:opacity-70"
    >
      <AppText className="font-t3-medium" numberOfLines={1}>
        {hit.title || gt`Untitled chat`} · {label(project)}
      </AppText>
      <AppText className="text-foreground-muted" numberOfLines={3}>
        {hit.excerpt}
      </AppText>
    </Pressable>
  ));
}

function Entries({ project }: { project: EnvironmentProject }) {
  const gt = useGT(),
    m = useMessages(),
    [draft, setDraft] = useState(""),
    [query, setQuery] = useState(""),
    [offset, setOffset] = useState(0);
  const atom = secondBrain.browse({
      environmentId: project.environmentId,
      input: { projectId: project.id, query, offset },
    }),
    result = useAtomValue(atom);
  function search() {
    setOffset(0);
    setQuery(draft.trim());
  }
  const remove = (entry: { kind: string; sourceId: string }) =>
    Dialog.confirm({
      title: gt`Delete this saved entry?`,
      message: gt`Its saved file copies are deleted too. The chat itself does not change.`,
      confirmText: gt`Delete saved entry`,
      destructive: true,
      onConfirm: () =>
        void run(
          secondBrain.deleteEntry,
          { environmentId: project.environmentId, input: { projectId: project.id, ...entry } },
          gt`Could not delete the entry`,
          m,
        ),
    });
  return (
    <>
      <AppTextInput
        placeholder={gt`Search saved work`}
        accessibilityLabel={gt`Search saved work`}
        returnKeyType="search"
        maxLength={512}
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={search}
      />
      <Button label={gt`Search`} onPress={search} size="compact" />
      {result._tag === "Initial" ? (
        <AppText>{gt`Loading saved work…`}</AppText>
      ) : result._tag === "Failure" ? (
        <>
          <AppText>{gt`Could not load saved work. Check the connection and VPS version.`}</AppText>
          <Button label={gt`Retry`} onPress={() => appAtomRegistry.refresh(atom)} />
        </>
      ) : (
        <>
          {result.value.entries.length === 0 && (
            <AppText>
              {query ? gt`No saved entries match your search.` : gt`No saved entries yet.`}
            </AppText>
          )}
          {result.value.entries.map((entry) => (
            <View
              key={JSON.stringify([entry.kind, entry.sourceId])}
              className="gap-2 border-b border-input-border pb-4"
            >
              <AppText className="font-t3-medium">
                {entry.kind === "user"
                  ? gt`You`
                  : entry.kind === "assistant"
                    ? gt`Assistant`
                    : gt`Checkpoint`}{" "}
                · {new Date(entry.recordedAt).toLocaleString()}
              </AppText>
              <AppText selectable>{entry.excerpt}</AppText>
              {entry.files.map((file) => (
                <AppText key={file} className="text-foreground-muted">
                  {file}
                </AppText>
              ))}
              {entry.filesPending && <AppText>{gt`Saving files…`}</AppText>}
              <Button
                size="compact"
                tone="text"
                label={gt`Delete saved entry`}
                onPress={() => remove({ kind: entry.kind, sourceId: entry.sourceId })}
              />
            </View>
          ))}
          <View className="flex-row gap-2">
            {offset > 0 && <Button label={gt`Previous`} onPress={() => setOffset(offset - 15)} />}
            {result.value.hasMore && (
              <Button label={gt`Next`} onPress={() => setOffset(offset + 15)} />
            )}
          </View>
        </>
      )}
    </>
  );
}
