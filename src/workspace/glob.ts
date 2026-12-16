/** Escape ký tự regex để ghép vào pattern glob. */
function escapeRegExp(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Đổi backslash thành slash để so khớp đường dẫn đa nền tảng. */
export function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

/** Chuẩn hóa pattern/path tương đối: bỏ `./`, `/` đầu và gộp slash liên tiếp. */
export function normalizeRelative(value: string): string {
  return normalizeSlashes(value).replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+/g, "/");
}

/**
 * Đổi glob sang RegExp: hai-sao kèm slash khớp 0 hoặc nhiều thư mục, `**` khớp mọi chuỗi,
 * `*` khớp trong một segment, `?` khớp một ký tự.
 */
export function globToRegExp(pattern: string): RegExp {
  const normalized = normalizeRelative(pattern);
  let regex = "";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char === "*") {
      if (normalized[index + 1] === "*") {
        if (normalized[index + 2] === "/") {
          regex += "(?:.*/)?";
          index += 2;
        } else {
          regex += ".*";
          index += 1;
        }
      } else {
        regex += "[^/]*";
      }
    } else if (char === "?") {
      regex += "[^/]";
    } else {
      regex += escapeRegExp(char ?? "");
    }
  }
  return new RegExp(`^${regex}$`);
}

/**
 * So khớp path tương đối với glob. Pattern không có `/` chỉ so với basename
 * (ví dụ `*.ts` khớp mọi file .ts ở mọi độ sâu).
 */
export function matchesGlob(relPath: string, pattern: string): boolean {
  const path = normalizeRelative(relPath);
  const cleanPattern = normalizeRelative(pattern);
  if (!cleanPattern) {
    return false;
  }
  const regex = globToRegExp(cleanPattern);
  if (cleanPattern.includes("/")) {
    return regex.test(path);
  }
  const basename = path.split("/").pop() ?? path;
  return regex.test(basename);
}
