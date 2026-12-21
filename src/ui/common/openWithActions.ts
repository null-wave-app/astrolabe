import { tr } from "../../lib/i18n";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { addOpenWithApp, getOpenWithApps } from "../../lib/openWithApps";
import { basename, isWindowsPlatform } from "../../lib/path";
import type { ContextMenuItem } from "./ContextMenu";

export const OPEN_WITH_DEFAULT_LABEL = tr("openWithActions.openWithDefaultApp");

export async function pickOpenWithExecutable(): Promise<string | null> {
  const selected = await openDialog({
    multiple: false,
    directory: false,
    title: tr("openWithActions.selectAnAppExecutableToUse"),
    filters: isWindowsPlatform() ? [{ name: tr("openWithActions.executable"), extensions: ["exe", "bat", "cmd", "com"] }] : [],
  });
  return typeof selected === "string" ? selected : null;
}

export function openWithAppName(executable: string): string {
  const base = basename(executable);
  return base.replace(/\.[^.]+$/, "") || base;
}

export async function registerOpenWithApp(): Promise<string | null> {
  const executable = await pickOpenWithExecutable();
  if (executable) addOpenWithApp(openWithAppName(executable), executable);
  return executable;
}

export function openWithMenuItems(
  onOpen: (app: string | null) => void,
  onAdd?: () => void,
): ContextMenuItem[] {
  const apps = getOpenWithApps();
  return [
    { label: OPEN_WITH_DEFAULT_LABEL, onClick: () => onOpen(null) },
    ...(apps.length ? [{ label: "", separator: true }] : []),
    ...apps.map(({ name, path }) => ({ label: name, description: path, onClick: () => onOpen(path) })),
    ...(onAdd ? [{ label: "", separator: true }, { label: tr("openWithActions.addApp"), onClick: onAdd }] : []),
  ];
}
