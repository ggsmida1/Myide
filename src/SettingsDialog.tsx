import { useEffect, useState } from "react";
import { GitBranch, Bell, Bot, Inbox, MessageSquare, Cpu, FileCog, Plus, Trash2, Palette, PanelTop, PenLine, RotateCcw, Settings as SettingsIcon, ShieldCheck, SquareTerminal, Tags, Type, X } from "lucide-react";
import type { ComponentType } from "react";
import { api, type AgentInfo } from "./api";
import { composing } from "./keys";

type Field = {
  /** `section.key` in config.toml. */
  key: string;
  label: string;
  kind: "text" | "number" | "select" | "bool" | "list";
  /** A bool that is off unless config.toml turns it on; the others are on unless turned off. */
  off?: boolean;
  /** A bool stored as "on" / "off" in config.toml instead of true / false. */
  onoff?: boolean;
  placeholder?: string;
  options?: { value: string; label: string }[];
  /** One line under the label saying what the setting does. */
  desc?: string;
};

type Section = {
  id: string;
  title: string;
  icon: ComponentType<{ size?: number }>;
  /** When changes take effect, if not right away. */
  note?: string;
  fields: Field[];
  /** The pane is the agents editor rather than a list of fields. */
  agents?: boolean;
};

const SECTIONS: Section[] = [
  {
    id: "appearance", title: "外观", icon: Palette,
    note: "在 🎨 菜单中选择配色以及浅色或深色模式。",
    fields: [
      { key: "appearance.font", label: "界面字体", kind: "text", placeholder: "系统默认", desc: "用于菜单、侧边栏和笔记" },
      { key: "appearance.mono_font", label: "等宽字体", kind: "text", placeholder: "ui-monospace", desc: "用于编辑器和代码。终端未单独设置字体时也会使用" },
      { key: "appearance.font_size", label: "界面字号", kind: "number", placeholder: "13", desc: "单位为像素" },
      { key: "appearance.editor_font_size", label: "编辑器字号", kind: "number", placeholder: "14", desc: "单位为像素" },
      {
        key: "appearance.content_width", label: "内容宽度", kind: "select", desc: "笔记和对话的显示宽度",
        options: [{ value: "", label: "较宽（默认）" }, { value: "normal", label: "标准" }, { value: "full", label: "全宽" }],
      },
      {
        key: "appearance.sidebar", label: "侧边栏", kind: "select", desc: "仅显示图标时，点击图标可在内容区上方展开对应列表",
        options: [{ value: "", label: "完整（默认）" }, { value: "rail", label: "仅图标" }],
      },
    ],
  },
  {
    id: "editor", title: "编辑器", icon: PenLine,
    fields: [
      {
        key: "editor.default_mode", label: "笔记打开方式", kind: "select", desc: "新笔记会直接进入编辑模式",
        options: [{ value: "", label: "预览（默认）" }, { value: "edit", label: "编辑" }, { value: "split", label: "分栏" }],
      },
      { key: "editor.autosave", label: "自动保存", kind: "bool", desc: "输入时自动保存笔记" },
      { key: "editor.vim", label: "Vim 键位", kind: "bool", desc: "在笔记中使用 Vim 模式编辑，输入 :w 保存" },
    ],
  },
  {
    id: "chat", title: "对话", icon: MessageSquare,
    fields: [
      {
        key: "chat.send", label: "发送消息的快捷键", kind: "select", desc: "用于会话对话。⌘+Enter 始终发送，其他未设为发送的按键用于换行",
        options: [{ value: "", label: "⌘+Enter（默认）" }, { value: "enter", label: "Enter（Shift+Enter 换行）" }, { value: "shift-enter", label: "Shift+Enter" }],
      },
    ],
  },
  {
    id: "tabs", title: "标签页", icon: PanelTop,
    fields: [
      {
        key: "tabs.position", label: "标签页位置", kind: "select", desc: "置于左侧时，每个标签页单独一行并显示完整标题",
        options: [{ value: "", label: "顶部横排（默认）" }, { value: "left", label: "左侧纵向列表" }],
      },
      {
        key: "tabs.side", label: "左侧标签栏", kind: "select", desc: "标签页位于左侧时生效",
        options: [{ value: "", label: "始终展开（默认）" }, { value: "hover", label: "仅显示图标，鼠标悬停时展开" }],
      },
      {
        key: "tabs.pinned_layout", label: "已固定的标签页", kind: "select", desc: "在标签页右键菜单中固定",
        options: [{ value: "", label: "放在标签栏前面（默认）" }, { value: "row", label: "在其他标签页上方单独成行" }],
      },
      {
        key: "tabs.overflow", label: "标签页超出可用空间时", kind: "select",
        options: [{ value: "", label: "滚动并显示未显示的数量（默认）" }, { value: "wrap", label: "自动换行" }],
      },
    ],
  },
  {
    id: "terminal", title: "终端", icon: SquareTerminal,
    note: "保存后新开的终端会使用这些设置。",
    fields: [
      { key: "terminal.shell", label: "Shell 程序", kind: "text", placeholder: "$SHELL", desc: "运行的程序，默认使用登录 Shell" },
      { key: "terminal.args", label: "参数", kind: "list", placeholder: "-l", desc: "以空格分隔" },
      { key: "terminal.font", label: "字体", kind: "text", placeholder: "等宽字体", desc: "默认使用等宽字体" },
      { key: "terminal.font_size", label: "字号", kind: "number", placeholder: "13", desc: "单位为像素" },
      { key: "terminal.ligatures", label: "字体连字", kind: "bool", off: true, desc: "在支持连字的字体中，将 ->、!=、|> 等字符组合显示为连字。默认关闭并使用 GPU 绘制，适合大量输出。" },
      {
        key: "terminal.cursor", label: "光标", kind: "select",
        options: [{ value: "", label: "方块（默认）" }, { value: "bar", label: "竖线" }, { value: "underline", label: "下划线" }],
      },
    ],
  },
  {
    id: "notifications", title: "通知", icon: Bell,
    fields: [
      { key: "notifications.enabled", label: "会话通知", kind: "bool", desc: "会话完成、失败或需要批准时发出通知" },
    ],
  },
  {
    id: "worktree", title: "工作树", icon: GitBranch,
    note: "新建的工作树使用此位置，其余设置作为新任务的默认选项。",
    fields: [
      { key: "worktree.dir", label: "存放位置", kind: "text", placeholder: "~/.marq/worktrees", desc: "会话工作树的存放位置，结构为 <location>/<repo>/<id>" },
      { key: "worktree.default", label: "在新工作树中运行", kind: "bool", desc: "新建任务时默认启用此选项" },
      {
        key: "worktree.base", label: "起始基线", kind: "select", desc: "新工作树分支的起点。留空时沿用上一次选择。",
        options: [{ value: "", label: "上次使用" }, { value: "latest", label: "默认分支的最新版本" }, { value: "head", label: "当前检出（HEAD）" }],
      },
    ],
  },
  {
    id: "inbox", title: "收件箱", icon: Inbox,
    note: "下次处理收件箱时生效，通常在 30 秒内。",
    fields: [
      { key: "inbox.parallel", label: "并行运行数", kind: "number", placeholder: "1", desc: "同时运行的定时任务和排队请求数量（1 到 8）。其他项目在收件箱中按加入顺序等待。" },
    ],
  },
  {
    id: "verify", title: "验证", icon: ShieldCheck,
    note: "请求或环境笔记中的 review: on|off 会覆盖对应任务的此项设置。",
    fields: [
      { key: "verify.review", label: "使用独立会话审查变更", kind: "bool", onoff: true, off: true, desc: "命令验证和验收通过后，由独立的只读会话检验变更并报告有证据的问题。" },
    ],
  },
  {
    id: "organize", title: "整理", icon: Tags,
    note: "会话启动时继承对应请求的属性。已有会话在 Marq 重启后应用。",
    fields: [
      { key: "organize.keys", label: "自定义属性", kind: "list", placeholder: "area epic", desc: "用于搜索、筛选和分组笔记与会话的 Markdown 元数据键，例如 area: billing。以空格分隔。" },
    ],
  },
  {
    id: "title", title: "任务标题", icon: Type,
    note: "下次生成任务标题时生效。所有模型都未返回时，使用任务的第一个标题或第一行。",
    fields: [
      { key: "title.models", label: "生成任务标题的模型", kind: "list", placeholder: "claude:haiku ollama", desc: "按所列顺序尝试，以空格分隔。可填写 agent 或 agent:model，例如 codex:gpt-6-luna、ollama:qwen3:4b。留空时先尝试 Claude Haiku，再尝试 Ollama。" },
    ],
  },
  {
    id: "agents", title: "智能体", icon: Bot, agents: true, fields: [],
    note: "Claude 之外的智能体通过 ACP 通信。下次启动任务时应用改动。",
  },
  {
    id: "ollama", title: "Ollama", icon: Cpu,
    note: "重启 Marq 后生效。",
    fields: [{ key: "ollama.url", label: "URL", kind: "text", placeholder: "http://127.0.0.1:11434", desc: "优先使用 $OLLAMA_HOST，未设置时使用此地址" }],
  },
];

const FIELDS = SECTIONS.flatMap((s) => s.fields);

type Values = Record<string, string | boolean>;

/** An agent in the Agents pane. Built-in agents can change their command; others are added here. */
type AgentRow = {
  id: string; label: string; command: string; args: string;
  builtin: boolean; defCommand: string; defArgs: string; installed: boolean;
  /** Added in this dialog and not saved yet: its id can still be typed. */
  fresh?: boolean;
};

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const rowOf = (a: AgentInfo): AgentRow => ({
  id: a.id, label: a.label, command: a.command, args: a.args.join(" "),
  builtin: a.builtin, defCommand: a.default_command, defArgs: a.default_args.join(" "), installed: a.installed,
});

const sameRow = (a: AgentRow | undefined, b: AgentRow) =>
  !!a && a.label === b.label && a.command === b.command && a.args === b.args;

const isDefaultRow = (r: AgentRow) => r.builtin && r.command === r.defCommand && r.args === r.defArgs;

/** A row added with Add agent and left empty is ignored. */
const blank = (r: AgentRow) => !!r.fresh && !r.id && !r.command.trim() && !r.args.trim() && !r.label.trim();

/** Why a row cannot be saved, if it cannot. */
function agentProblem(r: AgentRow, all: AgentRow[]): string | null {
  if (!ID_RE.test(r.id)) return "标识符只能使用英文字母、数字、- 或 _，并以字母或数字开头。";
  if (all.filter((o) => o.id === r.id).length > 1) return "已有智能体使用此标识符。";
  if (!r.command.trim()) return "请输入要运行的命令。";
  return null;
}

/** The `agents.<id>` changes that take the file from `initial` to `rows`; null removes an entry. */
function agentChanges(initial: AgentRow[], rows: AgentRow[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const args = (r: AgentRow) => r.args.trim().split(/\s+/).filter(Boolean);
  for (const r of rows.filter((r) => !blank(r))) {
    if (sameRow(initial.find((i) => i.id === r.id), r)) continue;
    if (isDefaultRow(r)) out[`agents.${r.id}`] = null;
    else if (r.builtin) out[`agents.${r.id}`] = { command: r.command.trim(), args: args(r) };
    else out[`agents.${r.id}`] = { ...(r.label.trim() && r.label.trim() !== r.id ? { label: r.label.trim() } : {}), command: r.command.trim(), args: args(r) };
  }
  for (const i of initial) if (!i.builtin && !rows.some((r) => r.id === i.id)) out[`agents.${i.id}`] = null;
  return out;
}

/** What the form shows when the key is absent from config.toml. */
const defaultOf = (f: Field): string | boolean => (f.kind === "bool" ? !f.off : "");

/** A field's value in the form: strings for inputs, booleans for checkboxes. */
function fromConfig(c: Record<string, unknown>, f: Field): string | boolean {
  const [section, name] = f.key.split(".");
  const v = (c[section] as Record<string, unknown> | undefined)?.[name];
  if (f.kind === "bool" && f.onoff) return v === "on" || v === true;
  if (f.kind === "bool") return f.off ? v === true : v !== false;
  if (Array.isArray(v)) return v.join(" ");
  return v == null ? "" : String(v);
}

/** The form value as TOML-bound JSON; null removes the key so the default applies. */
function toConfig(f: Field, v: string | boolean): unknown {
  if (f.kind === "bool") return f.onoff ? (v ? "on" : "off") : v;
  const s = String(v).trim();
  if (!s) return null;
  if (f.kind === "number") return Number(s);
  if (f.kind === "list") return s.split(/\s+/);
  return s;
}

/** Edits ~/.marq/config.toml. Key bindings stay in the file. */
export function SettingsDialog({ onSaved, onOpenFile, onClose }: {
  onSaved: () => void;
  onOpenFile: () => void;
  onClose: () => void;
}) {
  const [initial, setInitial] = useState<Values | null>(null);
  const [values, setValues] = useState<Values>({});
  const [shells, setShells] = useState<string[]>([]);
  const [agentsInitial, setAgentsInitial] = useState<AgentRow[]>([]);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState(SECTIONS[0].id);

  useEffect(() => {
    api.readConfig().then((c) => {
      const v = Object.fromEntries(FIELDS.map((f) => [f.key, fromConfig(c, f)]));
      setInitial(v);
      setValues(v);
    }, (e) => setError(`无法读取设置：${String(e)}`));
    api.shells().then(setShells, () => {});
    api.listAgents().then((list) => {
      const rows = list.map(rowOf);
      setAgentsInitial(rows);
      setAgents(rows);
    }, () => {});
  }, []);

  const agentEdits = agentChanges(agentsInitial, agents);
  const agentEditCount = Object.keys(agentEdits).length;
  const agentInvalid = agents.some((r) => !blank(r) && agentProblem(r, agents));
  const invalid = agentInvalid || FIELDS.find((f) => f.kind === "number" && String(values[f.key] ?? "").trim() && !(Number(values[f.key]) > 0));
  const changed = initial ? FIELDS.filter((f) => values[f.key] !== initial[f.key]) : [];

  const save = async () => {
    if (busy || invalid || !changed.length && !agentEditCount) return;
    setBusy(true);
    try {
      await api.writeConfig({
        ...Object.fromEntries(changed.map((f) => [f.key, toConfig(f, values[f.key])])),
        ...agentEdits,
      });
      onSaved();
      onClose();
    } catch (e) {
      setError(`无法保存设置：${String(e)}`);
      setBusy(false);
    }
  };

  const set = (key: string, v: string | boolean) => setValues((prev) => ({ ...prev, [key]: v }));
  const section = SECTIONS.find((s) => s.id === tab)!;
  const changedIn = (s: Section) => s.agents ? agentEditCount : s.fields.filter((f) => changed.includes(f)).length;
  const totalChanged = changed.length + agentEditCount;
  const setAgent = (n: number, patch: Partial<AgentRow>) =>
    setAgents((rows) => rows.map((r, i) => (i === n ? { ...r, ...patch } : r)));
  const addAgent = () =>
    setAgents((rows) => [...rows, { id: "", label: "", command: "", args: "", builtin: false, defCommand: "", defArgs: "", installed: false, fresh: true }]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings" onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        if (e.key === "Enter" && e.metaKey && !composing(e)) save();
      }}>
        <div className="modal-head">
          <h3><SettingsIcon size={15} /> 设置</h3>
          <button className="icon" aria-label="关闭" title="关闭" onClick={onClose}><X size={15} /></button>
        </div>
        {initial && (
          <div className="settings-layout">
            <nav className="settings-nav">
              {SECTIONS.map((s) => {
                const n = changedIn(s);
                return (
                  <button key={s.id} className={s.id === tab ? "on" : undefined} onClick={() => setTab(s.id)}>
                    <s.icon size={14} />
                    <span>{s.title}</span>
                    {n > 0 && <span className="settings-dot" title={`${n} 项未保存的改动`} />}
                  </button>
                );
              })}
            </nav>
            <div className="settings-body">
              <div className="settings-pane-head">
                <h4>{section.title}</h4>
                {section.note && <span className="muted small">{section.note}</span>}
              </div>
              {section.agents && (
                <>
                  {agents.map((r, n) => {
                    const problem = blank(r) ? null : agentProblem(r, agents);
                    return (
                      <div key={r.builtin ? r.id : `custom-${n}`} className="agent-row">
                        <div className="agent-head">
                          {r.builtin ? (
                            <span className="settings-name">
                              {r.label}
                              {!sameRow(agentsInitial.find((i) => i.id === r.id), r) && <span className="settings-dot" title="有未保存的改动" />}
                            </span>
                          ) : (
                            <>
                              <input
                                className={problem ? "invalid" : undefined}
                                value={r.id} placeholder="标识符，例如 kimi" spellCheck={false}
                                disabled={!r.fresh}
                                onChange={(e) => setAgent(n, { id: e.target.value.trim() })}
                              />
                              <input value={r.label} placeholder="新建任务时显示的名称" spellCheck={false} onChange={(e) => setAgent(n, { label: e.target.value })} />
                            </>
                          )}
                          {r.builtin && <span className={`muted small ${r.installed ? "" : "settings-error"}`}>{r.installed ? "已安装" : "未找到"}</span>}
                          <span className="agent-actions">
                            {r.builtin ? (
                              <button
                                type="button" className="icon settings-reset" title="恢复默认值"
                                style={{ visibility: isDefaultRow(r) ? "hidden" : "visible" }}
                                onClick={() => setAgent(n, { command: r.defCommand, args: r.defArgs })}
                              ><RotateCcw size={13} /></button>
                            ) : (
                              <button type="button" className="icon" title="移除智能体" onClick={() => setAgents((rows) => rows.filter((_, i) => i !== n))}><Trash2 size={13} /></button>
                            )}
                          </span>
                        </div>
                        <div className="agent-fields">
                          <input value={r.command} placeholder="命令，例如 gemini" spellCheck={false} onChange={(e) => setAgent(n, { command: e.target.value })} />
                          <input value={r.args} placeholder="参数，例如 acp" spellCheck={false} onChange={(e) => setAgent(n, { args: e.target.value })} />
                        </div>
                        {problem && <span className="settings-error small">{problem}</span>}
                      </div>
                    );
                  })}
                  <div className="agent-add">
                    <button type="button" onClick={addAgent}><Plus size={14} /> 添加智能体</button>
                    <span className="muted small">支持 ACP（智能体客户端协议）的智能体均可添加。参数以空格分隔。</span>
                  </div>
                </>
              )}
              {section.fields.map((f) => {
                const v = values[f.key];
                const isChanged = changed.includes(f);
                const isDefault = v === defaultOf(f);
                return (
                  <label key={f.key} className="settings-row">
                    <span className="settings-label">
                      <span className="settings-name">
                        {f.label}
                        {isChanged && <span className="settings-dot" title="有未保存的改动" />}
                      </span>
                      {f.desc && <span className="muted small">{f.desc}</span>}
                    </span>
                    <span className="settings-control">
                      {f.kind === "bool" ? (
                        <input type="checkbox" className="settings-switch" checked={v as boolean} onChange={(e) => set(f.key, e.target.checked)} />
                      ) : f.kind === "select" ? (
                        <select className="model-select" value={v as string} onChange={(e) => set(f.key, e.target.value)}>
                          {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      ) : (
                        <input
                          value={v as string}
                          placeholder={f.placeholder}
                          inputMode={f.kind === "number" ? "numeric" : undefined}
                          list={f.key === "terminal.shell" ? "settings-shells" : undefined}
                          className={invalid === f ? "invalid" : undefined}
                          spellCheck={false}
                          onChange={(e) => set(f.key, e.target.value)}
                        />
                      )}
                      <button
                        type="button" className="icon settings-reset" title="恢复默认值"
                        style={{ visibility: isDefault ? "hidden" : "visible" }}
                        onClick={(e) => { e.preventDefault(); set(f.key, defaultOf(f)); }}
                      >
                        <RotateCcw size={13} />
                      </button>
                    </span>
                    {invalid === f && <span className="settings-error small">请输入大于 0 的数字。</span>}
                  </label>
                );
              })}
            </div>
            <datalist id="settings-shells">{shells.map((s) => <option key={s} value={s} />)}</datalist>
          </div>
        )}
        {error && <div className="banner error">{error}</div>}
        <div className="modal-foot">
          <button onClick={onOpenFile} title="在配置文件中编辑键位和其他选项">
            <FileCog size={14} /> 编辑 config.toml
          </button>
          <span className="settings-actions">
            <span className="muted small">{totalChanged ? `${totalChanged} 项未保存的改动` : "⌘+Enter 保存"}</span>
            <button onClick={onClose}>取消</button>
            <button className="primary" onClick={save} disabled={busy || !!invalid || !totalChanged}>保存</button>
          </span>
        </div>
      </div>
    </div>
  );
}
