import { AppVersion } from "@/wailsjs/go/app/App";

export async function getVersion(): Promise<string> {
  return AppVersion();
}

export function convertFileSrc(
  filePath: string,
  cacheKey?: string | number
): string {
  const base = `/__local_file?path=${encodeURIComponent(filePath)}`;
  return cacheKey !== undefined ? `${base}&t=${cacheKey}` : base;
}
