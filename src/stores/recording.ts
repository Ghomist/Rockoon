import { create } from "zustand";

/** 回放导出的进度（页面切走再回来还能看到） */
export interface RecordingExportState {
  id: string;
  done: number;
  total: number;
}

interface RecordingStore {
  exporting: RecordingExportState | null;
  setExporting: (v: RecordingExportState | null) => void;
}

export const useRecordingStore = create<RecordingStore>(set => ({
  exporting: null,
  setExporting: v => set({ exporting: v })
}));
