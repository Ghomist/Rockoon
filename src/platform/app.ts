import { AppVersion } from "@/wailsjs/go/app/App";

export async function getVersion(): Promise<string> {
  return AppVersion();
}

export function convertFileSrc(filePath: string): string {
  return `/__local_file?path=${encodeURIComponent(filePath)}`;
}
