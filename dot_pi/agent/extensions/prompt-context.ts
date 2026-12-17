import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { TextContent, UserMessage } from "@earendil-works/pi-ai";
import {
  truncateToWidth,
  wrapTextWithAnsi,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";

const WIDGET_KEY = "prompt-context";
const MAX_LINES = 2;

function isUserMessage(message: AgentMessage): message is UserMessage {
  return message.role === "user";
}

function getText(message: UserMessage): string {
  if (typeof message.content === "string") return message.content.trim();
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

function latestPrompt(ctx: ExtensionContext): string {
  // Walk backwards from the leaf and stop at the first user message. This
  // avoids copying the whole branch on startup, which matters for long
  // sessions.
  let entry = ctx.sessionManager.getLeafEntry();
  const seen = new Set<string>();
  while (entry && !seen.has(entry.id)) {
    seen.add(entry.id);
    if (entry.type === "message" && isUserMessage(entry.message)) return getText(entry.message);
    if (!entry.parentId) break;
    entry = ctx.sessionManager.getEntry(entry.parentId);
  }
  return "";
}

type Preview = {
  lines: string[];
  truncated: boolean;
};

function preview(text: string, width: number, maxLines: number): Preview {
  // Only the first two lines are shown while collapsed. Bound the work for
  // very long prompts instead of wrapping the whole message on every render.
  const limit = Math.max(width, 1) * (maxLines + 2);
  let bounded = text;
  if (text.length > limit) {
    let end = limit;
    // Do not split a surrogate pair in half.
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
    bounded = text.slice(0, end);
  }
  const lines = wrapTextWithAnsi(bounded, Math.max(width, 1));
  if (lines.length <= maxLines) {
    return { lines, truncated: text.length > limit };
  }
  const visible = lines.slice(0, maxLines);
  visible[maxLines - 1] = truncateToWidth(visible[maxLines - 1], Math.max(width, 1), "…");
  return { lines: visible, truncated: true };
}

export default function promptContextExtension(pi: ExtensionAPI): void {
  let prompt = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let toggleExpanded: (() => void) | undefined;

  // Skipping full branch scans during load keeps Pi startup and /reload fast.
  // The first scan is deferred so the session becomes usable immediately.
  const scheduleScan = (ctx: ExtensionContext): void => {
    if (timer !== undefined) clearTimeout(timer);
    const request = generation;
    timer = setTimeout(() => {
      timer = undefined;
      if (request !== generation) return;
      try {
        prompt = latestPrompt(ctx);
        render(ctx);
      } catch {
        // A replaced session invalidates the captured context; the next
        // session_start/session_tree will scan again.
      }
    }, 0);
  };

  const render = (ctx: ExtensionContext): void => {
    if (ctx.mode !== "tui") return;
    if (!prompt) {
      toggleExpanded = undefined;
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      return;
    }
    ctx.ui.setWidget(WIDGET_KEY, (tui, theme) => {
      let expanded = false;
      let cachedWidth = -1;
      let cachedLines: string[] | undefined;
      let lastTruncated = false;

      const invalidate = (): void => {
        cachedLines = undefined;
      };

      const toggle = (): void => {
        if (!lastTruncated) return;
        expanded = !expanded;
        invalidate();
        tui.requestRender();
      };
      toggleExpanded = toggle;

      return {
        render(width: number): string[] {
          if (cachedLines && cachedWidth === width) return cachedLines;
          const available = Math.max(1, width - 6);
          let body: string[];
          let truncated: boolean;
          if (expanded) {
            body = wrapTextWithAnsi(prompt, available);
            truncated = body.length > MAX_LINES;
          } else {
            const collapsed = preview(prompt, available, MAX_LINES);
            body = collapsed.lines;
            truncated = collapsed.truncated;
          }
          lastTruncated = truncated;
          const lines = body.map((line, index) => {
            const prefix = index === 0 ? theme.fg("accent", "User: ") : "  ";
            return truncateToWidth(prefix + theme.fg("text", line), width);
          });
          if (expanded && lastTruncated) {
            lines.push(truncateToWidth(theme.fg("muted", "  click / ctrl+shift+e to collapse"), width));
          }
          cachedWidth = width;
          cachedLines = lines;
          return lines;
        },
        handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
          if (event.type !== "click" || event.button !== "left" || !lastTruncated) return undefined;
          toggle();
          return { handled: true, render: true };
        },
        invalidate,
      };
    }, { placement: "aboveEditor" });
  };

  const reset = (ctx: ExtensionContext): void => {
    prompt = "";
    toggleExpanded = undefined;
    if (ctx.mode === "tui") ctx.ui.setWidget(WIDGET_KEY, undefined);
    scheduleScan(ctx);
  };

  pi.registerShortcut("ctrl+shift+e", {
    description: "Expand or collapse the current user prompt",
    handler: () => {
      toggleExpanded?.();
    },
  });

  pi.on("session_start", (_event, ctx) => {
    reset(ctx);
  });

  pi.on("session_tree", (_event, ctx) => {
    reset(ctx);
  });

  pi.on("before_agent_start", (event, ctx) => {
    // Show the prompt this run actually started with. A queued follow-up
    // message does not replace it until its own run starts.
    if (event.messageType !== "user") return;
    prompt = event.prompt.trim();
    render(ctx);
  });

  pi.on("session_shutdown", () => {
    // Cancel work bound to the old session, but stay loaded: the next
    // session_start reuses this extension instance.
    generation++;
    toggleExpanded = undefined;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  });
}
