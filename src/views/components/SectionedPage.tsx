import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from "react";
import { cn } from "@/lib/utils";
import SettingsNav, { type NavItem } from "@/views/components/SettingsNav";

/** 分区滚动到位时与顶部的间距（和 scroll-mt-4 一致） */
const SECTION_GAP = 16;

/**
 * 「左侧导航 + 右侧分区滚动」的页面骨架（游戏选项、启动器设置、游戏录制共用）。
 *
 * - 分区用 <PageSection id>（渲染成 `section#section-<id>[data-section]`）。
 * - 点导航：立即高亮并平滑滚到该分区顶部；滚动期间不让滚动监听改高亮，免得一路闪过中间的分区。
 * - 底部按「视口高度 − 最后一个分区的高度」留白，点最后一项也能把它滚到顶部；
 *   内容已经滚到底时，高亮最后一项。
 */
export default function SectionedPage({
  nav,
  header,
  children,
  maxWidth = "max-w-4xl"
}: {
  nav: NavItem[];
  header: ReactNode;
  children: ReactNode;
  maxWidth?: string;
}) {
  const scrollRoot = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState(nav[0]?.id ?? "");
  const [spacer, setSpacer] = useState(0);
  /** 点导航触发的平滑滚动还没结束 */
  const scrolling = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  /** 分区出现 / 消失时加一（数据加载完才渲染的分区也要算进来） */
  const [layoutVersion, setLayoutVersion] = useState(0);
  const navKey = nav.map(n => n.id).join(",") + ":" + layoutVersion;

  useEffect(() => {
    const el = content.current;
    if (!el) return;
    const mo = new MutationObserver(() => setLayoutVersion(v => v + 1));
    mo.observe(el, { childList: true });
    return () => mo.disconnect();
  }, []);

  // 底部留白：让最后一个分区能滚到顶部
  useLayoutEffect(() => {
    const root = scrollRoot.current;
    if (!root) return;
    const update = () => {
      const sections = root.querySelectorAll<HTMLElement>("[data-section]");
      const last = sections[sections.length - 1];
      if (!last) return setSpacer(0);
      setSpacer(
        Math.max(0, root.clientHeight - last.offsetHeight - SECTION_GAP)
      );
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(root);
    root
      .querySelectorAll<HTMLElement>("[data-section]")
      .forEach(el => ro.observe(el));
    return () => ro.disconnect();
  }, [navKey]);

  // 滚动监听：最靠上的、进入顶部 10%~20% 区间的分区就是当前项
  useEffect(() => {
    const root = scrollRoot.current;
    if (!root) return;
    const observer = new IntersectionObserver(
      entries => {
        if (scrolling.current) return;
        const visible = entries
          .filter(e => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0])
          setActiveId(
            (visible[0].target as HTMLElement).id.replace("section-", "")
          );
      },
      { root, rootMargin: "-10% 0px -80% 0px", threshold: 0 }
    );
    root.querySelectorAll("[data-section]").forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [navKey]);

  // 平滑滚动结束（scrollend；老内核兜底用定时器）后恢复监听
  useEffect(() => {
    const root = scrollRoot.current;
    if (!root) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      scrolling.current = false;
    };
    const onScroll = () => {
      if (!scrolling.current) return;
      clearTimeout(timer);
      timer = setTimeout(done, 150);
    };
    root.addEventListener("scrollend", done);
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      root.removeEventListener("scrollend", done);
      root.removeEventListener("scroll", onScroll);
    };
  }, []);

  const onSelect = useCallback((id: string) => {
    const root = scrollRoot.current;
    const el = document.getElementById(`section-${id}`);
    if (!root || !el) return;
    setActiveId(id);
    const top =
      el.getBoundingClientRect().top -
      root.getBoundingClientRect().top +
      root.scrollTop -
      SECTION_GAP;
    if (Math.abs(root.scrollTop - top) < 2) return;
    scrolling.current = true;
    root.scrollTo({ top, behavior: "smooth" });
  }, []);

  return (
    <div className="flex h-full overflow-hidden">
      <aside className="flex w-48 shrink-0 flex-col overflow-y-auto border-r bg-background/85">
        <SettingsNav items={nav} activeId={activeId} onSelect={onSelect} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {header}
        <div
          ref={scrollRoot}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain [will-change:scroll-position]"
        >
          <div
            ref={content}
            className={cn(
              "stagger mx-auto flex w-full flex-col gap-4 px-5 pt-5 lg:px-6 lg:pt-6",
              maxWidth
            )}
          >
            {children}
          </div>
          <div aria-hidden style={{ height: Math.max(spacer, 24) }} />
        </div>
      </div>
    </div>
  );
}

/** 分区：导航项的 id 对应这里的 id */
export function PageSection({
  id,
  children
}: {
  id: string;
  children: ReactNode;
}) {
  return (
    <section id={`section-${id}`} data-section className="scroll-mt-4">
      {children}
    </section>
  );
}
