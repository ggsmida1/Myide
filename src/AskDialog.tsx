import { useEffect, useRef, useState } from "react";
import { BookOpen, ChevronRight, FolderGit2, ListChecks, SearchCheck, Sparkles, Wand2, X } from "lucide-react";
import { api } from "./api";
import { ModelSelect } from "./ModelSelect";
import { composing } from "./keys";
import { useAutoGrow } from "./useAutoGrow";

export type Intent = "do" | "review" | "plan" | "explain";

export type AskOptions = {
  intent: Intent;
  instruction: string;
  /** Present only when the options were opened; otherwise the note's frontmatter applies. */
  project?: string;
  worktree?: boolean;
  model?: string;
  excerpt?: { text: string; from: number; to: number };
};

const INTENTS: { key: Intent; label: string; icon: typeof Wand2; hint: string }[] = [
  { key: "do", label: "执行", icon: Wand2, hint: "让智能体执行本节描述的工作" },
  { key: "review", label: "审阅", icon: SearchCheck, hint: "提出问题、风险和建议，不修改文件" },
  { key: "plan", label: "制定计划", icon: ListChecks, hint: "用计划模式列出步骤，不修改文件" },
  { key: "explain", label: "解释", icon: BookOpen, hint: "调查并回答问题，不修改文件" },
];

const INTENT_KEY = "marq.lastIntent";

/** Frontmatter `key: value`, unquoted. */
const fm = (text: string, key: string) => {
  const v = text.match(new RegExp(`^${key}:[ \\t]*(.*)$`, "m"))?.[1]?.trim() ?? "";
  return v.startsWith('"') ? (JSON.parse(v) as string) : v;
};

/** Ask the agent about a section or a selection: what to do, a short instruction, and (⌥) run options. */
export function AskDialog({ vault, note, excerpt, showOptions = false, onRun, onClose }: {
  vault: string;
  note: string;
  excerpt?: AskOptions["excerpt"];
  showOptions?: boolean;
  onRun: (o: AskOptions) => Promise<void>;
  onClose: () => void;
}) {
  const [intent, setIntent] = useState<Intent>(() => {
    try {
      return (localStorage.getItem(INTENT_KEY) as Intent) || "do";
    } catch {
      return "do";
    }
  });
  const [instruction, setInstruction] = useState("");
  const [options, setOptions] = useState(showOptions);
  const [project, setProject] = useState(() => fm(note, "project"));
  const [worktree, setWorktree] = useState(() => fm(note, "worktree") !== "false");
  const [model, setModel] = useState(() => fm(note, "model"));
  const [projects, setProjects] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(inputRef, instruction, 320);
  useEffect(() => {
    if (options) api.recentProjects(vault).then(setProjects);
  }, [vault, options]);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      localStorage.setItem(INTENT_KEY, intent);
    } catch {}
    try {
      await onRun({ intent, instruction, excerpt, ...(options ? { project: project.trim(), worktree, model } : {}) });
      onClose();
    } catch (e) {
      setError(`无法发起会话：${String(e)}`);
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal ask" onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        // ⌘1-4 pick the intent without leaving the text box.
        if ((e.metaKey || e.ctrlKey) && /^[1-4]$/.test(e.key)) {
          e.preventDefault();
          setIntent(INTENTS[Number(e.key) - 1].key);
        }
      }}>
        <div className="modal-head">
          <h3><Sparkles size={16} /> {excerpt ? `询问第 ${excerpt.from + 1}–${excerpt.to + 1} 行` : "询问本节内容"}</h3>
          <button className="icon" aria-label="关闭" title="关闭" onClick={onClose}><X size={15} /></button>
        </div>
        {excerpt && <blockquote className="ask-excerpt">{excerpt.text.length > 400 ? `${excerpt.text.slice(0, 400)}…` : excerpt.text}</blockquote>}
        <div className="modes">
          {INTENTS.map((i, n) => (
            <button key={i.key} className={`mode ${intent === i.key ? "on" : ""}`} onClick={() => setIntent(i.key)} title={`${i.hint} (⌘${n + 1})`}>
              <i.icon size={13} /> {i.label}
            </button>
          ))}
        </div>
        <p className="muted small">{INTENTS.find((i) => i.key === intent)?.hint}</p>
        <textarea ref={inputRef} autoFocus className="ask-input" aria-label="补充说明" value={instruction} onChange={(e) => setInstruction(e.target.value)}
          placeholder="可选说明，例如重点检查错误处理（Ctrl/⌘+Enter 开始）"
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !composing(e)) {
              e.preventDefault();
              run();
            }
          }} />
        <button className="ask-more" aria-expanded={options} onClick={() => setOptions(!options)}>
          <ChevronRight size={12} className={`chev ${options ? "open" : ""}`} /> 项目、工作树和模型
        </button>
        {options && (
          <div className="ask-options">
            <div className="project-row">
              <FolderGit2 size={14} className="muted" />
              <input list="ask-projects" value={project} onChange={(e) => setProject(e.target.value)}
                placeholder="~/dev/your-repo（留空则在笔记库中运行）" aria-label="项目路径" />
              <datalist id="ask-projects">{projects.map((p) => <option key={p} value={p} />)}</datalist>
            </div>
            <label className="check">
              <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} />
              在新工作树中运行（适用于 Git 仓库）
            </label>
            <ModelSelect value={model} onChange={setModel} />
            <p className="muted small">这些选项仅用于本次运行。</p>
          </div>
        )}
        {error && <div className="banner error">{error}</div>}
        <div className="modal-foot">
          <span className="spacer" />
          <button className="primary" onClick={run} disabled={busy}><Sparkles size={14} /> 开始</button>
        </div>
      </div>
    </div>
  );
}
