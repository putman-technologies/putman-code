/**
 * The Mac's side of computer use: a corner badge naming the chat and app with Stop (⌃⌥⌘.), a dot
 * where the agent clicked, and cards asking about apps the user hasn't allowed. None of it takes
 * focus from the agent's app.
 */
import {
  type ComputerAppAnswer,
  DesktopComputerCommand,
  type DesktopComputerEvent,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

export class DesktopComputerHost extends Context.Service<
  DesktopComputerHost,
  {
    /** NDJSON for the server: Stop and the user's answers. */
    readonly events: Stream.Stream<Uint8Array>;
    /** One NDJSON line from the server. */
    readonly handleCommandLine: (line: string) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/computer/DesktopComputerHost") {}

const decodeCommand = Schema.decodeUnknownOption(Schema.fromJsonString(DesktopComputerCommand));

/** Stops every agent on the screen. Only held while one works, so it never blocks the shortcut. */
const STOP_ACCELERATOR = "Control+Alt+Command+.";
const STOP_SHORTCUT_LABEL = "⌃⌥⌘.";

const PANEL_WIDTH = 360;
const ROW_HEIGHT = 36;
const QUESTION_HEIGHT = 112;
const GAP = 8;
const MARGIN = 12;
const DOT_SIZE = 40;
// An agent drops off the badge this long after its last action.
const AGENT_SHOWN_MS = 30_000;
const MAX_ROWS = 3;
const ACTION_SCHEME = "putmancode-computer:";

interface Question {
  readonly requestId: string;
  readonly agent: string;
  readonly app: string;
}

interface PanelText {
  readonly rows: ReadonlyArray<string>;
  readonly stop: string;
  readonly shortcut: string;
  readonly questions: ReadonlyArray<{
    readonly requestId: string;
    readonly title: string;
    readonly detail: string;
    readonly once: string;
    readonly always: string;
    readonly deny: string;
  }>;
}

const windowOptions = (bounds: Electron.Rectangle): Electron.BrowserWindowConstructorOptions => ({
  ...bounds,
  // A panel takes clicks without making PutmanCode the active app, so the agent's app stays in front.
  type: "panel",
  acceptFirstMouse: true,
  alwaysOnTop: true,
  backgroundColor: "#00000000",
  focusable: false,
  frame: false,
  hasShadow: false,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  fullscreenable: false,
  show: false,
  skipTaskbar: true,
  title: "PutmanCode Computer Use",
  transparent: true,
  webPreferences: {
    backgroundThrottling: false,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    javascript: true,
  },
});

const FONT = `-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`;

const PANEL_HTML = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;font-family:${FONT};-webkit-user-select:none;cursor:default}
#root{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:flex-end;gap:${GAP}px}
.card{background:rgba(28,24,22,.94);color:#f6efe9;border:1px solid rgba(255,255,255,.12);border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.28)}
#badge{display:flex;align-items:center;gap:10px;padding:0 6px 0 12px;min-height:${ROW_HEIGHT}px;border-radius:${ROW_HEIGHT / 2}px}
#badge[hidden]{display:none}
.pulse{width:8px;height:8px;flex:none;border-radius:50%;background:#ff7a3d;box-shadow:0 0 0 0 rgba(255,122,61,.6);animation:pulse 1.6s infinite}
@keyframes pulse{70%{box-shadow:0 0 0 8px rgba(255,122,61,0)}100%{box-shadow:0 0 0 0 rgba(255,122,61,0)}}
#rows{flex:1;min-width:0;font-size:12px;line-height:16px;padding:6px 0}
#rows div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button{font:inherit;font-size:12px;border:0;border-radius:8px;padding:5px 10px;cursor:pointer}
#stop{background:#e5484d;color:#fff;font-weight:600;border-radius:${(ROW_HEIGHT - 10) / 2}px;display:flex;gap:6px;align-items:center}
#stop kbd{font:inherit;font-weight:400;opacity:.8}
.question{padding:12px;display:flex;flex-direction:column;gap:6px;min-height:${QUESTION_HEIGHT - 24}px;box-sizing:content-box}
.question b{font-size:13px;line-height:17px;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.question span{font-size:11px;line-height:15px;color:rgba(246,239,233,.72)}
.choices{display:flex;gap:6px;justify-content:flex-end;margin-top:auto}
.choices .deny{background:rgba(255,255,255,.1);color:#f6efe9}
.choices .once{background:rgba(255,255,255,.18);color:#fff}
.choices .always{background:#ff7a3d;color:#1c1816;font-weight:600}
</style><div id="root"><div id="questions" style="display:flex;flex-direction:column;gap:${GAP}px"></div>
<div id="badge" class="card" hidden><div class="pulse"></div><div id="rows"></div><button id="stop"><span id="stopText"></span><kbd id="shortcut"></kbd></button></div></div>
<script>
const go = (action, id) => { location.href = ${JSON.stringify(ACTION_SCHEME)} + action + (id ? '?' + encodeURIComponent(id) : ''); };
document.getElementById('stop').addEventListener('click', () => go('stop'));
window.render = (text) => {
  const badge = document.getElementById('badge');
  badge.hidden = text.rows.length === 0;
  const rows = document.getElementById('rows');
  rows.replaceChildren(...text.rows.map((row) => { const d = document.createElement('div'); d.textContent = row; return d; }));
  document.getElementById('stopText').textContent = text.stop;
  document.getElementById('shortcut').textContent = text.shortcut;
  const questions = document.getElementById('questions');
  questions.replaceChildren(...text.questions.map((q) => {
    const card = document.createElement('div'); card.className = 'card question';
    const title = document.createElement('b'); title.textContent = q.title;
    const detail = document.createElement('span'); detail.textContent = q.detail;
    const choices = document.createElement('div'); choices.className = 'choices';
    for (const [kind, label] of [['deny', q.deny], ['once', q.once], ['always', q.always]]) {
      const b = document.createElement('button'); b.className = kind; b.textContent = label;
      b.addEventListener('click', () => go(kind, q.requestId));
      choices.append(b);
    }
    card.append(title, detail, choices);
    return card;
  }));
};
</script>`;

const DOT_HTML = `<!doctype html><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent}
#dot{position:absolute;left:50%;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:rgba(255,122,61,.85);border:2px solid #fff;box-sizing:border-box;box-shadow:0 1px 4px rgba(0,0,0,.35)}
#ring{position:absolute;left:50%;top:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;border:2px solid rgba(255,122,61,.9);box-sizing:border-box;opacity:0}
</style><div id="ring"></div><div id="dot"></div><script>
window.ping = () => {
  document.getElementById('ring').animate([{transform:'scale(1)',opacity:.9},{transform:'scale(2.6)',opacity:0}],{duration:600,easing:'ease-out'});
  document.getElementById('dot').animate([{opacity:1},{opacity:1,offset:.6},{opacity:0}],{duration:900,fill:'forwards'});
};
</script>`;

const htmlUrl = (html: string) => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

const make = Effect.gen(function* () {
  const outbox = yield* PubSub.unbounded<DesktopComputerEvent>();
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const send = (event: DesktopComputerEvent) => runFork(PubSub.publish(outbox, event));
  const supported = (yield* HostProcess.Platform) === "darwin";

  const agents = new Map<string, { readonly app: string | null; readonly at: number }>();
  const questions: Question[] = [];
  let panel: Electron.BrowserWindow | null = null;
  let panelLoaded: Promise<void> | null = null;
  let dot: Electron.BrowserWindow | null = null;
  let dotLoaded: Promise<void> | null = null;
  let shortcutHeld = false;

  const stop = () => {
    agents.clear();
    render();
    send({ type: "stop" });
  };

  const answer = (requestId: string, choice: ComputerAppAnswer) => {
    const index = questions.findIndex((question) => question.requestId === requestId);
    if (index < 0) return;
    questions.splice(index, 1);
    render();
    send({ type: "appAnswer", requestId, answer: choice });
  };

  const onAction = (event: Electron.Event, url: string) => {
    if (!url.startsWith(ACTION_SCHEME)) return;
    event.preventDefault();
    const [action, id] = url.slice(ACTION_SCHEME.length).split("?");
    const requestId = id === undefined ? "" : decodeURIComponent(id);
    if (action === "stop") stop();
    else if (action === "once" || action === "always" || action === "deny")
      answer(requestId, action);
  };

  const ensurePanel = () => {
    if (panel !== null && !panel.isDestroyed()) return panel;
    const created = new Electron.BrowserWindow(
      windowOptions({ x: 0, y: 0, width: PANEL_WIDTH, height: ROW_HEIGHT }),
    );
    created.setAlwaysOnTop(true, "screen-saver");
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // Kept out of screen captures where macOS honors it, so the agent doesn't see its own badge.
    created.setContentProtection(true);
    created.webContents.on("will-navigate", onAction);
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    panelLoaded = created.loadURL(htmlUrl(PANEL_HTML)).catch(() => undefined);
    panel = created;
    return created;
  };

  const ensureDot = () => {
    if (dot !== null && !dot.isDestroyed()) return dot;
    const created = new Electron.BrowserWindow(
      windowOptions({ x: 0, y: 0, width: DOT_SIZE, height: DOT_SIZE }),
    );
    created.setAlwaysOnTop(true, "screen-saver");
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    created.setContentProtection(true);
    created.setIgnoreMouseEvents(true);
    dotLoaded = created.loadURL(htmlUrl(DOT_HTML)).catch(() => undefined);
    dot = created;
    return created;
  };

  const holdShortcut = (hold: boolean) => {
    if (hold === shortcutHeld) return;
    if (hold) {
      shortcutHeld = Electron.globalShortcut.register(STOP_ACCELERATOR, stop);
    } else {
      Electron.globalShortcut.unregister(STOP_ACCELERATOR);
      shortcutHeld = false;
    }
  };

  const panelText = (): PanelText => {
    const now = performance.now();
    const rows = [...agents.entries()]
      .filter(([, use]) => now - use.at <= AGENT_SHOWN_MS)
      .toSorted(([, a], [, b]) => b.at - a.at)
      .slice(0, MAX_ROWS)
      .map(([agent, use]) =>
        use.app === null
          ? m(msg`${{ agent }} is using the screen`)
          : m(msg`${{ agent }} is using ${{ app: use.app }}`),
      );
    return {
      rows,
      stop: m(msg({ context: "button, stops agents using the computer" })`Stop`),
      shortcut: STOP_SHORTCUT_LABEL,
      questions: questions.map((question) => ({
        requestId: question.requestId,
        title: m(msg`Let ${{ agent: question.agent }} use ${{ app: question.app }}?`),
        detail: m(
          msg`The chat wants to see and control ${{ app: question.app }}. You can change this in Settings → Devices → Computer use.`,
        ),
        once: m(msg("Allow once")),
        always: m(msg("Always allow")),
        deny: m(msg("Don't allow")),
      })),
    };
  };

  function render() {
    if (!supported) return;
    const text = panelText();
    const visible = text.rows.length > 0 || text.questions.length > 0;
    holdShortcut(text.rows.length > 0);
    if (!visible) {
      if (panel !== null && !panel.isDestroyed()) panel.hide();
      return;
    }
    const window = ensurePanel();
    const height =
      (text.rows.length > 0 ? Math.max(ROW_HEIGHT, 12 + text.rows.length * 16) : 0) +
      text.questions.length * (QUESTION_HEIGHT + GAP);
    const area = Electron.screen.getPrimaryDisplay().workArea;
    window.setBounds({
      x: Math.round(area.x + area.width - PANEL_WIDTH - MARGIN),
      y: Math.round(area.y + area.height - height - MARGIN),
      width: PANEL_WIDTH,
      height,
    });
    void (panelLoaded ?? Promise.resolve()).then(() => {
      if (window.isDestroyed()) return;
      void window.webContents
        .executeJavaScript(`window.render(${JSON.stringify(text)})`)
        .catch(() => undefined);
      if (!window.isVisible()) window.showInactive();
    });
  }

  const pointAt = (point: { readonly x: number; readonly y: number }) => {
    if (!supported) return;
    const window = ensureDot();
    window.setBounds({
      x: Math.round(point.x - DOT_SIZE / 2),
      y: Math.round(point.y - DOT_SIZE / 2),
      width: DOT_SIZE,
      height: DOT_SIZE,
    });
    void (dotLoaded ?? Promise.resolve()).then(() => {
      if (window.isDestroyed()) return;
      if (!window.isVisible()) window.showInactive();
      void window.webContents.executeJavaScript("window.ping()").catch(() => undefined);
    });
  };

  const idle = () => {
    agents.clear();
    render();
    if (dot !== null && !dot.isDestroyed()) dot.hide();
  };

  const handleCommandLine = (line: string) =>
    Effect.sync(() => {
      const command = decodeCommand(line);
      if (Option.isNone(command)) return;
      switch (command.value.type) {
        case "active":
          agents.set(command.value.agent, { app: command.value.app, at: performance.now() });
          render();
          if (command.value.point !== null) pointAt(command.value.point);
          return;
        case "idle":
          idle();
          return;
        case "askApp":
          if (!supported) {
            send({ type: "appAnswer", requestId: command.value.requestId, answer: "deny" });
            return;
          }
          questions.push({
            requestId: command.value.requestId,
            agent: command.value.agent,
            app: command.value.app,
          });
          render();
          return;
        case "cancelAsk": {
          const { requestId } = command.value;
          const index = questions.findIndex((question) => question.requestId === requestId);
          if (index >= 0) questions.splice(index, 1);
          render();
          return;
        }
      }
    });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      holdShortcut(false);
      for (const window of [panel, dot]) {
        if (window !== null && !window.isDestroyed()) window.destroy();
      }
    }),
  );

  const lineEncoder = new TextEncoder();
  return DesktopComputerHost.of({
    events: Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(outbox);
        return Stream.fromSubscription(subscription);
      }),
    ).pipe(
      Stream.map((event) => lineEncoder.encode(`${JSON.stringify(event)}\n`)),
      // The backend that showed the badge has gone; so have its agents and questions.
      Stream.ensuring(
        Effect.sync(() => {
          questions.length = 0;
          idle();
        }),
      ),
    ),
    handleCommandLine,
  });
});

export const layer = Layer.effect(DesktopComputerHost, make);
