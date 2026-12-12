import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { open as openUrl } from "@/platform/shell";
import { hubOrigin, hubResourceId } from "@/services/hub";
import { hubImageUrl } from "@/services/hubApi";
import { useHubStore } from "@/stores/hub";
import { cn } from "@/lib/utils";

/**
 * 描述里的链接：资源站自己的资源在启动器里打开，其余交给系统浏览器。
 * 内容是社区用户写的，而 openUrl 最终走 ShellExecute，所以**只放行 http / https**。
 */
function openLink(href: string) {
  let url: URL;
  try {
    url = new URL(href, hubOrigin());
  } catch {
    return;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  const id = hubResourceId(url);
  if (id) useHubStore.getState().open({ type: "package", id });
  else void openUrl(url.href);
}

const components: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      className="font-medium text-primary underline underline-offset-2 hover:no-underline"
      onClick={e => {
        e.preventDefault();
        if (href) openLink(href);
      }}
      onAuxClick={e => e.preventDefault()}
    >
      {children}
    </a>
  ),
  img: ({ src, alt }) =>
    typeof src === "string" ? (
      <img
        src={hubImageUrl(src)}
        alt={alt ?? ""}
        loading="lazy"
        className="my-2 h-auto max-h-80 rounded-md border"
      />
    ) : null
};

/**
 * 资源描述、评论的 Markdown。与资源站网页的口径一致：单换行算换行（旧描述大量靠它分段），
 * 不渲染原始 HTML（不要加 rehype-raw）。
 */
export default function HubMarkdown({
  children,
  className
}: {
  children: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "text-sm leading-relaxed break-words select-text",
        "[&_p]:my-2 [&>:first-child]:mt-0 [&>:last-child]:mb-0",
        "[&_:is(h1,h2,h3,h4)]:mt-4 [&_:is(h1,h2,h3,h4)]:mb-1.5 [&_:is(h1,h2,h3,h4)]:font-semibold",
        "[&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5",
        "[&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
        "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em]",
        "[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3",
        "[&_table]:my-3 [&_table]:block [&_table]:overflow-x-auto [&_table]:text-xs",
        "[&_:is(th,td)]:border [&_:is(th,td)]:px-2 [&_:is(th,td)]:py-1 [&_hr]:my-4",
        className
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={components}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
