/**
 * BML / BML+ mod 配置里 `K` 项的按键映射。
 *
 * mod 配置（`ModLoader/Configs/*.cfg`）存的是 Virtools 的 `CKKEYBOARD`，也就是 DirectInput 扫描码
 * （R = 0x13、F1 = 0x3B、↑ = 0xC8）。这和游戏选项（`Database.tdb`）里按键的编号是两套东西，
 * 不能用 `key.ts` 的表：那张表的 R 是 17，写进 mod 配置会变成 W，而且没有 F 键。
 *
 * 收录的是 BML+ 自己的设置菜单认得的按键（见 BML+ 的 `CKKeyToImGuiKey`）。
 * `code` 是 `KeyboardEvent.code`，按物理键位对应，跟键盘布局、输入法无关。
 */
type CkKey = KeySchema & { code?: string };

const key = (
  id: number,
  name: string,
  code: string,
  extra?: Partial<CkKey>
): CkKey => ({
  id,
  name,
  code,
  ...extra
});

const letter = (ch: string, id: number) => key(id, ch, `Key${ch}`);
const digit = (ch: string, id: number) => key(id, ch, `Digit${ch}`);
const fn = (n: number, id: number) => key(id, `F${n}`, `F${n}`);
const spacer = (width: number): CkKey => ({
  id: -1,
  name: "",
  spacer: true,
  width
});

/** 虚拟键盘布局：主键区 + 右侧编辑键 / 方向键（小键盘不画，按物理键仍可绑定） */
export const ckKeySchema: CkKey[][] = [
  [
    spacer(2),
    fn(1, 0x3b),
    fn(2, 0x3c),
    fn(3, 0x3d),
    fn(4, 0x3e),
    fn(5, 0x3f),
    fn(6, 0x40),
    fn(7, 0x41),
    fn(8, 0x42),
    fn(9, 0x43),
    fn(10, 0x44),
    fn(11, 0x57),
    fn(12, 0x58)
  ],
  [
    key(0x29, "`", "Backquote"),
    digit("1", 0x02),
    digit("2", 0x03),
    digit("3", 0x04),
    digit("4", 0x05),
    digit("5", 0x06),
    digit("6", 0x07),
    digit("7", 0x08),
    digit("8", 0x09),
    digit("9", 0x0a),
    digit("0", 0x0b),
    key(0x0c, "-", "Minus"),
    key(0x0d, "=", "Equal"),
    key(0x0e, "BackSpace", "Backspace", { width: 2 }),
    spacer(0.5),
    key(0xd2, "Insert", "Insert", { display: "Ins" }),
    key(0xc7, "Home", "Home"),
    key(0xc9, "Page Up", "PageUp", { display: "PgUp" })
  ],
  [
    key(0x0f, "Tab", "Tab", { width: 1.5 }),
    letter("Q", 0x10),
    letter("W", 0x11),
    letter("E", 0x12),
    letter("R", 0x13),
    letter("T", 0x14),
    letter("Y", 0x15),
    letter("U", 0x16),
    letter("I", 0x17),
    letter("O", 0x18),
    letter("P", 0x19),
    key(0x1a, "[", "BracketLeft"),
    key(0x1b, "]", "BracketRight"),
    key(0x2b, "\\", "Backslash", { width: 1.5 }),
    spacer(0.5),
    key(0xd3, "Delete", "Delete", { display: "Del" }),
    key(0xcf, "End", "End"),
    key(0xd1, "Page Down", "PageDown", { display: "PgDn" })
  ],
  [
    key(0x3a, "Caps Lock", "CapsLock", { display: "Caps", width: 1.75 }),
    letter("A", 0x1e),
    letter("S", 0x1f),
    letter("D", 0x20),
    letter("F", 0x21),
    letter("G", 0x22),
    letter("H", 0x23),
    letter("J", 0x24),
    letter("K", 0x25),
    letter("L", 0x26),
    key(0x27, ";", "Semicolon"),
    key(0x28, "'", "Quote"),
    key(0x1c, "Enter", "Enter", { width: 2.25 })
  ],
  [
    key(0x2a, "Shift", "ShiftLeft", { width: 2.25 }),
    letter("Z", 0x2c),
    letter("X", 0x2d),
    letter("C", 0x2e),
    letter("V", 0x2f),
    letter("B", 0x30),
    letter("N", 0x31),
    letter("M", 0x32),
    key(0x33, ",", "Comma"),
    key(0x34, ".", "Period"),
    key(0x35, "/", "Slash"),
    key(0x36, "Right Shift", "ShiftRight", { display: "R-Shift", width: 2.75 }),
    spacer(1.5),
    key(0xc8, "Up", "ArrowUp", { display: "↑" })
  ],
  [
    key(0x1d, "Ctrl", "ControlLeft", { width: 1.5 }),
    key(0x38, "Alt", "AltLeft", { width: 1.5 }),
    key(0x39, "Space", "Space", { width: 9 }),
    key(0xb8, "Right Alt", "AltRight", { display: "R-Alt", width: 1.5 }),
    key(0x9d, "Right Ctrl", "ControlRight", { display: "R-Ctrl", width: 1.5 }),
    spacer(0.5),
    key(0xcb, "Left", "ArrowLeft", { display: "←" }),
    key(0xd0, "Down", "ArrowDown", { display: "↓" }),
    key(0xcd, "Right", "ArrowRight", { display: "→" })
  ]
];

/** 不在虚拟键盘上、但按物理键可以绑定的键 */
const ckExtraKeys: CkKey[] = [
  key(0x45, "Num Lock", "NumLock"),
  key(0x46, "Scroll Lock", "ScrollLock"),
  key(0x52, "Num 0", "Numpad0"),
  key(0x4f, "Num 1", "Numpad1"),
  key(0x50, "Num 2", "Numpad2"),
  key(0x51, "Num 3", "Numpad3"),
  key(0x4b, "Num 4", "Numpad4"),
  key(0x4c, "Num 5", "Numpad5"),
  key(0x4d, "Num 6", "Numpad6"),
  key(0x47, "Num 7", "Numpad7"),
  key(0x48, "Num 8", "Numpad8"),
  key(0x49, "Num 9", "Numpad9"),
  key(0x53, "Num .", "NumpadDecimal"),
  key(0xb5, "Num /", "NumpadDivide"),
  key(0x37, "Num *", "NumpadMultiply"),
  key(0x4a, "Num -", "NumpadSubtract"),
  key(0x4e, "Num +", "NumpadAdd"),
  key(0x9c, "Num Enter", "NumpadEnter")
];

const allCkKeys = [...ckKeySchema.flat(1), ...ckExtraKeys].filter(
  k => !k.spacer
);

/** `CKKEYBOARD` 值 → 按键名；不认识的返回 undefined（调用方显示原数字） */
export const getCkKeyName = (id: number) =>
  allCkKeys.find(k => k.id === id)?.name;

/** `KeyboardEvent.code` → `CKKEYBOARD`；BML+ 认不出的键返回 undefined */
export const getCkKeyByPhysicCode = (code: string) =>
  allCkKeys.find(k => k.code === code)?.id;
