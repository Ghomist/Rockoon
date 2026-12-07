const isWindows =
  typeof navigator !== "undefined" && /win/i.test(navigator.userAgent);

export function sep(): string {
  return isWindows ? "\\" : "/";
}

export async function join(...parts: string[]): Promise<string> {
  const s = sep();
  const cleaned: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let p = parts[i];
    if (!p) continue;
    p = p.replace(/[\\/]+/g, s);
    if (cleaned.length > 0) {
      p = p.replace(new RegExp(`^\\${s}+`), "");
    }
    if (i < parts.length - 1) {
      p = p.replace(new RegExp(`\\${s}+$`), "");
    }
    if (p) cleaned.push(p);
  }
  return cleaned.join(s);
}

export async function basename(p: string): Promise<string> {
  const trimmed = p.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx === -1 ? trimmed : trimmed.slice(idx + 1);
}

export async function dirname(p: string): Promise<string> {
  const trimmed = p.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (idx === -1) return ".";
  if (idx === 0) return trimmed[0];
  if (idx === 2 && trimmed[1] === ":") return trimmed.slice(0, 3);
  return trimmed.slice(0, idx);
}
