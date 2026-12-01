import backend, { type LogLevel } from "@/backend";

/** 级别从粗到细；Rust 只记到 `maxLevel` 为止，更细的不转发 */
const LEVELS: (LogLevel | "off")[] = [
  "off",
  "error",
  "warn",
  "info",
  "debug",
  "trace"
];

/**
 * Rust 那边会记录的最详细级别。没问到之前先全转发（启动早期的日志不能丢），
 * 问到之后只转发会被记下的 —— 默认（没设 `RUST_LOG`）只有 error，
 * 其余 console 调用就不用每条都序列化一遍再走一趟 IPC。
 */
let maxLevel = LEVELS.length - 1;

export const registerLoggers = () => {
  // hook console functions
  hookConsoleFunction("error", "error", console.error);
  hookConsoleFunction("info", "info", console.info);
  hookConsoleFunction("info", "log", console.log);
  hookConsoleFunction("warn", "warn", console.warn);
  hookConsoleFunction("debug", "debug", console.debug);
  hookConsoleFunction("trace", "trace", console.trace);

  void backend
    .logLevel()
    .then(level => {
      const index = LEVELS.indexOf(level);
      if (index >= 0) maxLevel = index;
    })
    .catch(() => {
      // 老后端没有这个命令：照旧全转发
    });

  window.addEventListener("unhandledrejection", event => {
    console.error(event.reason);
  });

  // 未捕获的同步异常（包括 React 渲染时抛的：它会再抛一次到这里）。不挂这个的话日志里只剩
  // React 那句「The above error occurred in <X>」，真正的错误信息丢了
  window.addEventListener("error", event => {
    console.error(event.error ?? event.message);
  });
};

/** 对象转成日志文本；循环引用之类序列化不了的退回 String()，日志本身不能抛错 */
const stringify = (arg: unknown): string => {
  if (arg instanceof Error) return arg.stack ?? String(arg);
  if (typeof arg !== "object" || arg === null) return String(arg);
  try {
    return JSON.stringify(arg, null, 2);
  } catch {
    return String(arg);
  }
};

const hookConsoleFunction = (
  level: LogLevel,
  funcName: keyof typeof console,
  func: (...args: any[]) => void
) => {
  const index = LEVELS.indexOf(level);
  console[funcName] = ((...args: unknown[]) => {
    func.call(console, ...args);
    if (index > maxLevel) return;
    void backend.log(level, args.map(stringify).join(", ")).catch(() => {
      // 转发失败（窗口正在关）就算了，别再 console.error 绕回来
    });
  }) as any;
};
