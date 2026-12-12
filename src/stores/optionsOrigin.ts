/**
 * 刚从 Database.tdb 读出来的 options 对象。
 *
 * 写回订阅（stores/options.ts）看到的是「options 换了引用」，分不清是用户改的还是
 * 刚从磁盘读的。读出来的对象登记在这里，订阅就跳过它 —— 否则每次加载实例 / 游戏退出后
 * 重读，都会把同一份数据原样写回一遍。
 */
const fromDisk = new WeakSet<object>();

export function markOptionsFromDisk<T extends object>(options: T): T {
  fromDisk.add(options);
  return options;
}

export function isOptionsFromDisk(options: object): boolean {
  return fromDisk.has(options);
}
