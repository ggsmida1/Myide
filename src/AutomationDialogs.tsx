import { useEffect, useState } from "react";
import { FolderGit2, Timer, X } from "lucide-react";
import { api, FileEntry } from "./api";
import { composing } from "./keys";

function useProjects(vault: string) {
  const [projects, setProjects] = useState<string[]>([]);
  useEffect(() => {
    api.recentProjects(vault).then(setProjects, () => {});
  }, [vault]);
  return projects;
}

function ProjectInput({ vault, value, onChange }: { vault: string; value: string; onChange: (v: string) => void }) {
  const projects = useProjects(vault);
  return (
    <div className="project-row">
      <FolderGit2 size={14} className="muted" />
      <input list="marq-auto-projects" value={value} onChange={(e) => onChange(e.target.value)}
        placeholder="~/dev/git/your-repo（留空则在笔记库中运行）" aria-label="项目路径" />
      <datalist id="marq-auto-projects">{projects.map((p) => <option key={p} value={p} />)}</datalist>
    </div>
  );
}

export function ScheduleDialog({ vault, queries, onCreated, onClose }: {
  vault: string; queries: FileEntry[]; onCreated: (path: string) => void; onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [when, setWhen] = useState("1h");
  const [prompt, setPrompt] = useState("");
  const [project, setProject] = useState("");
  // A saved query: the agent starts only when it finds something, and gets the results.
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // With a query, the prompt may stay empty: the query's own agent prompt is used.
  const ready = !!title.trim() && (!!prompt.trim() || !!query) && !busy;
  const ok = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      onCreated(await api.scheduleCreate(vault, title, when, prompt, project, query || undefined));
      onClose();
    } catch (e) {
      setError(`无法创建计划任务：${String(e)}`);
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <h3><Timer size={16} /> 新建计划任务</h3>
          <button className="icon" aria-label="关闭" title="关闭" onClick={onClose}><X size={15} /></button>
        </div>
        <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="名称，例如晨间任务检查" aria-label="计划任务名称" />
        <label className="field-label" htmlFor="schedule-time">执行时间</label>
        <div className="project-row">
          <input id="schedule-time" value={when} onChange={(e) => setWhen(e.target.value)} placeholder="30m、2h、1d 或 09:00" />
          <div className="modes">
            {[["30m", "每 30 分钟"], ["1h", "每小时"], ["1d", "每天"], ["09:00", "每天 09:00"]].map(([w, label]) => (
              <button key={w} className={`mode ${when === w ? "on" : ""}`} onClick={() => setWhen(w)}>{label}</button>
            ))}
          </div>
        </div>
        <p className="muted small">间隔从上次运行开始计算，固定时刻每天运行一次。Marq 关闭期间错过的运行会补执行一次。</p>
        <textarea className="task-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)}
          placeholder="说明智能体每次要做什么，例如查看 boards/sprint.md 中的待办列表，并把准备好的卡片移到执行列表。" aria-label="计划任务内容"
          onKeyDown={(e) => !composing(e) && (e.metaKey || e.ctrlKey) && e.key === "Enter" && ok()} />
        {queries.length > 0 && <>
          <label className="field-label" htmlFor="schedule-query">仅在查询有结果时运行</label>
          <select id="schedule-query" value={query} onChange={(e) => setQuery(e.target.value)}>
            <option value="">每次都运行</option>
            {queries.map((f) => <option key={f.path} value={f.rel}>{f.title ?? f.rel}</option>)}
          </select>
          {query && <p className="muted small">先运行查询。有结果时，把结果和上方提示一起交给智能体。提示留空时使用查询自带的提示。</p>}
        </>}
        <label className="field-label">项目</label>
        <ProjectInput vault={vault} value={project} onChange={setProject} />
        <p className="muted small">任务以笔记形式保存在 schedules/。可在笔记中修改提示、时间、模型或 permission_mode。</p>
        {error && <div className="banner error">{error}</div>}
        <div className="modal-foot">
          <span />
          <button className="primary" onClick={ok} disabled={!ready}>创建</button>
        </div>
      </div>
    </div>
  );
}
