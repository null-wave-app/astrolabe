/** Shell-aware quoting for a path inserted into an interactive terminal. */
export function quoteTerminalPath(path: string, shell: string): string {
  if (shell === "powershell") {
    // PowerShell single-quoted strings escape a quote by doubling it.
    return `'${path.replace(/'/g, "''")}'`;
  }
  if (shell === "bash" || shell === "sh") {
    // POSIX shells have no escape sequence inside single quotes; close the
    // string, emit an escaped quote, and open it again.
    return `'${path.replace(/'/g, "'\\''")}'`;
  }
  // cmd.exe has no fully general single-argument quoting rule, but double
  // quotes preserve spaces and caret-escape the characters that can close or
  // redirect a quoted argument.  The shells with strict quoting requirements
  // are handled above.
  return `"${path.replace(/(["^&|<>])/g, "^$1")}"`;
}

/** Return the first image item in a clipboard payload, if any. */
export function clipboardImageItem(data: DataTransfer | null): DataTransferItem | null {
  if (!data) return null;
  for (let index = 0; index < data.items.length; index += 1) {
    const item = data.items[index];
    if (item.kind === "file" && item.type.toLowerCase().startsWith("image/")) return item;
  }
  return null;
}

