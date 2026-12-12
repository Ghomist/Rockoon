type AppStore = {
  /** 当前选中的实例信息 */
  selectedInstanceData?: InstanceData;

  /** 当前运行的实例路径 */
  runningInstancePath?: string;

  /** 当前运行的实例 PID */
  runningInstancePid?: number;

  /** 当前运行的实例启动时间 */
  runningInstanceTimestamp: number;
};
type Message = {
  id: number;
  message: string;
};

/** 主题色预设，见 styles.css 的 [data-accent] */
type AccentId =
  | "sky"
  | "indigo"
  | "violet"
  | "rose"
  | "amber"
  | "emerald"
  | "teal"
  | "slate";
/** 下载走的网络出口：system = 跟随系统代理，custom = 自定义代理，direct = 直连 */
type DownloadProxyMode = "system" | "custom" | "direct";
/** 下载站域名：primary = dl.ballance.top（默认），mirror = dl.bcrc.site（被运营商拦时切） */
type DownloadOriginMode = "primary" | "mirror";

type PreferenceStore = {
  /** 唯一实例（Ballance 安装目录）路径 */
  instancePath?: string;

  /** 启动后隐藏启动器窗口 */
  hideWinWhenLaunch: boolean;

  /** 退出启动器时关闭运行中的实例 */
  killInstanceWhenExit: boolean;

  /** 重置高分榜时的默认玩家名称 */
  highscoreDefaultPlayer: string;

  /** 是否启用背景视频 */
  enableBgv: boolean;

  /** 背景模糊 */
  backgroundBlur: number;

  /** 背景遮罩透明度 */
  maskOpacity: number;

  /** 自定义背景图 */
  backgroundImage?: string;

  /** 背景动效类型 */
  backgroundType:
    | "none"
    | "grid"
    | "particles"
    | "meteors"
    | "hexagon"
    | "aurora"
    | "isometric"
    | "balls";

  /** 下载站索引过期时间（分钟） */
  indexExpireTime: number;

  /** 语言 */
  language: string;

  /** 主题 */
  theme: "light" | "dark" | "auto";

  /** 主题色 */
  accent: AccentId;

  /** 当前路由（记住上次打开的页面） */
  route: string;

  /** 是否居中窗口 */
  centerWindow: boolean;

  /** 是否显示欢迎语 */
  showWelcome: boolean;

  /** 仅地图模式：直接启动地图时退出地图自动退出游戏 */
  mapOnlyMode: boolean;

  /** 直接进入关卡时的占位关卡号：0 = 随机（1~13），1~13 = 指定关卡 */
  levelSlot: number;

  /** 是否在游戏内显示 MOTD */
  ingameMotd: boolean;

  /** 游戏内 MOTD 内容 */
  ingameMotdContent: string;

  /** 点击地图行时是否弹出确认启动对话框 */
  confirmLaunchMap: boolean;

  /** 制图工具用的 Blender（用户手选的；没选就用自动找到的第一个） */
  blenderPath?: string;

  /** 启动器更新弹窗里勾了「跳过此版本」的版本号：启动时的自动检查不再提示它 */
  skippedUpdateVersion?: string;

  /** 下载代理模式（系统 / 自定义 / 直连） */
  downloadProxyMode: DownloadProxyMode;

  /** 自定义下载代理地址，如 http://127.0.0.1:7890（只有 custom 模式才用） */
  downloadProxy: string;

  /** 下载站用哪个域名：主域名被运营商拦时才需要切备用（不做自动切换） */
  downloadOriginMode: DownloadOriginMode;
};

type PatchRecordEntry = {
  tag: string;
  at: string;
};

type PatchRecord = Record<string, PatchRecordEntry>;

/** 保存在 `<instance>/.rockoon/instance.json` 的实例级持久化状态 */
type InstanceStateData = {
  /** 本实例总游玩时间（单位：秒） */
  playtime: number;

  /** 本实例上次游玩时间（毫秒时间戳）；没玩过为空 */
  lastPlayedAt?: number;

  /** 用户在本实例已经忽略过更新提示的补丁：{ [组件键]: 提示过的版本号 } */
  seenPatchVersions: Record<string, string>;

  /** 资源 id → 本实例已提示过的最新版本号：同一版本不再弹窗 */
  seenResourceUpdates: Record<string, number>;

  /** Rockoon 安装补丁的版本记录（PE 读不出版本时用于兜底展示） */
  patches: PatchRecord;
};

type ProfileStore = {
  /** .rockoon/profiles.json 的内容（配置档索引 + 当前 profile） */
  index: ProfileIndex;
};
