/** The same left/right rules apply to every file tree. */
export function treeArrowAction(
  key: "ArrowLeft" | "ArrowRight",
  directory: boolean,
  expanded: boolean,
): "expand" | "collapse" | "child" | "parent" | null {
  if (key === "ArrowRight") return directory ? (expanded ? "child" : "expand") : null;
  return directory && expanded ? "collapse" : "parent";
}
