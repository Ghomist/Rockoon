import { Component, type ErrorInfo, type ReactNode } from "react";
import { RotateCcw, TriangleAlert } from "lucide-react";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";

interface Props {
  children: ReactNode;
  /** 换了这个值就清掉错误（比如切换页面时），不必整个重载 */
  resetKey?: unknown;
  /** 整个窗口级别的兜底：占满屏幕 */
  fullscreen?: boolean;
}

interface State {
  error: Error | null;
}

/**
 * 渲染出错时显示一个可恢复的提示，而不是整个窗口白屏。
 * 页面级（包住路由）出错时侧边栏还在，换个页面就恢复；窗口级只能重新加载。
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("UI crashed:", error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey)
      this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div
        className={
          this.props.fullscreen
            ? "flex h-screen items-center justify-center bg-background p-6 text-foreground"
            : "flex h-full items-center justify-center p-6"
        }
      >
        <div className="flex max-w-md flex-col items-center gap-3 text-center">
          <span className="flex size-11 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
            <TriangleAlert className="size-5" />
          </span>
          <p className="text-base font-semibold">{t("errorBoundary.title")}</p>
          <p className="text-sm text-muted-foreground">
            {t("errorBoundary.desc")}
          </p>
          <pre className="max-h-32 w-full overflow-auto rounded-lg border bg-muted/40 p-2 text-left font-mono text-xs whitespace-pre-wrap text-muted-foreground">
            {error.message || String(error)}
          </pre>
          <div className="flex gap-2">
            {!this.props.fullscreen && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => this.setState({ error: null })}
              >
                {t("errorBoundary.retry")}
              </Button>
            )}
            <Button size="sm" onClick={() => window.location.reload()}>
              <RotateCcw />
              {t("errorBoundary.reload")}
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
