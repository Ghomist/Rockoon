import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowDownToLine,
  Copy,
  FileWarning,
  FolderOpen,
  Radio,
  RefreshCw,
  ScrollText,
  Search,
  Trash2,
  WrapText,
  X
} from "lucide-react";

import backend, {
  type GameLogContent,
  type GameLogSource
} from "@/backend";
import PageHeader from "@/views/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from "@/components/ui/tooltip";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app";
import { formatBytes } from "@/utils/format";
import { dialog, message } from "@/utils/ui/feedback";
import { useWaitForSelectedInstance } from "@/utils/ui/waitForInstance";

type LogLevel = "all" | "error" | "warn" | "info";
type LineLevel = "error" | "warn" | "info" | "debug" | "plain";

interface ParsedLine {
  no: number;
  text: string;
  level: LineLevel;
}

const DEFAULT_TAIL_BYTES = 512 * 1024;
const FULL_LOAD_BYTES = 8 * 1024 * 1024;

const ERROR_RE =
  /(\[(?:ERROR|ERR|FATAL|CRITICAL)\]|(?:^|\s)(?:ERROR|FATAL|CRITICAL)\s*[:|]|Exception:|Assertion failed|Unhandled exception|Crash)/i;
const WARN_RE = /(\[(?:WARN|WARNING)\]|(?:^|\s)WARN(?:ING)?\s*[:|])/i;
const DEBUG_RE = /(\[(?:DEBUG|TRACE|VERBOSE)\]|(?:^|\s)(?:DEBUG|TRACE)\s*[:|])/i;
const INFO_RE = /(\[INFO\]|(?:^|\s)INFO\s*[:|])/i;

function detectLineLevel(line: string): LineLevel {
  if (ERROR_RE.test(line)) return "error";
  if (WARN_RE.test(line)) return "warn";
  if (DEBUG_RE.test(line)) return "debug";
  if (INFO_RE.test(line)) return "info";
  return "plain";
}

function formatModTime(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function highlightText(text: string, query: string): ReactNode {
  if (!query) return text;
  const lowText = text.toLowerCase();
  const lowQuery = query.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let idx = lowText.indexOf(lowQuery, cursor);
  let key = 0;
  while (idx !== -1) {
    if (idx > cursor) parts.push(text.slice(cursor, idx));
    parts.push(
      <mark
        key={key++}
        className="rounded-xs bg-amber-400/35 px-0.5 text-inherit dark:bg-amber-400/30"
      >
        {text.slice(idx, idx + query.length)}
      </mark>
    );
    cursor = idx + query.length;
    idx = lowText.indexOf(lowQuery, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

const CATEGORY_LABEL: Record<GameLogSource["category"], string> = {
  bml: "BML",
  player: "Player",
  wine: "Wine",
  other: "Log"
};

export default function GameLogs() {
  const t = useT();
  const navigate = useNavigate();
  const instancePath = useAppStore(s => s.selectedInstanceData?.path);
  const gameRunning = useAppStore(s => s.runningInstancePid != null);

  useWaitForSelectedInstance();

  const [sources, setSources] = useState<GameLogSource[]>([]);
  const [activeId, setActiveId] = useState<string>("");
  const [logData, setLogData] = useState<GameLogContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [maxBytes, setMaxBytes] = useState(DEFAULT_TAIL_BYTES);

  const [search, setSearch] = useState("");
  const [levelFilter, setLevelFilter] = useState<LogLevel>("all");
  const [wrapLines, setWrapLines] = useState(true);
  const [autoFollow, setAutoFollow] = useState(gameRunning);

  const viewportRef = useRef<HTMLDivElement>(null);
  const lastMetaRef = useRef<{ path: string; size: number; modTime: number; maxBytes: number } | null>(
    null
  );

  // Auto-enable live follow when the game launches
  useEffect(() => {
    if (gameRunning) setAutoFollow(true);
  }, [gameRunning]);

  const activeSource = useMemo(
    () => sources.find(s => s.id === activeId) ?? sources[0] ?? null,
    [sources, activeId]
  );

  const scrollToBottom = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const refreshSourcesAndContent = useCallback(
    async (opts?: { forceRead?: boolean; targetId?: string; readLimit?: number }) => {
      if (!instancePath) return;
      const force = opts?.forceRead ?? false;
      const limit = opts?.readLimit ?? maxBytes;

      if (force) setLoading(true);
      try {
        const list = await backend.logs.list(instancePath);
        setSources(list);

        const desiredId = opts?.targetId ?? activeId;
        let chosen = list.find(s => s.id === desiredId);
        if (!chosen && list.length > 0) {
          // Prefer first existing non-empty source (BML / Player), otherwise first slot
          chosen = list.find(s => s.exists && s.size > 0) ?? list.find(s => s.exists) ?? list[0];
          setActiveId(chosen.id);
        }
        if (!chosen) {
          setLogData(null);
          return;
        }

        const prev = lastMetaRef.current;
        const unchanged =
          !force &&
          prev &&
          prev.path === chosen.path &&
          prev.size === chosen.size &&
          prev.modTime === chosen.modTime &&
          prev.maxBytes === limit;
        if (unchanged) return;

        const content = await backend.logs.read(chosen.path, limit);
        lastMetaRef.current = {
          path: chosen.path,
          size: content.totalSize,
          modTime: content.modTime,
          maxBytes: limit
        };
        setLogData(content);
      } catch (e) {
        if (force) {
          message.error(
            t("gameLogs.loadFailed", {
              reason: e instanceof Error ? e.message : String(e)
            })
          );
        }
      } finally {
        if (force) setLoading(false);
      }
    },
    [instancePath, activeId, maxBytes, t]
  );

  // Initial load & when instance / active source / readLimit changes
  useEffect(() => {
    lastMetaRef.current = null;
    void refreshSourcesAndContent({ forceRead: true });
  }, [instancePath, activeId, maxBytes]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live tail polling when autoFollow is enabled
  useEffect(() => {
    if (!autoFollow || !instancePath) return;
    const timer = setInterval(() => {
      void refreshSourcesAndContent({ forceRead: false });
    }, 1500);
    return () => clearInterval(timer);
  }, [autoFollow, instancePath, refreshSourcesAndContent]);

  // Auto-scroll to bottom when log updates in auto-follow mode
  useEffect(() => {
    if (autoFollow && logData?.content) {
      requestAnimationFrame(scrollToBottom);
    }
  }, [autoFollow, logData?.modTime, logData?.totalSize, logData?.path, scrollToBottom]);

  const parsedLines = useMemo<ParsedLine[]>(() => {
    const raw = logData?.content ?? "";
    if (!raw) return [];
    const arr = raw.endsWith("\n") ? raw.slice(0, -1).split("\n") : raw.split("\n");
    return arr.map((text, idx) => ({
      no: idx + 1,
      text,
      level: detectLineLevel(text)
    }));
  }, [logData?.content]);

  const counts = useMemo(() => {
    let error = 0;
    let warn = 0;
    for (const line of parsedLines) {
      if (line.level === "error") error++;
      else if (line.level === "warn") warn++;
    }
    return { total: parsedLines.length, error, warn };
  }, [parsedLines]);

  const query = search.trim();
  const filteredLines = useMemo(() => {
    const lowQuery = query.toLowerCase();
    return parsedLines.filter(line => {
      if (levelFilter === "error" && line.level !== "error") return false;
      if (levelFilter === "warn" && line.level !== "warn" && line.level !== "error")
        return false;
      if (levelFilter === "info" && line.level === "debug") return false;
      if (lowQuery && !line.text.toLowerCase().includes(lowQuery)) return false;
      return true;
    });
  }, [parsedLines, levelFilter, query]);

  const onSelectSource = (src: GameLogSource) => {
    if (src.id === activeSource?.id) return;
    setMaxBytes(DEFAULT_TAIL_BYTES);
    setActiveId(src.id);
  };

  const onCopy = async () => {
    if (filteredLines.length === 0) return;
    const text = filteredLines.map(l => l.text).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      message.success(t("gameLogs.copied", { count: filteredLines.length }));
    } catch {
      message.error(t("gameLogs.copyFailed"));
    }
  };

  const onOpenLocation = () => {
    if (!activeSource?.exists) return;
    void backend.openInExplorer(activeSource.path);
  };

  const onClear = () => {
    if (!activeSource?.exists) return;
    dialog.warning({
      title: t("gameLogs.clearConfirmTitle"),
      content: t("gameLogs.clearConfirmBody", { name: activeSource.name }),
      positiveText: t("gameLogs.clear"),
      negativeText: t("common.dialog.cancel"),
      onPositiveClick: async () => {
        try {
          await backend.logs.clear(activeSource.path);
          message.success(t("gameLogs.cleared"));
          lastMetaRef.current = null;
          await refreshSourcesAndContent({ forceRead: true });
        } catch (e) {
          message.error(
            t("gameLogs.clearFailed", {
              reason: e instanceof Error ? e.message : String(e)
            })
          );
        }
      }
    });
  };

  if (!instancePath) return null;

  const subtitle = activeSource ? (
    <span className="flex flex-wrap items-center gap-x-2">
      <span className="font-mono">{activeSource.relPath}</span>
      {activeSource.exists && (
        <>
          <span className="text-muted-foreground/40">·</span>
          <span className="tabular-nums">{formatBytes(activeSource.size)}</span>
          {activeSource.modTime > 0 && (
            <>
              <span className="text-muted-foreground/40">·</span>
              <span className="tabular-nums">{formatModTime(activeSource.modTime)}</span>
            </>
          )}
        </>
      )}
    </span>
  ) : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        icon={ScrollText}
        title={
          <span className="flex items-center gap-2">
            {t("gameLogs.title")}
            {autoFollow && (
              <Badge
                variant="secondary"
                className="gap-1.5 border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0 text-[10px] font-medium text-emerald-600 dark:text-emerald-400"
              >
                <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
                {t("gameLogs.liveBadge")}
              </Badge>
            )}
          </span>
        }
        subtitle={subtitle}
        actions={
          <>
            <Button
              size="sm"
              variant={autoFollow ? "secondary" : "outline"}
              onClick={() => setAutoFollow(v => !v)}
              className={cn(
                autoFollow &&
                  "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300"
              )}
            >
              <Radio className={cn("size-3.5", autoFollow && "animate-pulse")} />
              {t("gameLogs.autoFollow")}
            </Button>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="outline"
                  onClick={() => void refreshSourcesAndContent({ forceRead: true })}
                  disabled={loading}
                  aria-label={t("gameLogs.refresh")}
                >
                  <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("gameLogs.refresh")}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="outline"
                  onClick={() => void onCopy()}
                  disabled={filteredLines.length === 0}
                  aria-label={t("gameLogs.copy")}
                >
                  <Copy className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("gameLogs.copy")}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="outline"
                  onClick={onOpenLocation}
                  disabled={!activeSource?.exists}
                  aria-label={t("gameLogs.openFolder")}
                >
                  <FolderOpen className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("gameLogs.openFolder")}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="outline"
                  onClick={onClear}
                  disabled={!activeSource?.exists || activeSource.size === 0}
                  aria-label={t("gameLogs.clear")}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("gameLogs.clear")}</TooltipContent>
            </Tooltip>
          </>
        }
      />

      {/* Source Tabs + Filter Bar */}
      <div className="flex shrink-0 flex-col gap-2.5 border-b bg-background/70 px-5 py-2.5 backdrop-blur-sm">
        {/* Log source selector */}
        <div className="flex flex-wrap items-center gap-1.5">
          {sources.map(src => {
            const active = src.id === activeSource?.id;
            return (
              <button
                key={src.id}
                type="button"
                onClick={() => onSelectSource(src)}
                className={cn(
                  "flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors",
                  active
                    ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                    : "border-transparent bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full",
                    src.exists && src.size > 0
                      ? "bg-emerald-500"
                      : src.exists
                        ? "bg-amber-500/70"
                        : "bg-muted-foreground/35"
                  )}
                />
                <span className="rounded bg-background/70 px-1 py-px text-[10px] font-medium text-muted-foreground">
                  {CATEGORY_LABEL[src.category]}
                </span>
                <span className="font-mono">{src.name}</span>
                {src.exists && (
                  <span className="text-[11px] text-muted-foreground/80 tabular-nums">
                    {formatBytes(src.size)}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Search & Level filters */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={t("gameLogs.searchPlaceholder")}
              className="h-8 pr-7 pl-8 text-xs"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 rounded-md border bg-muted/40 p-0.5">
            {(
              [
                { id: "all", label: t("gameLogs.level.all"), count: counts.total },
                { id: "error", label: t("gameLogs.level.error"), count: counts.error },
                { id: "warn", label: t("gameLogs.level.warn"), count: counts.warn },
                { id: "info", label: t("gameLogs.level.info") }
              ] as const
            ).map(item => {
              const active = levelFilter === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setLevelFilter(item.id)}
                  className={cn(
                    "flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs transition-colors",
                    active
                      ? "bg-background font-medium text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>{item.label}</span>
                  {"count" in item && item.count > 0 && (
                    <span
                      className={cn(
                        "rounded-full px-1 text-[10px] tabular-nums",
                        item.id === "error"
                          ? "bg-destructive/15 text-destructive"
                          : item.id === "warn"
                            ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                            : "bg-muted text-muted-foreground"
                      )}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon-sm"
                  variant={wrapLines ? "secondary" : "outline"}
                  onClick={() => setWrapLines(v => !v)}
                  aria-label={t("gameLogs.wrapLines")}
                >
                  <WrapText className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("gameLogs.wrapLines")}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="outline"
                  onClick={scrollToBottom}
                  disabled={filteredLines.length === 0}
                  aria-label={t("gameLogs.scrollToBottom")}
                >
                  <ArrowDownToLine className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("gameLogs.scrollToBottom")}</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </div>

      {/* Main Log Content Area */}
      <div className="flex min-h-0 flex-1 flex-col p-4">
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card/90 shadow-xs backdrop-blur-xs">
          {logData?.truncated && (
            <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-amber-500/10 px-3.5 py-1.5 text-xs text-amber-700 dark:text-amber-300">
              <span>
                {t("gameLogs.truncatedHint", {
                  shown: formatBytes(maxBytes),
                  total: formatBytes(logData.totalSize)
                })}
              </span>
              {maxBytes < FULL_LOAD_BYTES && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs text-amber-800 hover:bg-amber-500/20 dark:text-amber-200"
                  onClick={() => setMaxBytes(FULL_LOAD_BYTES)}
                >
                  {t("gameLogs.loadMore")}
                </Button>
              )}
            </div>
          )}

          {!activeSource?.exists ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-8 text-center">
              <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                <FileWarning className="size-5" />
              </span>
              <p className="text-sm font-medium">{t("gameLogs.notFoundTitle")}</p>
              <p className="max-w-md text-xs text-muted-foreground">
                {activeSource?.category === "player"
                  ? t("gameLogs.playerNotFoundHint", { path: activeSource.relPath })
                  : t("gameLogs.notFoundHint", { path: activeSource?.relPath ?? "" })}
              </p>
              {activeSource?.category === "player" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-1"
                  onClick={() => navigate("/options")}
                >
                  {t("gameLogs.goToOptions")}
                </Button>
              )}
            </div>
          ) : parsedLines.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
              <p className="text-sm font-medium text-muted-foreground">
                {t("gameLogs.emptyFile")}
              </p>
            </div>
          ) : filteredLines.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-8 text-center">
              <p className="text-sm font-medium text-muted-foreground">
                {t("gameLogs.noMatches")}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setSearch("");
                  setLevelFilter("all");
                }}
              >
                {t("gameLogs.resetFilter")}
              </Button>
            </div>
          ) : (
            <div
              ref={viewportRef}
              className="min-h-0 flex-1 overflow-auto py-2 font-mono text-[12px] leading-[1.55] select-text [scrollbar-width:thin]"
            >
              <div className={cn("min-w-full", !wrapLines && "w-max")}>
                {filteredLines.map(line => (
                  <div
                    key={line.no}
                    className={cn(
                      "flex gap-3 px-3 py-px hover:bg-muted/50",
                      line.level === "error" &&
                        "bg-destructive/8 text-destructive dark:bg-destructive/15",
                      line.level === "warn" &&
                        "bg-amber-500/8 text-amber-700 dark:bg-amber-500/12 dark:text-amber-300",
                      line.level === "debug" && "text-muted-foreground/75"
                    )}
                  >
                    <span className="w-10 shrink-0 text-right text-[11px] text-muted-foreground/45 tabular-nums select-none">
                      {line.no}
                    </span>
                    <span
                      className={cn(
                        "flex-1",
                        wrapLines ? "break-all whitespace-pre-wrap" : "whitespace-pre"
                      )}
                    >
                      {query ? highlightText(line.text, query) : line.text || "\u00A0"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Subtle footer status bar */}
          {activeSource?.exists && parsedLines.length > 0 && (
            <div className="flex shrink-0 items-center justify-between border-t bg-muted/30 px-3.5 py-1 text-[11px] text-muted-foreground tabular-nums">
              <span>
                {filteredLines.length === parsedLines.length
                  ? t("gameLogs.lineCount", { count: parsedLines.length })
                  : t("gameLogs.filteredCount", {
                      matched: filteredLines.length,
                      total: parsedLines.length
                    })}
              </span>
              <span className="truncate font-mono opacity-75">{activeSource.path}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
