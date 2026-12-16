import { useGT } from "gt-react";
import { useState } from "react";
import {
  desktopErrorReportsAvailable,
  desktopErrorReportsEnabled,
  setDesktopErrorReportsEnabled,
  sendDesktopTestReport,
} from "../../observability/desktopErrorReports";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function DesktopErrorReportingSettings() {
  const gt = useGT();
  const [enabled, setEnabled] = useState(desktopErrorReportsEnabled);
  const [saveFailed, setSaveFailed] = useState(false);
  const [test, setTest] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  if (!desktopErrorReportsAvailable) return null;
  const title = gt`Send desktop error reports`;
  return (
    <SettingsSection title={gt`Desktop error reporting`}>
      <SettingsRow
        devicePreference
        title={title}
        description={gt`Send the app version, error category, and slow operation names from this device to ${{ company: "Putman Technologies" }}' own error tracker.`}
        status={saveFailed ? gt`Could not save this preference on this device.` : undefined}
        control={
          <Switch
            aria-label={title}
            checked={enabled}
            onCheckedChange={(checked) => {
              try {
                setDesktopErrorReportsEnabled(checked);
                setEnabled(checked);
                setTest("idle");
                setSaveFailed(false);
              } catch {
                setSaveFailed(true);
              }
            }}
          />
        }
      />
      {enabled && (
        <SettingsRow
          devicePreference
          title={gt`Test error reporting`}
          status={
            <span role="status">
              {test === "sent"
                ? gt`The error tracker accepted the test report.`
                : test === "failed"
                  ? gt`Test report could not be delivered.`
                  : null}
            </span>
          }
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={test === "sending"}
              onClick={async () => {
                setTest("sending");
                try {
                  await sendDesktopTestReport();
                  setTest("sent");
                } catch {
                  setTest("failed");
                }
              }}
            >
              {gt`Send test report`}
            </Button>
          }
        />
      )}
    </SettingsSection>
  );
}
