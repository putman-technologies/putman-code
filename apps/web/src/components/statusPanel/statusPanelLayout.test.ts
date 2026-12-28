import { describe, expect, it } from "vite-plus/test";

import { resolveStatusPanelPresence, statusPanelToggleAction } from "./statusPanelLayout";
import { MAIN_WINDOW_STATUS_PANEL_KEY, statusPanelWindowKey } from "./statusPanelStore";

describe("resolveStatusPanelPresence", () => {
  it("shows the panel when nothing hides it", () => {
    expect(
      resolveStatusPanelPresence({ collapsed: false, narrow: false, workspacePanelOpen: false }),
    ).toEqual({ visible: true, hiddenReason: null });
  });

  it("gives way to the open workspace panel without forgetting the user's choice", () => {
    expect(
      resolveStatusPanelPresence({ collapsed: false, narrow: false, workspacePanelOpen: true }),
    ).toEqual({ visible: false, hiddenReason: "workspace-panel" });
  });

  it("names the narrow window first, since nothing else can show it there", () => {
    expect(
      resolveStatusPanelPresence({ collapsed: true, narrow: true, workspacePanelOpen: true }),
    ).toEqual({ visible: false, hiddenReason: "narrow" });
  });

  it("stays hidden once collapsed", () => {
    expect(
      resolveStatusPanelPresence({ collapsed: true, narrow: false, workspacePanelOpen: false }),
    ).toEqual({ visible: false, hiddenReason: "collapsed" });
  });
});

describe("statusPanelToggleAction", () => {
  it("collapses a visible panel and expands a collapsed one", () => {
    expect(statusPanelToggleAction({ visible: true, hiddenReason: null })).toBe("collapse");
    expect(statusPanelToggleAction({ visible: false, hiddenReason: "collapsed" })).toBe("expand");
  });

  it("swaps the workspace panel out for the status panel", () => {
    expect(statusPanelToggleAction({ visible: false, hiddenReason: "workspace-panel" })).toBe(
      "close-workspace-panel",
    );
  });

  it("does nothing in a narrow window", () => {
    expect(statusPanelToggleAction({ visible: false, hiddenReason: "narrow" })).toBe("none");
  });
});

describe("statusPanelWindowKey", () => {
  it("keeps one choice for the main window and one per thread pop-out", () => {
    expect(statusPanelWindowKey(null)).toBe(MAIN_WINDOW_STATUS_PANEL_KEY);
    expect(statusPanelWindowKey("env:thread-1")).toBe("popout:env:thread-1");
    expect(statusPanelWindowKey("env:thread-1")).not.toBe(statusPanelWindowKey("env:thread-2"));
  });
});
