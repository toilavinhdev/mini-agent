/** Tách text thành dòng; chuỗi rỗng trả mảng rỗng thay vì một dòng trống. */
function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  return text.split(/\r?\n/);
}

const MAX_PREVIEW_CHARS = 20_000;

/**
 * Tạo preview dạng diff quanh vùng khác nhau đầu tiên (đủ cho UI duyệt thay đổi).
 * Thuật toán chỉ tìm prefix chung và suffix chung rồi in phần giữa kèm context 2 dòng,
 * tránh O(n*m) như LCS để file lớn vẫn nhanh. Preview bị cắt ở 20k ký tự.
 */
export function simpleDiff(relPath: string, oldText: string, newText: string): string {
  if (oldText === newText) {
    return `No changes to ${relPath}`;
  }
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);

  // Tìm đoạn đầu giống nhau giữa hai phiên bản.
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }
  // Tìm đoạn cuối giống nhau, không vượt quá phần prefix đã tính.
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  // Vùng thay đổi là phần giữa prefix/suffix; in thêm context 2 dòng hai bên.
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

  // Giới hạn kích thước preview để permission payload không quá lớn.
  const preview = lines.join("\n");
  if (preview.length > MAX_PREVIEW_CHARS) {
    return `${preview.slice(0, MAX_PREVIEW_CHARS)}\n[diff truncated]`;
  }
  return preview;
}
