import { getSettings, organizeKeys } from "./settings";
import { useVaultFiles } from "./wikilinks";
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { ChevronRight, FolderGit2, History, FolderPlus, GitCompare, Layers, ListOrdered, Loader2, Save, Sparkles, X } from "lucide-react";
import { api, type AgentInfo, type DirSpec, type EnvironmentStatus, type Playbook, type TaskChecks, type Workspace } from "./api";
import { ProjectPicker } from "./ProjectPicker";
import { SlashTextarea } from "./SlashTextarea";
import { usePastes } from "./pastes";
import { CodexModelInput, EffortSelect, ModelSelect, effortsOf, useAgentModels } from "./ModelSelect";
import { QueryContext } from "./queryContext";
import { loadTaskHistory, saveTaskPrompt } from "./taskHistory";

type Props = {
  vault: string;
  onClose: () => void;
  onStarted: (sessionId: string, title: string) => void;
  /** A task saved as a request note without running it. */
  /** `queued`: it was put in the inbox to start when there is room, so there is no need to open it. */
  onSaved: (rel: string, queued: boolean) => void;
  /** A task run on several models; the session ids to compare. */
  onStartedCompare: (ids: string[], title: string) => void;
  initialPrompt?: string;
  /** The `review:` chosen for the card the task comes from. */
  initialReview?: "on" | "off";
  /** mq results to give the agent along with the prompt, in one session or one per file. */
  context?: QueryContext;
  /** What the note or session open behind the dialog is filed under; the keys of your own start from it. */
  initialFields?: Record<string, string[]>;
};

/** More sessions than this in one go is more likely a mistake than a plan. */
const MAX_FANOUT = 10;

export const MODES = [
  { value: "auto", label: "自动", hint: "由分类器检查每项操作" },
  { value: "default", label: "逐项确认", hint: "编辑和命令将在会话中等待你的批准" },
  { value: "acceptEdits", label: "接受编辑", hint: "自动接受文件编辑，运行命令仍需批准" },
  { value: "plan", label: "仅计划", hint: "智能体只制定计划，不修改文件" },
];

const PROJECT_KEY = "marq.lastProject";
const AGENT_KEY = "marq.lastAgent";
const MODEL_KEY = "marq.lastModel";
const EFFORT_KEY = "marq.lastEffort";
const CODEX_MODEL_KEY = "marq.lastCodexModel";
const MODE_KEY = "marq.lastMode";
const WORKTREE_KEY = "marq.lastWorktree";
const SANDBOX_KEY = "marq.lastSandbox";
const WORKSPACE_KEY = "marq.lastWorkspace";
const BASE_KEY = "marq.lastBase";
/** The verify command is per project: `marq.verify:<project>`. */
const VERIFY_KEY = "marq.verify:";
/** What the last task on a project was filed under (the user's own keys, not its tags). */
const FIELDS_KEY = "marq.fields:";

export const SANDBOXES = [
  { value: "", label: "关闭", hint: "命令按 Claude Code 的设置使用你的权限。" },
  { value: "on", label: "开启", hint: "Bash 在 Claude Code 的系统沙箱中运行，只能写入工作目录，网络受允许列表限制。命令失败时可能请求在沙箱外运行。" },
  { value: "strict", label: "严格", hint: "命令只能在沙箱内运行。权限不足时直接失败。" },
];

/** The project the last task was started in, where a new terminal opens when nothing else says. */
export const lastProject = () => stored(PROJECT_KEY, "");
/** What the last task used, for work that is queued without opening the dialog. */
export const lastTaskDefaults = () => ({ project: stored(PROJECT_KEY, ""), mode: stored(MODE_KEY, "auto"), worktree: worktreeDefault() });

/** `[worktree] default` in config.toml wins over the last choice. */
function worktreeDefault() {
  return getSettings().worktree?.default ?? stored(WORKTREE_KEY, "true") === "true";
}

function stored(key: string, fallback: string) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

/** Starts a task. It is saved as a request note first, so the task stays in the knowledge base. */
export function NewTaskDialog({ vault, onClose, onStarted, onSaved, onStartedCompare, initialPrompt = "", initialReview, context, initialFields }: Props) {
  const [prompt, setPrompt] = useState(initialPrompt || context?.prompt || "");
  const pastes = usePastes();
  // The latest few, shown under an empty box; ↑ / ↓ in the box walks through all of them.
  const [recent] = useState(() => loadTaskHistory().reverse());
  const recall = useRef<number | null>(null);
  const [title, setTitle] = useState("");
  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState(() => stored(PROJECT_KEY, ""));
  const [mode, setMode] = useState(() => stored(MODE_KEY, "auto"));
  const [model, setModel] = useState(() => stored(MODEL_KEY, ""));
  const [effort, setEffort] = useState(() => stored(EFFORT_KEY, ""));
  const [codexModel, setCodexModel] = useState(() => stored(CODEX_MODEL_KEY, ""));
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const claudeModels = useAgentModels("claude");
  const codexModels = useAgentModels("codex");
  const [agent, setAgent] = useState(() => stored(AGENT_KEY, "claude"));
  const [carry, setCarry] = useState(false);
  // Where the worktree's branch starts. Uncommitted changes only fit a start at HEAD.
  const [baseMode, setBaseMode] = useState<"head" | "latest" | "branch">(() => {
    const b = getSettings().worktree?.base ?? stored(BASE_KEY, "latest");
    return b === "head" || b === "branch" ? b : "latest";
  });
  const [baseBranch, setBaseBranch] = useState(() => stored(BASE_KEY + ".branch", ""));
  // More agents or models to run the same task on, to compare the results.
  const [extra, setExtra] = useState<{ agent: string; model: string; effort: string }[]>([]);
  const [worktree, setWorktree] = useState(worktreeDefault);
  // How the task is done: picked with / in the prompt (or under Checks) and shown as a chip above it.
  const [playbooks, setPlaybooks] = useState<Playbook[]>([]);
  const [playbook, setPlaybook] = useState("");
  useEffect(() => {
    api.listPlaybooks(vault).then(setPlaybooks).catch(() => {});
  }, [vault]);
  const book = playbooks.find((b) => b.name === playbook);
  const [verify, setVerify] = useState("");
  const [fresh, setFresh] = useState(false);
  const [acceptance, setAcceptance] = useState("");
  // Checks are chips: off by default, and an input shows only for the ones that are on.
  const [verifyOn, setVerifyOn] = useState(false);
  const [acceptOn, setAcceptOn] = useState(false);
  const [bookOn, setBookOn] = useState(false);
  const [reviewSel, setReviewSel] = useState<"on" | "off" | undefined>(initialReview);
  const reviewOn = (reviewSel ?? getSettings().verify?.review ?? "off") === "on";
  const [sandbox, setSandbox] = useState(() => stored(SANDBOX_KEY, ""));
  // A workspace fills in the project and the other directories; changing either leaves it as a one-off set.
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [wsRel, setWsRel] = useState("");
  const [dirs, setDirs] = useState<DirSpec[]>([]);
  const [savingAs, setSavingAs] = useState<string | null>(null);
  const pickWorkspace = (rel: string, list = workspaces) => {
    const ws = list.find((w) => w.rel === rel);
    setWsRel(ws ? rel : "");
    if (!ws) return setDirs([]);
    if (ws.project) setProject(ws.project);
    setDirs(ws.directories);
  };
  useEffect(() => {
    api.listWorkspaces(vault).then((list) => {
      setWorkspaces(list);
      const last = stored(WORKSPACE_KEY, "");
      if (last) pickWorkspace(last, list);
    }, () => {});
  }, [vault]); // eslint-disable-line react-hooks/exhaustive-deps
  // The project's environment note: a repository's variables are only set once the user trusts them.
  const [envStatus, setEnvStatus] = useState<EnvironmentStatus | null>(null);
  const loadEnv = () => {
    const p = project.trim();
    if (!p) return setEnvStatus(null);
    api.environmentStatus(vault, p).then(setEnvStatus, () => setEnvStatus(null));
  };
  useEffect(loadEnv, [vault, project]); // eslint-disable-line react-hooks/exhaustive-deps
  const trustEnv = () => api.trustEnvironment(project.trim()).then(loadEnv, (e) => setError(`无法信任项目环境：${String(e)}`));
  const chosen = workspaces.find((w) => w.rel === wsRel);
  // Still exactly the workspace: the request refers to it, so later edits to the workspace apply.
  const asChosen = !!chosen && (chosen.project ?? project) === project && JSON.stringify(chosen.directories) === JSON.stringify(dirs);
  const setDir = (i: number, d: Partial<DirSpec>) => setDirs(dirs.map((x, j) => (j === i ? { ...x, ...d } : x)));
  const addDir = async () => {
    const dir = await open({ directory: true });
    if (typeof dir === "string") setDirs([...dirs, { path: dir.replace(/^\/Users\/[^/]+/, "~"), worktree: true }]);
  };
  // A name that is already a workspace's: saving overwrites that one instead of adding a second.
  const sameName = savingAs?.trim() ? workspaces.find((w) => w.title.toLowerCase() === savingAs.trim().toLowerCase()) : undefined;
  /** Saves the project and directories: over `target` when given, else as a new workspace. */
  const saveWorkspace = async (target = sameName) => {
    if (!target && !savingAs?.trim()) return;
    try {
      // Without the empty rows, in the dialog too, so it reads as the saved workspace afterwards.
      const kept = dirs.filter((d) => d.path.trim());
      const path = target
        ? (await api.updateWorkspace(target.path, project, kept), target.path)
        : await api.createWorkspace(vault, savingAs!.trim(), project, kept);
      const list = await api.listWorkspaces(vault);
      setWorkspaces(list);
      const saved = list.find((w) => w.path === path);
      if (saved) setWsRel(saved.rel);
      setDirs(kept);
      setSavingAs(null);
    } catch (e) {
      setError(`无法保存工作区：${String(e)}`);
    }
  };
  useEffect(() => setVerify(stored(VERIFY_KEY + project, "")), [project]);
  // What the request is filed under: tags, and the user's own keys, which start as the project's last task had them.
  const ownKeys = organizeKeys(getSettings());
  const files = useVaultFiles();
  const [fields, setFields] = useState<Record<string, string>>({});
  useEffect(() => {
    let last: Record<string, string> = {};
    try {
      last = JSON.parse(stored(FIELDS_KEY + project, "{}"));
    } catch {}
    // What the open note or session is filed under wins over the project's last task: "a new task for this work" stays in it.
    const here = Object.fromEntries(ownKeys.filter((k) => initialFields?.[k]?.length).map((k) => [k, initialFields![k].join(", ")]));
    setFields((f) => ({ ...Object.fromEntries(ownKeys.filter((k) => typeof last[k] === "string").map((k) => [k, last[k]])), ...here, ...(f.tags ? { tags: f.tags } : {}) }));
  }, [project]); // eslint-disable-line react-hooks/exhaustive-deps
  // The values already in the vault, to pick from: those touched most recently first for your own keys.
  const known = (key: string) => {
    if (key === "tags") return [...new Set(files.flatMap((f) => f.tags))].sort();
    const latest = new Map<string, number>();
    for (const f of files) for (const v of f.fields?.[key] ?? []) latest.set(v, Math.max(latest.get(v) ?? 0, f.modified));
    return [...latest].sort((a, b) => b[1] - a[1]).map(([v]) => v);
  };
  const mainKey = ownKeys[0];
  const filed: Record<string, string> = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
  // With mq results from several files: one session for all of them, or one per file.
  const [perFile, setPerFile] = useState(!!context?.perFile);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  // The prompt fills the left column (see .task-main), so it is not sized to its text.
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const un = listen<string>("task://progress", (e) => setStage(e.payload));
    return () => {
      un.then((f) => f());
    };
  }, []);

  useEffect(() => {
    api.recentProjects(vault).then(setProjects);
    api.listAgents().then((list) => {
      setAgents(list);
      // An agent removed from config.toml since it was last used.
      setAgent((a) => (list.some((x) => x.id === a) ? a : "claude"));
    }, () => {});
    promptRef.current?.focus();
  }, [vault]);

  const browse = async () => {
    const dir = await open({ directory: true });
    if (typeof dir === "string") setProject(dir);
  };

  // Model choice and the sandbox are Claude's; other agents (ACP) run on their own model.
  const other = agent !== "claude";
  const comparing = worktree && extra.length > 0;
  // A comparison with any non-Claude run cannot use what only Claude has.
  const anyOther = other || (comparing && extra.some((x) => x.agent !== "claude"));
  // Codex takes a model of its own; the other ACP agents run on theirs.
  const agentModel = (a: string, m: string) => (a === "codex" ? m || undefined : undefined);
  const agentEffort = (a: string, e: string) => (a === "claude" || a === "codex" ? e || undefined : undefined);
  const runOn = other
    ? { agent, model: agentModel(agent, codexModel), effort: agentEffort(agent, effort) }
    : { model, effort: agentEffort("claude", effort) };
  const targets = [{ agent, model: agent === "codex" ? codexModel : model, effort }, ...extra].map((t) =>
    t.agent === "claude"
      ? { model: t.model, effort: agentEffort("claude", t.effort) }
      : { agent: t.agent, model: agentModel(t.agent, t.model), effort: agentEffort(t.agent, t.effort) });
  const agentLabel = (id: string) => agents.find((a) => a.id === id)?.label ?? id;
  const canSplit = !!context && context.files > 1 && context.files <= MAX_FANOUT && !comparing;
  const splitting = canSplit && perFile;
  // The agent gets the instruction, then the results; a saved request keeps both.
  const withContext = (text: string, results = context?.all) => {
    const full = pastes.expand(text);
    return results ? `${full.trim()}\n\n${results}` : full;
  };
  const derivedTitle = title.trim() || pastes.expand(prompt).trim().split("\n")[0].slice(0, 60);
  const checks: TaskChecks = {
    verify: verify.trim() || undefined,
    verifyRetry: verify.trim() && fresh ? "fresh" : undefined,
    acceptance: acceptance.trim() || undefined,
    review: reviewSel,
    sandbox: anyOther ? undefined : sandbox || undefined,
    playbook: book?.name,
    workspace: asChosen ? wsRel : undefined,
    directories: asChosen ? undefined : dirs.filter((d) => d.path.trim()),
    fields: Object.keys(filed).length ? filed : undefined,
    base: !worktree || baseMode === "head" ? undefined : baseMode === "latest" ? "latest" : baseBranch.trim() || undefined,
  };

  // The first key's value gets a page of its own (type: topic) the first time it is used: notes of its own,
  // and a side panel that lists the sessions, requests and documents filed under it.
  const ensurePage = async () => {
    const v = mainKey ? filed[mainKey] : undefined;
    if (!mainKey || !v || v.includes(",")) return;
    if (files.some((f) => f.kind === "topic" && f.fields?.[mainKey]?.includes(v))) return;
    const slug = v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
    if (!slug) return;
    try {
      const abs = await api.createNote(vault, `${mainKey}/${slug}.md`, "topic");
      const text = await api.readNote(vault, abs);
      await api.writeNote(vault, abs, text.replace(/^title:.*$/m, `title: ${JSON.stringify(v)}\n${mainKey}: ${JSON.stringify(v)}`).replace(/\n---\n# .*\n/, `\n---\n# ${v}\n`));
    } catch {} // already there, or not writable: the task goes on without a page
  };

  const start = async () => {
    if (!prompt.trim()) return;
    saveTaskPrompt(prompt);
    setBusy(true);
    setStage("正在保存请求…");
    try {
      await ensurePage();
      try {
        localStorage.setItem(PROJECT_KEY, project);
        localStorage.setItem(BASE_KEY, baseMode);
        localStorage.setItem(BASE_KEY + ".branch", baseBranch);
        localStorage.setItem(MODE_KEY, mode);
        localStorage.setItem(MODEL_KEY, model);
        localStorage.setItem(CODEX_MODEL_KEY, codexModel);
        localStorage.setItem(EFFORT_KEY, effort);
        localStorage.setItem(AGENT_KEY, agent);
        localStorage.setItem(WORKTREE_KEY, String(worktree));
        localStorage.setItem(SANDBOX_KEY, sandbox);
        localStorage.setItem(WORKSPACE_KEY, asChosen ? wsRel : "");
        localStorage.setItem(VERIFY_KEY + project, verify.trim());
        localStorage.setItem(FIELDS_KEY + project, JSON.stringify(Object.fromEntries(Object.entries(filed).filter(([k]) => k !== "tags"))));
      } catch {}
      if (comparing) {
        const r = await api.newTaskCompare(
          vault,
          { title: derivedTitle, prompt: withContext(prompt), project, permissionMode: mode, carryChanges: carry, worktree, autoTitle: !title.trim(), ...checks },
          targets,
        );
        onStartedCompare(r.sessions.map((x) => x.session_id), r.sessions[0]?.title ?? derivedTitle);
        onClose();
        return;
      }
      if (splitting && context) {
        let first: { session_id: string; title: string } | undefined;
        for (const [i, each] of context.each.entries()) {
          setStage(`正在启动第 ${i + 1} 个会话，共 ${context.each.length} 个…`);
          const t = await api.newTask(vault, {
            title: `${derivedTitle} · ${context.names[i]}`, prompt: withContext(prompt, each), project, permissionMode: mode, ...runOn,
            carryChanges: carry, worktree, autoTitle: false, ...checks,
          });
          first ??= t;
        }
        if (first) onStarted(first.session_id, first.title);
        onClose();
        return;
      }
      const started = await api.newTask(vault, {
        title: derivedTitle, prompt: withContext(prompt), project, permissionMode: mode, ...runOn, carryChanges: carry, worktree, autoTitle: !title.trim(), ...checks,
      });
      onStarted(started.session_id, started.title);
      onClose();
    } catch (e) {
      setError(`无法启动任务：${String(e)}`);
      setBusy(false);
      setStage(null);
    }
  };

  /** Saves the request, and with `queue` puts it in the inbox so it starts when there is room. */
  const save = async (queue = false) => {
    if (!prompt.trim()) return;
    saveTaskPrompt(prompt);
    setBusy(true);
    setStage(queue ? "正在将请求加入队列…" : "正在保存请求…");
    try {
      await ensurePage();
      try {
        localStorage.setItem(PROJECT_KEY, project);
        localStorage.setItem(MODE_KEY, mode);
      } catch {}
      const rel = await api.saveTask(vault, {
        title: derivedTitle, prompt: withContext(prompt), project, permissionMode: mode, ...runOn, carryChanges: carry, worktree, autoTitle: !title.trim(), ...checks,
      });
      if (queue) await api.inboxQueueRequest(`${vault}/${rel}`, derivedTitle || rel);
      onSaved(rel, queue);
      onClose();
    } catch (e) {
      setError(`无法保存请求：${String(e)}`);
      setBusy(false);
      setStage(null);
    }
  };

  // One line per group, so a closed group still says what it is set to.
  const modelLabel = (m: string) => (m ? m.replace(/^ollama:/, "").replace(/^\w/, (c) => c.toUpperCase()) : "默认模型");
  const runSummary = [
    comparing
      ? [{ agent, model }, ...extra].map((t) => (t.agent === "claude" ? modelLabel(t.model) : agentLabel(t.agent))).join(" 对比 ")
      : other ? agentLabel(agent) : modelLabel(model),
    MODES.find((m) => m.value === mode)?.label,
    worktree ? (carry ? "工作树（含本地未提交改动）" : baseMode === "latest" ? "工作树 · 最新默认分支" : baseMode === "branch" && baseBranch.trim() ? `工作树 · ${baseBranch.trim()}` : "工作树") : "直接在项目内运行",
  ].join(" · ");
  const checksSummary = [
    book && book.title,
    verify.trim() && `验证：${verify.trim()}${fresh ? "（用新会话重试）" : ""}`,
    acceptance.trim() && "验收",
    reviewOn && "审阅",
  ].filter(Boolean).join(" · ") || "无";
  // The project's own check (its last one already fills the field), one click rather than typing.
  const verifyIdeas = [envStatus?.verify].filter((v): v is string => !!v && v !== verify.trim());
  const toggleVerify = () => {
    if (verifyOn || verify.trim()) { setVerifyOn(false); setVerify(""); setFresh(false); return; }
    setVerifyOn(true);
  };
  const filedSummary = Object.entries(filed).map(([k, v]) => (k === "tags" ? v.split(/[,、]/).map((t) => `#${t.trim().replace(/^#/, "")}`).join(" ") : `${k}: ${v}`)).join(" · ") || "无";
  const sandboxSummary = SANDBOXES.find((m) => m.value === sandbox)?.label ?? "关闭";
  const whereSummary = [asChosen ? chosen?.title : null, project.trim() || "笔记库", dirs.length ? `+${dirs.length}` : null].filter(Boolean).join(" · ");

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal task-modal" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <h3><Sparkles size={16} /> 新建任务</h3>
          <button className="icon" aria-label="关闭" title="关闭" onClick={onClose}><X size={15} /></button>
        </div>
        <div className="task-body">
          <div className="task-main">
            {book && (
              <div className="input-chips">
                <span className="input-chip playbook" title={book.description || undefined}>
                  <ListOrdered size={12} />
                  <b>{book.title}</b>
                  {book.phases.length > 0 && <span className="muted">{book.phases.map((p) => p.name).join(" → ")}</span>}
                  <button className="icon" title="移除流程模板（也可在正文开头按 Backspace）" onClick={() => { setPlaybook(""); promptRef.current?.focus(); }}><X size={11} /></button>
                </span>
              </div>
            )}
            <SlashTextarea
              ref={promptRef}
              className="task-prompt" aria-label="任务内容"
              value={prompt}
              onChange={setPrompt}
              pastes={pastes}
              vault={vault}
              cwd={project.trim() || undefined}
              placement="below"
              playbooks={playbooks}
              onPlaybook={(b) => setPlaybook(b.name)}
              placeholder={book ? "描述任务及本次运行的其他要求…"
                : context ? "希望智能体如何处理这些结果？输入 / 可选择技能或命令"
                : "描述任务… 输入 / 可选择流程模板、技能或命令"}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") start();
                // Backspace at the very start takes the chip off, as if it were the first thing in the text.
                if (e.key === "Backspace" && book && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
                  e.preventDefault();
                  setPlaybook("");
                }
                // From an empty box (or one still showing a recalled prompt), so the arrows keep moving the caret otherwise.
                const at = recall.current;
                const untouched = at === null ? !prompt : prompt === recent[at];
                if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing && untouched && recent.length) {
                  const next = e.key === "ArrowUp" ? Math.min(recent.length - 1, (at ?? -1) + 1) : (at ?? 0) - 1;
                  if (e.key === "ArrowDown" && at === null) return;
                  e.preventDefault();
                  recall.current = next < 0 ? null : next;
                  setPrompt(next < 0 ? "" : recent[next]);
                }
              }}
            />
            {!prompt.trim() && !context && recent.length > 0 && (
              <div className="task-recent">
                <span className="muted small"><History size={11} /> 最近使用 · 按 ↑ 浏览</span>
                {recent.slice(0, 4).map((t) => (
                  <button key={t} className="task-recent-item" title={t} onClick={() => { setPrompt(t); promptRef.current?.focus(); }}>
                    <span className="ellipsis">{t.replace(/\s+/g, " ")}</span>
                  </button>
                ))}
              </div>
            )}
            {context && (
              <div className="query-context">
                <p className="muted small">
                  <Sparkles size={12} /> 提示后将附上来自 {context.files} 个文件的 {context.items} 条 mq 查询结果，并发送给智能体。
                </p>
                {context.files > 1 && (
                  <div className="modes">
                    <button className={`mode ${!splitting ? "on" : ""}`} onClick={() => setPerFile(false)}>单个会话</button>
                    <button className={`mode ${splitting ? "on" : ""}`} onClick={() => setPerFile(true)} disabled={!canSplit}
                      title={canSplit ? "" : `每次最多 ${MAX_FANOUT} 个文件。比较运行时不可用。`}>
                      每个文件一个会话（{context.files}）
                    </button>
                  </div>
                )}
              </div>
            )}
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="标题（留空自动生成）" aria-label="任务标题" />
          </div>

          <aside className="task-side">
            {mainKey && <KeyPicker name={mainKey} value={fields[mainKey] ?? ""} options={known(mainKey)} onChange={(v) => setFields((f) => ({ ...f, [mainKey]: v }))} />}
            <Section id="where" title="运行位置" summary={whereSummary} defaultOpen>
              {workspaces.length > 0 && (
                <div className="project-row">
                  <Layers size={14} className="muted" />
                  <select className="model-select" value={asChosen ? wsRel : ""} onChange={(e) => pickWorkspace(e.target.value)} title="工作区" aria-label="工作区">
                    <option value="">{chosen && !asChosen ? `${chosen.title}（有改动）` : "未选工作区"}</option>
                    {workspaces.map((w) => <option key={w.rel} value={w.rel}>{w.title}</option>)}
                  </select>
                </div>
              )}
              <div className="project-row">
                <FolderGit2 size={14} className="muted" />
                <ProjectPicker value={project} onChange={setProject} recent={projects} onBrowse={browse} pathProps={pathInput()} />
              </div>
              {dirs.map((d, i) => (
                <div className="project-row dir-row" key={i}>
                  <input value={d.path} onChange={(e) => setDir(i, { path: e.target.value })} {...pathInput()}
                    placeholder="~/dev/git/another-repo" aria-label={`附加目录 ${i + 1}`} spellCheck={false} title={d.path} />
                  <label className="check" title="为此 Git 仓库创建独立工作树，使用任务分支并显示在变更面板中">
                    <input type="checkbox" checked={d.worktree} onChange={(e) => setDir(i, { worktree: e.target.checked })} /> 工作树
                  </label>
                  <button className="icon" onClick={() => setDirs(dirs.filter((_, j) => j !== i))} title="移除"><X size={13} /></button>
                </div>
              ))}
              {savingAs === null ? (
                <div className="dir-actions">
                  <button className="link" onClick={addDir} title="允许智能体读取和编辑另一个目录"><FolderPlus size={13} /> 添加目录</button>
                  <button className="link" onClick={() => setSavingAs("")} disabled={!project.trim() && !dirs.length}
                    title="将项目及这些目录保存为工作区笔记，以便再次选用"><Save size={13} /> 保存为工作区</button>
                  {chosen && !asChosen && (
                    <button className="link" onClick={() => saveWorkspace(chosen)}
                      title={`用当前项目和这些目录更新工作区「${chosen.title}」。引用它的请求此后使用新的设置。`}>
                      <Save size={13} /> 更新「{chosen.title}」</button>
                  )}
                </div>
              ) : (
                <div className="project-row">
                  <input autoFocus value={savingAs} onChange={(e) => setSavingAs(e.target.value)} placeholder="工作区名称"
                    onKeyDown={(e) => { if (e.key === "Enter") saveWorkspace(); if (e.key === "Escape") { e.stopPropagation(); setSavingAs(null); } }} />
                  <button className="primary" onClick={() => saveWorkspace()} disabled={!savingAs.trim()}
                    title={sameName ? `工作区「${sameName.title}」已存在。保存将覆盖它的项目和目录。` : undefined}>
                    {sameName ? "覆盖" : "保存"}</button>
                </div>
              )}
            </Section>

            <Section id="run" title="运行方式" summary={runSummary}>
              {agents.length > 1 && (
                <select className="model-select" value={agent} aria-label="智能体" onChange={(e) => { setAgent(e.target.value); setEffort(""); }}
                  title="Claude 之外的智能体通过 ACP 使用自己的默认模型。可在 config.toml 的 [agents] 下添加或修改。">
                  {agents.map((a) => (
                    <option key={a.id} value={a.id} disabled={!a.installed && a.id !== agent}>
                      {a.label}{a.installed ? "" : `（未找到 ${a.command}）`}
                    </option>
                  ))}
                </select>
              )}
              {!other && <ModelSelect value={model} onChange={setModel} models={claudeModels} />}
              {other && agent === "codex" && <CodexModelInput value={codexModel} onChange={setCodexModel} models={codexModels} />}
              <EffortSelect agent={agent} value={effort} onChange={setEffort}
                levels={effortsOf(agent === "codex" ? codexModels : claudeModels, agent === "codex" ? codexModel : model)} />
              {worktree && extra.map((t, i) => (
                <div key={i} className="compare-row">
                  {agents.length > 1 && (
                    <select className="model-select" value={t.agent} aria-label={`第 ${i + 2} 个比较智能体`}
                      onChange={(e) => setExtra(extra.map((x, j) => (j === i ? { ...x, agent: e.target.value, effort: "" } : x)))}>
                      {agents.map((a) => (
                        <option key={a.id} value={a.id} disabled={!a.installed && a.id !== t.agent}>
                          {a.label}{a.installed ? "" : `（未找到 ${a.command}）`}
                        </option>
                      ))}
                    </select>
                  )}
                  {t.agent === "claude" && (
                    <ModelSelect value={t.model} models={claudeModels} onChange={(v) => setExtra(extra.map((x, j) => (j === i ? { ...x, model: v } : x)))} />
                  )}
                  {t.agent === "codex" && (
                    <CodexModelInput value={t.model} models={codexModels} onChange={(v) => setExtra(extra.map((x, j) => (j === i ? { ...x, model: v } : x)))} />
                  )}
                  <EffortSelect agent={t.agent} value={t.effort} levels={effortsOf(t.agent === "codex" ? codexModels : claudeModels, t.model)}
                    onChange={(v) => setExtra(extra.map((x, j) => (j === i ? { ...x, effort: v } : x)))} />
                  <button className="icon" onClick={() => setExtra(extra.filter((_, j) => j !== i))} title="移除"><X size={13} /></button>
                </div>
              ))}
              {worktree && extra.length < 3 && (
                <button className="link compare-add" onClick={() => setExtra([...extra, { agent: "claude", model, effort }])}
                  title="让各智能体或模型在独立工作树中执行同一任务，并排比较结果后保留一个">
                  <GitCompare size={13} /> 比较其他智能体或模型
                </button>
              )}
              <div className="modes">
                {MODES.map((m) => (
                  <button key={m.value} className={`mode ${mode === m.value ? "on" : ""}`} onClick={() => setMode(m.value)} title={m.hint}>
                    {m.label}
                  </button>
                ))}
              </div>
              <label className="check" title="为 Git 仓库创建独立工作树和分支，以便多个任务并行运行">
                <input type="checkbox" checked={worktree} onChange={(e) => setWorktree(e.target.checked)} />
                在新工作树中运行
              </label>
              {worktree && (
                <div className="project-row" title="新分支的起点。选择最新默认分支会先获取 origin，当前检出保持原样，拉取请求将以该分支为目标。">
                  <select className="model-select" value={baseMode} aria-label="工作树起始基线" onChange={(e) => {
                    const m = e.target.value as typeof baseMode;
                    setBaseMode(m);
                    if (m !== "head") setCarry(false);
                  }}>
                    <option value="latest">以最新默认分支为起点</option>
                    <option value="head">以当前 HEAD 为起点</option>
                    <option value="branch">选择起始分支…</option>
                  </select>
                  {baseMode === "branch" && (
                    <input value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} placeholder="main, release/1.0…" aria-label="起始分支" spellCheck={false} />
                  )}
                </div>
              )}
              {worktree && (
                <label className="check" title={baseMode === "head" ? undefined : "未提交改动基于 HEAD，需以当前 HEAD 为起点"}>
                  <input type="checkbox" checked={carry} disabled={baseMode !== "head"} onChange={(e) => setCarry(e.target.checked)} />
                  带上我的未提交改动
                </label>
              )}
            </Section>

            <Section id="organize" title="整理" summary={filedSummary}>
              {["tags", ...ownKeys.slice(1)].map((k) => (
                <div className="project-row field-row" key={k}
                  title={k === "tags" ? "供请求和相应会话分类的标签" : `以 ${k}: 写入请求，由对应会话继承。多个值用逗号分隔。`}>
                  <label className="field-label">{k === "tags" ? "标签" : k}</label>
                  <input value={fields[k] ?? ""} onChange={(e) => setFields({ ...fields, [k]: e.target.value })} list={`task-field-${k}`} aria-label={k === "tags" ? "标签" : k}
                    placeholder={k === "tags" ? "例如 bug、auth" : known(k)[0] ? `例如 ${known(k)[0]}` : "填写属性值"} spellCheck={false} />
                  <datalist id={`task-field-${k}`}>{known(k).map((v) => <option key={v} value={v} />)}</datalist>
                </div>
              ))}
              {ownKeys.length === 0 && (
                <p className="muted small">在「设置 → 整理」中添加自定义属性（如 area、epic），可按这些属性归类任务。</p>
              )}
            </Section>

            <Section id="checks" title="检查" summary={checksSummary}>
              <div className="check-chips">
                <button className={`mode ${verifyOn || verify.trim() ? "on" : ""}`} onClick={toggleVerify}
                  title="每轮结束后运行命令，并把失败情况反馈给智能体">验证</button>
                <button className={`mode ${acceptOn || acceptance.trim() ? "on" : ""}`}
                  onClick={() => { if (acceptOn || acceptance.trim()) { setAcceptOn(false); setAcceptance(""); } else setAcceptOn(true); }}
                  title="由独立会话按隐藏的验收标准检查任务结果">验收</button>
                <button className={`mode ${reviewOn ? "on" : ""}`} onClick={() => setReviewSel(reviewOn ? "off" : "on")}
                  title="其他检查通过后，进行独立审阅">审阅</button>
                <button className={`mode ${bookOn || book ? "on" : ""}`}
                  onClick={() => { if (bookOn || book) { setBookOn(false); setPlaybook(""); } else setBookOn(true); }}
                  title="按阶段执行任务。流程模板存放于 playbooks/，也可在提示中输入 / 选择">流程模板</button>
              </div>
              {(verifyOn || verify.trim()) && (
                <>
                  <div className="project-row">
                    <input value={verify} onChange={(e) => setVerify(e.target.value)} spellCheck={false} autoFocus={!verify}
                      placeholder="命令，例如 pnpm check"
                      title="每轮结束后在会话目录中运行。失败时把输出反馈给智能体，默认最多重试两次，可在笔记中通过 verify_retries 调整。" />
                  </div>
                  {verifyIdeas.length > 0 && (
                    <div className="check-chips">
                      {verifyIdeas.map((v) => (
                        <button key={v} className="mode small" onClick={() => setVerify(v)}
                          title="来自 .marq/environment.md">{v}</button>
                      ))}
                    </div>
                  )}
                  {verify.trim() && (
                    <label className="check">
                      <input type="checkbox" checked={fresh} onChange={(e) => setFresh(e.target.checked)} />
                      在新会话中重试（使用全新上下文）
                    </label>
                  )}
                </>
              )}
              {(acceptOn || acceptance.trim()) && (
                <textarea className="acceptance" rows={2} value={acceptance} onChange={(e) => setAcceptance(e.target.value)} autoFocus={!acceptance}
                  placeholder="验收标准" aria-label="验收标准" />
              )}
              {(bookOn || book) && (
                <div className="project-row"
                  title="各阶段在同一工作树中开启新会话，并接收此前各阶段的回答。阶段完成后请求进入待审阅状态，可点击开始继续下一阶段，也可在笔记中设为 phase_gate: auto。">
                  <select className="model-select" value={book?.name ?? ""} aria-label="流程模板" onChange={(e) => setPlaybook(e.target.value)}>
                    <option value="">选择流程模板…</option>
                    {playbooks.map((b) => (
                      <option key={b.name} value={b.name}>{b.title}{b.phases.length ? `: ${b.phases.map((p) => p.name).join(" → ")}` : ""}</option>
                    ))}
                  </select>
                </div>
              )}
            </Section>

            {!anyOther && (
              <Section id="sandbox" title="沙箱" summary={sandboxSummary}>
                <div className="modes">
                  {SANDBOXES.map((m) => (
                    <button key={m.value} className={`mode ${sandbox === m.value ? "on" : ""}`} onClick={() => setSandbox(m.value)} title={m.hint}>
                      {m.label}
                    </button>
                  ))}
                </div>
                <p className="muted small">{SANDBOXES.find((m) => m.value === sandbox)?.hint}</p>
              </Section>
            )}

            {/* Choices with a catch are spelled out; the rest is in the tooltips. */}
            {!worktree && (
              <p className="task-warn small">直接在项目目录运行时，同一项目中的任务可能相互影响。</p>
            )}
            {envStatus?.from_repo && (envStatus.vars.length > 0 || envStatus.resources.length > 0 || envStatus.setup.length > 0 || envStatus.verify) && (
              envStatus.trusted ? (
                <p className="muted small">.marq/environment.md 已受信任。将执行以下操作：{[
                  envStatus.vars.length > 0 && "为智能体设置环境变量",
                  envStatus.resources.length > 0 && `在智能体启动前创建 ${envStatus.resources.length} 个资源`,
                  envStatus.setup.length > 0 && "在新工作树中运行准备命令",
                  envStatus.verify && "每轮后执行检查",
                ].filter(Boolean).join("、")}。</p>
              ) : (
                <div className="task-warn small">
                  <p>此仓库的 <code>.marq/environment.md</code> 请求执行以下操作：{[
                    envStatus.vars.length > 0 && "为智能体设置环境变量",
                    envStatus.resources.length > 0 && "在此设备上运行命令以创建和清理资源",
                    envStatus.setup.length > 0 && "在每个新工作树中运行准备命令",
                    envStatus.verify && "每轮结束后运行检查命令",
                  ].filter(Boolean).join("、")}。只有信任该文件后才会执行这些操作。信任前，智能体只能把它们作为文本读取。</p>
                  <pre>{[
                    ...envStatus.vars.map(([k, v]) => `${k}=${v}`),
                    ...envStatus.resources.flatMap(([n, c, x]) => [`${n} create: ${c}`, `${n} drop: ${x}`]),
                    ...envStatus.setup.map((c) => `setup: ${c}`),
                    ...(envStatus.verify ? [`verify: ${envStatus.verify}`] : []),
                  ].join("\n")}</pre>
                  <button onClick={trustEnv} title="为此项目记住信任决定，变量变更后需重新确认">信任并应用</button>
                </div>
              )
            )}
            {mode === "default" && (
              <p className="task-warn small">逐项确认模式下，编辑和命令将在会话中等待你的批准。</p>
            )}
          </aside>
        </div>
        {error && <div className="banner error">{error}</div>}
        <div className="modal-foot">
          {busy && stage ? (
            <span className="stage small"><Loader2 size={13} className="spin" /> {stage}</span>
          ) : (
            <span className="muted small">以请求笔记保存至 requests/</span>
          )}
          <span>
            {!comparing && (
              <button onClick={() => save()} disabled={!prompt.trim() || busy} title="保存为笔记库中的请求，稍后手动启动">
                保存以备后用
              </button>
            )}
            {!comparing && (
              <button onClick={() => save(true)} disabled={!prompt.trim() || busy} title="保存请求并放入收件箱，轮到时启动，默认每次运行一个">
                加入队列
              </button>
            )}
            <button className="primary" onClick={start} disabled={!prompt.trim() || busy}>
              <Sparkles size={14} /> {comparing ? `开始 ${extra.length + 1} 次运行` : splitting ? `启动 ${context?.files} 个会话` : "开始"}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * A path field that shows the end of a long path (the directory's own name) while it is not being
 * edited; the start is what directories have in common.
 */
function pathInput() {
  const toEnd = (el: HTMLInputElement | null) => {
    if (el && document.activeElement !== el) el.scrollLeft = el.scrollWidth;
  };
  return {
    // A new callback each render, so it also runs after the value changes (a picked workspace or folder).
    ref: (el: HTMLInputElement | null) => {
      requestAnimationFrame(() => toEnd(el));
    },
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => toEnd(e.currentTarget),
  };
}

const SECTION_KEY = "marq.taskSection.";

/** A group of settings: its title and a one-line summary, opened to change them. Remembers whether it was open. */
/** The first key of your own (epic, area…), picked from the values the vault already uses, or typed as a new one. */
function KeyPicker({ name, value, options, onChange }: { name: string; value: string; options: string[]; onChange: (v: string) => void }) {
  const [typing, setTyping] = useState(false);
  const listed = !value || options.includes(value);
  const input = typing || !listed;
  return (
    <div className="key-picker" title={`以 ${name}: 写入请求，由对应会话继承。智能体也可以用 set_tags 设置。`}>
      <label className="field-label">{name}</label>
      {input ? (
        <div className="project-row">
          <input autoFocus={typing} value={value} onChange={(e) => onChange(e.target.value)} list={`task-key-${name}`} aria-label={name}
            placeholder={`新的 ${name} 值`} spellCheck={false} />
          <datalist id={`task-key-${name}`}>{options.map((v) => <option key={v} value={v} />)}</datalist>
          {options.length > 0 && <button className="icon" title="从列表选择" onClick={() => { setTyping(false); onChange(""); }}><X size={13} /></button>}
        </div>
      ) : (
        <select className="model-select" value={value} aria-label={name} onChange={(e) => {
          if (e.target.value === "__new__") { setTyping(true); onChange(""); } else onChange(e.target.value);
        }}>
          <option value="">无</option>
          {options.map((v) => <option key={v} value={v}>{v}</option>)}
          <option value={"__new__"}>＋ 新建 {name}…</option>
        </select>
      )}
    </div>
  );
}

function Section({ id, title, summary, defaultOpen = false, children }: {
  id: string; title: string; summary: string; defaultOpen?: boolean; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(() => stored(SECTION_KEY + id, String(defaultOpen)) === "true");
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(SECTION_KEY + id, String(!open));
    } catch {}
  };
  const shown = open;
  return (
    <section className={`task-section ${shown ? "open" : ""}`}>
      <button className="task-section-head" onClick={toggle} aria-expanded={shown}>
        <ChevronRight size={13} className="chev" />
        <span className="field-label">{title}</span>
        {!shown && <span className="task-section-summary" title={summary}>{summary}</span>}
      </button>
      {shown && <div className="task-section-body">{children}</div>}
    </section>
  );
}
