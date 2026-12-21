/** SDK v1. A plugin only receives the sides present in the current selection. */
export type Side = "original" | "modified";
export interface ViewerFile {
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly source: "local" | "workdir" | "index" | "commit" | "stage";
  readonly commitId?: string;
  readonly stage?: number;
  readBytes(): Promise<ArrayBuffer>;
  readText(): Promise<string>;
}
export interface ViewerContext {
  readonly mode: "preview" | "diff";
  readonly original: ViewerFile | null;
  readonly modified: ViewerFile | null;
  readonly layout: "inline" | "sideBySide";
  readonly contentMode: "diff" | "full";
  readonly theme: string;
  readonly signal: AbortSignal;
}
export interface ViewerManifest {
  id: string;
  name: string;
  apiVersion: 1;
  extensions: string[];
  supports: ViewerContext["mode"][];
  entry: "index.html";
}
export interface ViewerSDK {
  readonly apiVersion: 1;
  readonly ready: Promise<ViewerContext>;
}
declare global {
  interface Window { astrolabe: ViewerSDK }
}
