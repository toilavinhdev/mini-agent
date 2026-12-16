function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  return text.split(/\r?\n/);
}

const MAX_PREVIEW_CHARS = 20_000;

/** Small hunk-style preview around the first differing region; enough for approval UI. */
export function simpleDiff(relPath: string, oldText: string, newText: string): string {
  if (oldText === newText) {
    return `No changes to ${relPath}`;
  }
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);

  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldChangedEnd = oldLines.length - suffix;
  const newChangedEnd = newLines.length - suffix;
  const contextBefore = 2;
  const contextAfter = 2;
  const showOldStart = Math.max(0, prefix - contextBefore);
  const showOldEnd = Math.min(oldLines.length, oldChangedEnd + contextAfter);

  const lines: string[] = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${showOldStart + 1},${showOldEnd - showOldStart} +${Math.max(1, prefix - contextBefore + 1)},${
      newChangedEnd - prefix + contextBefore + contextAfter
    } @@`,
  ];
  for (let index = showOldStart; index < prefix; index += 1) {
    lines.push(` ${oldLines[index] ?? ""}`);
  }
  for (let index = prefix; index < oldChangedEnd; index += 1) {
    lines.push(`-${oldLines[index] ?? ""}`);
  }
  for (let index = prefix; index < newChangedEnd; index += 1) {
    lines.push(`+${newLines[index] ?? ""}`);
  }
  const showOldTailEnd = Math.min(oldLines.length, oldChangedEnd + contextAfter);
  for (let index = oldChangedEnd; index < showOldTailEnd; index += 1) {
    lines.push(` ${oldLines[index] ?? ""}`);
  }

  const preview = lines.join("\n");
  if (preview.length > MAX_PREVIEW_CHARS) {
    return `${preview.slice(0, MAX_PREVIEW_CHARS)}\n[diff truncated]`;
  }
  return preview;
}
