import { OpenExternal } from "@/wailsjs/go/app/App";

export async function open(url: string): Promise<void> {
  await OpenExternal(url);
}
