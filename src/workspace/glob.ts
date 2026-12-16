function escapeRegExp(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

export function normalizeRelative(value: string): string {
  return normalizeSlashes(value).replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+/g, "/");
}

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
