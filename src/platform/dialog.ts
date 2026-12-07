import { DialogOpen, DialogSave } from "@/wailsjs/go/app/App";
import type { app } from "@/wailsjs/go/models";

export type DialogFilter = {
  name: string;
  extensions: string[];
};

export type OpenDialogOptions = {
  title?: string;
  directory?: boolean;
  multiple?: boolean;
  defaultPath?: string;
  filters?: DialogFilter[];
};

export type SaveDialogOptions = {
  title?: string;
  defaultPath?: string;
  filters?: DialogFilter[];
};

export async function open(
  options: OpenDialogOptions & { multiple: true }
): Promise<string[] | null>;
export async function open(
  options?: OpenDialogOptions & { multiple?: false }
): Promise<string | null>;
export async function open(
  options: OpenDialogOptions = {}
): Promise<string | string[] | null> {
  const res = await DialogOpen({
    title: options.title ?? "",
    directory: options.directory ?? false,
    multiple: options.multiple ?? false,
    defaultPath: options.defaultPath ?? "",
    filters: options.filters ?? []
  } as unknown as app.OpenDialogOptions);
  return res ?? null;
}

export async function save(
  options: SaveDialogOptions = {}
): Promise<string | null> {
  const res = await DialogSave({
    title: options.title ?? "",
    defaultPath: options.defaultPath ?? "",
    filters: options.filters ?? []
  } as unknown as app.SaveDialogOptions);
  return res ?? null;
}
