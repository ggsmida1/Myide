import { Keymap, Mode, pretty } from "./keys";

/** Hints shown per mode: command id and a short label. */
const HINTS: Record<Mode, [string, string][]> = {
  normal: [["mode.tab", "标签页"], ["mode.pane", "窗格"], ["mode.locked", "锁定"], ["palette", "命令"]],
  tab: [["tab.prev", "上一个"], ["tab.next", "下一个"], ["tab.goto.1", "跳转"], ["terminal.new", "新建"], ["tab.close", "关闭"], ["tab.rename", "重命名"], ["mode.normal", "完成"]],
  pane: [["tree.focus", "目录"], ["content.focus", "内容"], ["mode.normal", "完成"]],
  locked: [["mode.normal", "解锁"]],
};

const MODE_LABELS: Record<Mode, string> = { normal: "普通", tab: "标签页", pane: "窗格", locked: "已锁定" };
const TREE_HINTS: [string, string][] = [["J/K", "移动"], ["L/↵", "打开"], ["H", "关闭"], ["Esc", "退出"]];

/** In a terminal only ⌘ keys reach the app, so these replace the mode keys. */
const TERMINAL_HINTS: [string, string][] = [["tab.prev", "上一个"], ["tab.next", "下一个"], ["terminal.new", "新建"], ["terminal.splitRight", "分屏"], ["terminal.splitDown", "向下分屏"], ["tab.close", "关闭"], ["tree.focus", "目录"], ["palette", "命令"]];

/** zellij-style bar: the current mode and the keys that do something in it. */
export function StatusBar({ mode, keymap, treeFocus, termFocus, running, waiting, onActive }: {
  mode: Mode; keymap: Keymap; treeFocus: boolean; termFocus: boolean;
  /** Sessions in a turn, and sessions waiting for an approval. */
  running: number; waiting: number;
  /** Opens the next of those sessions. */
  onActive: () => void;
}) {
  const terminal = termFocus && mode === "normal";
  const hints = (terminal ? TERMINAL_HINTS : HINTS[mode])
    .map(([cmd, label]) => {
      const keys = (mode === "normal" ? keymap.normal[cmd] : keymap[mode][cmd])?.filter((k) => !terminal || k.includes("Cmd"));
      if (!keys?.length) return null;
      return [cmd === "tab.goto.1" ? "1-9" : pretty(keys[0]), label] as const;
    })
    .filter((h): h is readonly [string, string] => h !== null);
  return (
    <footer className={`status-bar mode-${mode}`}>
      <span className="status-mode" title={terminal ? "不带 ⌘ 的按键会发送到终端" : undefined}>
        {treeFocus && mode === "normal" ? "目录" : terminal ? "终端" : MODE_LABELS[mode]}
      </span>
      {(treeFocus && mode === "normal" ? TREE_HINTS : hints).map(([k, label]) => (
        <span key={label} className="status-hint"><kbd>{k}</kbd> {label}</span>
      ))}
      {running + waiting > 0 && (
        <button className={`status-active ${waiting ? "waiting" : ""}`} onClick={onActive} title="打开下一个正在运行或等待处理的会话">
          {running > 0 && <span><span className="dot running" /> {running} 个运行中</span>}
          {waiting > 0 && <span><span className="dot waiting" /> {waiting} 个待处理</span>}
        </button>
      )}
    </footer>
  );
}
