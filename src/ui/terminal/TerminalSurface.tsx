import { tr } from "../../lib/i18n";
import { getShiftEnterTerminalInput } from "./terminalNewline";
import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

import { isGitError } from "../../domain/errors";
import type { PtyEvent } from "../../domain/terminal";
import { clipboardImageItem, quoteTerminalPath } from "../../lib/terminalPaste";
import { adjustTerminalFontSize, getTerminalFontSize } from "./terminalFontSize";
import { terminalWorkspaceLabel, terminalWorkspaceKey, type TerminalWorkspace } from "./terminalWorkspace";

const MAX_QUEUED_INPUT = 256 * 1024;
const INPUT_BATCH_CHARS = 8 * 1024;
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((value, index) => bytes[index] === value);
}

interface SessionHandle {
  terminal: Terminal;
  fit: FitAddon;
  sessionId: string | null;
  cancelled: boolean;
}

/** One persistent PTY per workspace tab. A hidden surface stays mounted so both its shell
 * process and xterm scrollback survive workspace switches and a collapsed dock. */
export interface TerminalSurfaceProps {
  workspace: TerminalWorkspace;
  shell: string;
  active: boolean;
  visible: boolean;
}

export function TerminalSurface({
  workspace,
  shell,
  active,
  visible,
}: TerminalSurfaceProps) {
  const workspacePath = workspace.path;
  const workspaceIdentity = terminalWorkspaceKey(workspace);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<SessionHandle | null>(null);
  const fitAndResizeRef = useRef<() => void>(() => {});
  const activeRef = useRef(active);
  const visibleRef = useRef(visible);
  activeRef.current = active;
  visibleRef.current = visible;
  const [shouldStart, setShouldStart] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<"idle" | "starting" | "running" | "stopped" | "exited" | "error">("idle");
  const [message, setMessage] = useState("");
  const [runningShell, setRunningShell] = useState(shell);

  useEffect(() => {
    if (active && visible && status === "idle") {
      setRunningShell(shell);
      setShouldStart(true);
      setStatus("starting");
      setGeneration((value) => value + 1);
    }
  }, [active, visible, shell, status]);

  const start = useCallback(() => {
    setMessage("");
    setRunningShell(shell);
    setStatus("starting");
    setShouldStart(true);
    setGeneration((value) => value + 1);
  }, [shell]);

  const closeSession = useCallback(() => {
    const handle = handleRef.current;
    if (handle) {
      handle.cancelled = true;
      handle.terminal.dispose();
      handleRef.current = null;
    }
    setShouldStart(false);
    setStatus("stopped");
    setMessage("");
  }, []);

  useEffect(() => {
    if (!shouldStart || !hostRef.current || handleRef.current) return;

    const terminal = new Terminal({
      allowProposedApi: false,
      convertEol: false,
      cursorBlink: true,
      fontFamily: 'Consolas, "Cascadia Mono", "SFMono-Regular", monospace',
      fontSize: getTerminalFontSize(),
      scrollback: 5000,
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(hostRef.current);
    const handle: SessionHandle = { terminal, fit, sessionId: null, cancelled: false };
    handleRef.current = handle;

    let pendingAcks = 0;
    let queuedInput = "";
    let flushingInput = false;
    let exitedBeforeCreateResolved = false;

    const acknowledge = (bytes: number) => {
      if (handle.sessionId) {
        void invoke("terminal_acknowledge", { sessionId: handle.sessionId, bytes }).catch(() => {});
      } else {
        pendingAcks += bytes;
      }
    };

    const channel = new Channel<PtyEvent>();
    channel.onmessage = (event) => {
      if (handle.cancelled) return;
      if (event.type === "output") {
        const binary = window.atob(event.data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        terminal.write(bytes, () => acknowledge(event.bytes));
      } else if (event.type === "exit") {
        terminal.write("\r\n\x1b[90m[" + tr("terminalSurface.90mShellExited0m", event.code) + "]\x1b[0m\r\n");
        exitedBeforeCreateResolved = !handle.sessionId;
        handle.sessionId = null;
        setStatus("exited");
      }
    };

    const flushInput = async () => {
      if (flushingInput || !handle.sessionId || handle.cancelled) return;
      flushingInput = true;
      try {
        while (queuedInput && handle.sessionId && !handle.cancelled) {
          let end = Math.min(queuedInput.length, INPUT_BATCH_CHARS);
          // Do not split a UTF-16 surrogate pair between JSON input messages.
          if (end < queuedInput.length && /[\uD800-\uDBFF]/.test(queuedInput[end - 1])) end--;
          const data = queuedInput.slice(0, end);
          queuedInput = queuedInput.slice(end);
          await invoke("terminal_write", { sessionId: handle.sessionId, data });
        }
      } catch (error) {
        if (!handle.cancelled) setMessage(isGitError(error) ? error.message : String(error));
      } finally {
        flushingInput = false;
      }
    };

    const canWriteToSession = (sessionId: string) =>
      !handle.cancelled && visibleRef.current && activeRef.current &&
      handleRef.current === handle && handle.sessionId === sessionId;

    const imageBlobAsPng = async (blob: Blob): Promise<Uint8Array | null> => {
      if (blob.type.toLowerCase() === "image/png") {
        if (blob.size > 32 * 1024 * 1024) return null;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return bytes.length <= 32 * 1024 * 1024 && isPng(bytes) ? bytes : null;
      }

      // Screenshots are normally PNG already.  Convert other image clipboard
      // formats where the browser exposes the bitmap APIs, so the native
      // command always receives PNG bytes.
      if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
      const bitmap = await createImageBitmap(blob);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext("2d");
        if (!context) return null;
        context.drawImage(bitmap, 0, 0);
        const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
        if (!png) return null;
        const bytes = new Uint8Array(await png.arrayBuffer());
        return bytes.length <= 32 * 1024 * 1024 && isPng(bytes) ? bytes : null;
      } finally {
        bitmap.close();
      }
    };

    const pasteImage = async (blob: Blob, sessionId: string) => {
      if (!canWriteToSession(sessionId)) return;
      try {
        const bytes = await imageBlobAsPng(blob);
        if (!bytes) throw new Error(tr("terminalSurface.couldNotReadImageAsA"));
        if (!canWriteToSession(sessionId)) return;
        // Pass the Uint8Array as the invoke payload. Tauri serializes it as
        // the Vec<u8> expected by terminal_save_image without JSON wrapping.
        const savedPath = await invoke<string>("terminal_save_image", bytes);
        if (!canWriteToSession(sessionId) || !savedPath) return;
        // Use xterm's own paste path for the saved filename so bracketed-paste
        // mode is preserved just like a native text paste.
        terminal.paste(quoteTerminalPath(savedPath, runningShell));
      } catch (error) {
        if (canWriteToSession(sessionId)) {
          setMessage(isGitError(error) ? error.message : String(error));
        }
      }
    };

    const readClipboardImage = async (): Promise<Blob | null> => {
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clipboard || typeof clipboard.read !== "function") return null;
      try {
        const items = await clipboard.read();
        for (const item of items) {
          const imageType = item.types.find((type) => type.toLowerCase().startsWith("image/"));
          if (imageType) return await item.getType(imageType);
        }
      } catch {
        // A denied read permission falls through to readText below.
      }
      return null;
    };

    const fallbackClipboardPaste = async (sessionId: string) => {
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clipboard || !canWriteToSession(sessionId)) return;
      const image = await readClipboardImage();
      if (!canWriteToSession(sessionId)) return;
      if (image) {
        await pasteImage(image, sessionId);
        return;
      }
      if (typeof clipboard.readText !== "function") return;
      try {
        const text = await clipboard.readText();
        if (canWriteToSession(sessionId)) terminal.paste(text);
      } catch {
        // Native paste remains the primary path; clipboard permission errors
        // should not interrupt an otherwise usable terminal.
      }
    };

    const onPaste = (event: ClipboardEvent) => {
      const sessionId = handle.sessionId;
      if (!event.clipboardData) {
        if (sessionId && canWriteToSession(sessionId)) {
          event.preventDefault();
          event.stopPropagation();
          void fallbackClipboardPaste(sessionId);
        }
        return;
      }
      const item = clipboardImageItem(event.clipboardData);
      if (!item || !sessionId || !canWriteToSession(sessionId)) return;
      const blob = item.getAsFile();
      if (!blob) return;
      // Let xterm handle text paste, but keep image bytes out of its text-only
      // paste path. Capture phase is needed because xterm listens on its
      // hidden textarea, a child of this host.
      event.preventDefault();
      event.stopPropagation();
      void pasteImage(blob, sessionId);
    };
    hostRef.current.addEventListener("paste", onPaste, true);

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type === "keydown" && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "v") {
        // Returning false prevents xterm from translating Ctrl+V into a PTY
        // control byte while leaving the browser's native paste default on.
        // Text is then delivered through xterm's own paste handler. A
        // clipboard API fallback is reserved for paste events without a
        // DataTransfer payload (some restricted webviews).
        return false;
      }
      const newline = getShiftEnterTerminalInput(event);
      if (newline === null) return true;
      event.preventDefault();
      queuedInput += newline;
      void flushInput();
      return false;
    });

    const dataSubscription = terminal.onData((data) => {
      if (handle.cancelled) return;
      if (queuedInput.length + data.length > MAX_QUEUED_INPUT) {
        terminal.write("\r\n\x1b[33m[" + tr("terminalSurface.33mInputQueueIsFullPlease") + "]\x1b[0m\r\n");
        return;
      }
      queuedInput += data;
      void flushInput();
    });

    let lastSize = "";
    const fitAndResize = () => {
      const host = hostRef.current;
      if (!visibleRef.current || !activeRef.current || handle.cancelled || !host) return;
      if (host.clientWidth <= 0 || host.clientHeight <= 0) return;
      try {
        fit.fit();
      } catch {
        return; // The host can briefly be 0px while the dock is expanding.
      }
      const size = `${terminal.cols}x${terminal.rows}`;
      if (size === lastSize) return;
      lastSize = size;
      if (handle.sessionId) {
        void invoke("terminal_resize", {
          sessionId: handle.sessionId,
          cols: terminal.cols,
          rows: terminal.rows,
        }).catch(() => {});
      }
    };
    fitAndResizeRef.current = fitAndResize;
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      // Ctrl+wheel is text zoom for the terminal. Prevent the WebView's page
      // zoom even when the terminal is already at a size limit; ordinary wheel
      // events continue to be handled by xterm's scrollback as usual.
      event.preventDefault();
      event.stopPropagation();
      if (event.deltaY === 0) return;
      const nextFontSize = adjustTerminalFontSize(event.deltaY < 0 ? 1 : -1);
      if (terminal.options.fontSize === nextFontSize) return;
      terminal.options.fontSize = nextFontSize;
      fitAndResize();
    };
    hostRef.current.addEventListener("wheel", onWheel, { capture: true, passive: false });
    const resizeObserver = new ResizeObserver(fitAndResize);
    resizeObserver.observe(hostRef.current);
    const animationFrame = requestAnimationFrame(fitAndResize);

    void invoke<string>("terminal_create", {
      // Keep the Rust/IPC contract stable: repoPath is the native command's cwd field even when
      // the UI workspace is a plain folder.
      repoPath: workspacePath,
      shell: runningShell,
      cols: Math.max(2, terminal.cols),
      rows: Math.max(2, terminal.rows),
      onEvent: channel,
    })
      .then((sessionId) => {
        if (handle.cancelled) {
          void invoke("terminal_close", { sessionId }).catch(() => {});
          return;
        }
        if (exitedBeforeCreateResolved) {
          void invoke("terminal_close", { sessionId }).catch(() => {});
          return;
        }
        handle.sessionId = sessionId;
        if (pendingAcks > 0) {
          void invoke("terminal_acknowledge", { sessionId, bytes: pendingAcks }).catch(() => {});
          pendingAcks = 0;
        }
        setStatus("running");
        if (activeRef.current && visibleRef.current) terminal.focus();
        lastSize = ""; // A fit before create resolved has not resized the native PTY yet.
        fitAndResize();
        void flushInput();
      })
      .catch((error: unknown) => {
        if (handle.cancelled) return;
        setShouldStart(false);
        setStatus("error");
        setMessage(isGitError(error) ? error.message : String(error));
        terminal.write(`\x1b[31m${isGitError(error) ? error.message : String(error)}\x1b[0m\r\n`);
      });

    return () => {
      cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      dataSubscription.dispose();
      hostRef.current?.removeEventListener("paste", onPaste, true);
      hostRef.current?.removeEventListener("wheel", onWheel, true);
      handle.cancelled = true;
      if (handle.sessionId) void invoke("terminal_close", { sessionId: handle.sessionId }).catch(() => {});
      terminal.dispose();
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [generation, workspaceIdentity, workspacePath, runningShell, shouldStart]);

  useEffect(() => {
    if (!visible) {
      // xterm keeps an invisible textarea focused after the drawer is closed. Apart from being
      // confusing, that made App's global shortcuts deliberately yield to a terminal which the
      // user could no longer see. Explicitly release it before the panel is collapsed.
      handleRef.current?.terminal.blur();
      return;
    }
    if (!active) return;
    const animationFrame = requestAnimationFrame(() => {
      const terminal = handleRef.current?.terminal;
      if (!terminal) return;
      const fontSize = getTerminalFontSize();
      if (terminal.options.fontSize !== fontSize) terminal.options.fontSize = fontSize;
      terminal.focus();
      try {
        fitAndResizeRef.current();
      } catch {
        // The pane can briefly have no measurable size during collapse/expand.
      }
    });
    return () => cancelAnimationFrame(animationFrame);
  }, [active, visible]);

  const label = terminalWorkspaceLabel(workspace);

  return (
    <div className={`flex min-h-0 flex-1 flex-col ${active ? "" : "hidden"}`} aria-hidden={!active}>
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-base-300 px-2 text-[11px]">
        <span className="truncate font-mono opacity-75" title={workspacePath}>{label}</span>
        <span className="opacity-50">{runningShell}</span>
        <span className="min-w-0 flex-1" />
        {status === "starting" && <span className="opacity-60">{tr("terminalSurface.starting")}</span>}
        {message && <span className="max-w-[55%] truncate text-error" title={message}>{message}</span>}
        {(status === "running" || status === "starting") && (
          <button type="button" className="btn btn-xs btn-ghost h-5 min-h-0 px-1.5" onClick={closeSession}>
            {tr("terminalSurface.endSession")}
          </button>
        )}
        {(status === "idle" || status === "stopped" || status === "exited" || status === "error") && (
          <button type="button" className="btn btn-xs btn-ghost h-5 min-h-0 px-1.5" onClick={start}>
            {status === "idle" ? tr("terminalSurface.startShell") : tr("terminalSurface.restart")}
          </button>
        )}
      </div>
      <div ref={hostRef} className="xterm-host min-h-0 flex-1 overflow-hidden px-2 py-1" />
    </div>
  );
}
