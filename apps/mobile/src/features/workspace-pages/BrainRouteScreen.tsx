import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { WS_METHODS } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { appAtomRegistry } from "../../state/atom-registry";
import { SettingsScreen } from "../settings/components/SettingsScreen";

const browse = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  tag: WS_METHODS.brainBrowse,
  label: "second-brain:browse",
  staleTimeMs: 0,
});
const projectKey = (project: EnvironmentProject) =>
  JSON.stringify([project.environmentId, project.id]);

export function BrainRouteScreen() {
  const gt = useGT();
  const projects = useProjects().filter((p) => p.secondBrainEnabled && !p.isScratch);
  const { environments } = useEnvironments();
  const [selected, setSelected] = useState("");
  const project = projects.find((p) => projectKey(p) === selected) ?? projects[0];
  return (
    <SettingsScreen title={gt("Second Brain")}>
      <ScreenScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4">
        {project ? (
          <>
            <View className="flex-row flex-wrap gap-2">
              {projects.map((p) => (
                <Button
                  key={projectKey(p)}
                  tone={p === project ? "contrast" : "secondary"}
                  size="compact"
                  label={[
                    p.title,
                    environments.length > 1
                      ? environments.find((e) => e.environmentId === p.environmentId)?.label
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  onPress={() => setSelected(projectKey(p))}
                />
              ))}
            </View>
            <Entries key={projectKey(project)} project={project} />
          </>
        ) : (
          <AppText>
            {gt(
              "Enable “Save this project to Second Brain” in Project Settings to browse its saved work here.",
            )}
          </AppText>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
function Entries({ project }: { project: EnvironmentProject }) {
  const gt = useGT(),
    [draft, setDraft] = useState(""),
    [query, setQuery] = useState(""),
    [offset, setOffset] = useState(0);
  const atom = browse({
      environmentId: project.environmentId,
      input: { projectId: project.id, query, offset },
    }),
    result = useAtomValue(atom);
  function search() {
    setOffset(0);
    setQuery(draft.trim());
  }
  return (
    <>
      <AppTextInput
        placeholder={gt("Search saved work")}
        accessibilityLabel={gt("Search saved work")}
        returnKeyType="search"
        maxLength={512}
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={search}
      />
      <Button label={gt("Search")} onPress={search} size="compact" />
      {result._tag === "Initial" ? (
        <AppText>{gt("Loading saved work…")}</AppText>
      ) : result._tag === "Failure" ? (
        <>
          <AppText>
            {gt("Could not load saved work. Check the connection and VPS version.")}
          </AppText>
          <Button label={gt("Retry")} onPress={() => appAtomRegistry.refresh(atom)} />
        </>
      ) : (
        <>
          {result.value.entries.length === 0 && (
            <AppText>
              {query ? gt("No saved entries match your search.") : gt("No saved entries yet.")}
            </AppText>
          )}
          {result.value.entries.map((entry) => (
            <View
              key={JSON.stringify([entry.kind, entry.sourceId])}
              className="gap-2 border-b border-input-border pb-4"
            >
              <AppText className="font-t3-medium">
                {entry.kind === "user"
                  ? gt("You")
                  : entry.kind === "assistant"
                    ? gt("Assistant")
                    : gt("Checkpoint")}{" "}
                · {new Date(entry.recordedAt).toLocaleString()}
              </AppText>
              <AppText selectable>{entry.excerpt}</AppText>
              {entry.files.map((file) => (
                <AppText key={file} className="text-foreground-muted">
                  {file}
                </AppText>
              ))}
              {entry.filesPending && <AppText>{gt("Saving files…")}</AppText>}
            </View>
          ))}
          <View className="flex-row gap-2">
            {offset > 0 && <Button label={gt("Previous")} onPress={() => setOffset(offset - 15)} />}
            {result.value.hasMore && (
              <Button label={gt("Next")} onPress={() => setOffset(offset + 15)} />
            )}
          </View>
        </>
      )}
    </>
  );
}
