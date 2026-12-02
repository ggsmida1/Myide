import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { attempt } from "../attempt";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ask } from "@tauri-apps/plugin-dialog";
import {
  GitBranch, GitCommitHorizontal, GitPullRequest, RefreshCw, FolderOpen, Terminal as TerminalIcon, Code2, Trash2,
  ChevronRight, AlertCircle, CheckCircle2, Pencil, ArrowUp, Check, Loader2, MessageSquareText, Send, TextCursorInput,
  Search, ChevronUp, ChevronDown, X, Copy, ListTree, List, Folder,
} from "lucide-react";
import { api, Changes, Worktree } from "../api";
import { countMatches, DiffComment, DiffView } from "./DiffView";
import { useIgnoreWhitespace } from "./diffPrefs";
import { Resizer, usePaneSize } from "../Resizer";
import { composing, FIND_EVENT } from "../keys";

type Props = {
  vault: string; sessionId: string; worktree: Worktree; title: string; running: boolean;
  /** One of the session's other directories' repositories, instead of its own worktree. */
  repo?: string;
  /** The project's own checkout rather than a worktree: uncommitted changes only, nothing to rename, commit or remove. */
  checkout?: boolean;
  /** Puts text into the session's message box. */
  onCompose: (text: string) => void;
  /** Sends text to the session right away. */
  onSend: (text: string) => Promise<void>;
};

const MAX_DIFF_LINES = 600;

/** A file's diff as a fenced block for a message. */
function diffBlock(file: string, diff: string) {
  const body = diff.split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l));
  const cut = body.length > MAX_DIFF_LINES;
  return `\`${file}\`\n\`\`\`diff\n${body.slice(0, MAX_DIFF_LINES).join("\n").trimEnd()}\n\`\`\`${cut ? `\n（已省略 ${body.length - MAX_DIFF_LINES} 行）` : ""}`;
}

/** Review comments as one message: where, the code, and what to do. */
function reviewMessage(comments: DiffComment[], where?: string) {
  const parts = comments.map((c) => `**${c.file} ${c.label}**\n\`\`\`diff\n${c.code.join("\n")}\n\`\`\`\n${c.text}`);
  const dir = where ? ` ${where} 中` : "此任务中";
  return `以下是对你在${dir}所做更改的审阅意见。请逐条处理。\n\n${parts.join("\n\n")}`;
}

const reviewKey = (sessionId: string, repo?: string) => `marq.review.${sessionId}${repo ? `:${repo}` : ""}`;

type Action = "commit" | "push" | "pr" | "remove" | "rename";

const STATUS_LABEL: Record<string, string> = { A: "已添加", M: "已修改", D: "已删除", R: "已重命名", "?": "新文件" };

type FileChange = Changes["files"][number];
type TreeNode = { name: string; path: string; dirs: Map<string, TreeNode>; files: FileChange[] };

/** The changed files as folders. */
function buildTree(files: FileChange[]): TreeNode {
  const root: TreeNode = { name: "", path: "", dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let at = root;
    for (const part of parts.slice(0, -1)) {
      const path = at.path ? `${at.path}/${part}` : part;
      if (!at.dirs.has(part)) at.dirs.set(part, { name: part, path, dirs: new Map(), files: [] });
      at = at.dirs.get(part)!;
    }
    at.files.push(f);
  }
  return root;
}

const filesUnder = (n: TreeNode): FileChange[] => [...n.files, ...[...n.dirs.values()].flatMap(filesUnder)];

const TREE_KEY = "marq.changes.tree";

function storedComments(key: string): DiffComment[] {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "[]");
  } catch {
    return [];
  }
}

function ChangesPanelView({ vault, sessionId, worktree: initial, title, running, repo, checkout = false, onCompose, onSend }: Props) {
  // Review comments, kept until sent.
  const [comments, setComments] = useState<DiffComment[]>(() => storedComments(reviewKey(sessionId, repo)));
  useEffect(() => {
    try {
      if (comments.length) localStorage.setItem(reviewKey(sessionId, repo), JSON.stringify(comments));
      else localStorage.removeItem(reviewKey(sessionId, repo));
    } catch {}
  }, [comments, sessionId]);
  const [sendingReview, setSendingReview] = useState(false);
  // Local copy, since renaming the branch changes it without reloading the session.
  const [worktree, setWorktree] = useState(initial);
  const [editingBranch, setEditingBranch] = useState<string | null>(null);
  const [branchCopied, setBranchCopied] = useState(false);
  const [changes, setChanges] = useState<Changes | null>(null);
  const [open, setOpen] = useState<Record<string, string | null>>({});
  // The files as a list of paths, or as folders that open and close.
  const [tree, setTree] = useState(() => {
    try {
      return localStorage.getItem(TREE_KEY) === "true";
    } catch {
      return false;
    }
  });
  const [closedDirs, setClosedDirs] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState(title);
  const [notice, setNotice] = useState<{ ok: boolean; text: string; url?: string } | null>(null);
  // Successes fade on their own; errors and links stay until clicked.
  useEffect(() => {
    if (!notice?.ok || notice.url) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);
  // What is running now, e.g. "push", so its button and the status line can show it.
  const [pending, setPending] = useState<{ kind: Action; label: string } | null>(null);
  const busy = pending !== null;
  const commitHeight = usePaneSize("commitMessage", 60, 34, 360);
  // Search in the diffs: null when closed. Every file's diff is loaded for it, not only expanded ones.
  const [search, setSearch] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<Record<string, string>>({});
  const [hit, setHit] = useState(0);
  // Set from the bar above each diff; lines that differ only in whitespace then show as unchanged.
  const [ignoreWs] = useIgnoreWhitespace();
  const searchRef = useRef<HTMLInputElement>(null);

  // Read through a ref so `refresh` stays stable; otherwise expanding a diff re-subscribes
  // the event listeners below, and an event arriving in that gap is lost.
  const openRef = useRef(open);
  const ignoreWsRef = useRef(ignoreWs);
  useLayoutEffect(() => {
    openRef.current = open;
    ignoreWsRef.current = ignoreWs;
  });
  // Refreshes can overlap (one per tool result); only the latest may apply its result.
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const c = await api.sessionChanges(vault, sessionId, repo);
      // Reload diffs that are expanded, since the files may have changed.
      const expanded = Object.keys(openRef.current).filter((f) => openRef.current[f] !== null);
      const entries = (
        await Promise.all(expanded.map(async (f) => [f, await api.sessionFileDiff(vault, sessionId, f, repo, ignoreWsRef.current).catch(() => null)] as const))
      ).filter((e): e is readonly [string, string] => e[1] !== null);
      if (mine !== generation.current) return;
      setChanges(c);
      // The agent may rename the branch with git; show what is checked out.
      if (c.branch) setWorktree((w) => (w.branch === c.branch ? w : { ...w, branch: c.branch! }));
      // Skip files collapsed in the meantime.
      if (entries.length) setOpen((o) => ({ ...o, ...Object.fromEntries(entries.filter(([f]) => o[f] !== null)) }));
    } catch (e) {
      if (mine === generation.current) setNotice({ ok: false, text: `无法加载工作树更改。${e}` });
    }
  }, [vault, sessionId, repo]);

  useEffect(() => {
    refresh();
  }, [vault, sessionId, repo, ignoreWs]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh after each file-editing tool result and when the turn ends.
  useEffect(() => {
    const un1 = listen<{ session_id: string; event: any }>("session://event", (e) => {
      if (e.payload.session_id === sessionId && (e.payload.event.type === "tool_result" || e.payload.event.type === "turn_end")) refresh();
    });
    const un2 = listen<{ session_id: string }>("session://exit", (e) => e.payload.session_id === sessionId && refresh());
    return () => {
      un1.then((f) => f());
      un2.then((f) => f());
    };
  }, [sessionId, refresh]);

  const toggle = async (file: string) => {
    if (open[file] !== undefined && open[file] !== null) {
      setOpen((o) => ({ ...o, [file]: null }));
      return;
    }
    const diff = await api.sessionFileDiff(vault, sessionId, file, repo, ignoreWs);
    setOpen((o) => ({ ...o, [file]: diff }));
  };

  const act = async (kind: Action, label: string, fn: () => Promise<{ text: string; url?: string }>) => {
    setPending({ kind, label });
    setNotice(null);
    await attempt(async () => {
      setNotice({ ok: true, ...(await fn()) });
      await refresh();
    }, (e) => {
      setNotice({ ok: false, text: `Git 操作失败。${e}` });
    }, () => setPending(null));
  };

  const commit = () =>
    act("commit", "正在提交…", async () => ({ text: `已提交 ${await api.sessionCommit(vault, sessionId, message || title, repo)}` }));
  const push = () =>
    act("push", `正在将 ${worktree.branch} 推送到远端…`, async () => ({ text: `已推送到 ${await api.sessionPush(vault, sessionId, repo)}` }));
  const pr = () =>
    act("pr", `正在推送 ${worktree.branch} 并创建拉取请求…`, async () => {
      const url = await api.sessionCreatePr(vault, sessionId, message || title, repo);
      return { text: "已创建拉取请求", url };
    });
  /** The button's icon, or a spinner while its action runs. */
  const icon = (kind: Action, Icon: typeof ArrowUp) =>
    pending?.kind === kind ? <Loader2 size={14} className="spin" /> : <Icon size={14} />;
  const remove = async () => {
    const ok = await ask(`移除位于 ${worktree.path} 的工作树吗？\n\n分支 ${worktree.branch} 将保留。`, {
      title: "移除工作树", kind: "warning", okLabel: "移除", cancelLabel: "取消",
    });
    if (!ok) return;
    act("remove", "正在移除工作树…", async () => {
      await api.sessionRemoveWorktree(vault, sessionId, repo);
      return { text: "工作树已移除，分支已保留。" };
    });
  };

  // Load the diffs to search when the search opens and whenever the changes do.
  useEffect(() => {
    if (search === null || !changes) return;
    let stale = false;
    Promise.all(changes.files.map(async (f) => [f.path, await api.sessionFileDiff(vault, sessionId, f.path, repo, ignoreWs).catch(() => "")] as const))
      .then((entries) => !stale && setDiffs(Object.fromEntries(entries)));
    return () => {
      stale = true;
    };
  }, [search === null, changes, vault, sessionId, ignoreWs]); // eslint-disable-line react-hooks/exhaustive-deps

  const query = search?.trim() ?? "";
  // Files with matches, in list order, and where each one's matches start in the overall count.
  const found = (() => {
    if (!query || !changes) return null;
    let total = 0;
    const files = changes.files.flatMap((f) => {
      const n = countMatches(diffs[f.path] ?? "", query);
      if (!n) return [];
      const start = total;
      total += n;
      return [{ path: f.path, start, n }];
    });
    return { files, total };
  })();
  const current = found?.total ? ((hit % found.total) + found.total) % found.total : -1;
  const step = (d: number) => setHit((h) => h + d);
  const openSearch = () => {
    setSearch((s) => s ?? "");
    requestAnimationFrame(() => searchRef.current?.select());
  };

  const uncommitted = changes?.dirty ?? false;
  /** Expanded, even when its diff is empty (an empty file, say). */
  const isOpen = (file: string) => open[file] !== undefined && open[file] !== null;

  const composeDiff = async (files: string[]) => {
    const blocks = await Promise.all(files.map(async (f) => diffBlock(f, open[f] ?? (await api.sessionFileDiff(vault, sessionId, f, repo, ignoreWs)))));
    onCompose(`以下是${checkout ? "未提交的更改" : `相对于 ${worktree.base_branch} 的更改`}。\n\n${blocks.join("\n\n")}\n\n`);
  };

  const sendReview = async () => {
    setSendingReview(true);
    await attempt(async () => {
      await onSend(reviewMessage(comments, repo ? worktree.path : undefined));
      setComments([]);
      setNotice({ ok: true, text: `已将 ${comments.length} 条评论发送到会话` });
    }, (e) => {
      setNotice({ ok: false, text: `无法发送审阅意见。${e}` });
    }, () => setSendingReview(false));
  };

  // ⌘F on the session's tab.
  useEffect(() => {
    const on = (e: Event) => (e as CustomEvent<string>).detail === `session:${sessionId}` && openSearch();
    window.addEventListener(FIND_EVENT, on);
    return () => window.removeEventListener(FIND_EVENT, on);
  });

  /** One changed file: its row, and its diff when open. In the tree it shows only its name, indented under its folder. */
  const fileEl = (f: FileChange, depth: number) => (
    <div key={f.path} className={`file ${isOpen(f.path) ? "open" : ""}`}>
      <div className="file-row">
        <button className="file-head" style={tree ? { paddingLeft: 8 + depth * 12 } : undefined} onClick={() => toggle(f.path)} title={f.path}>
          <ChevronRight size={12} className="chev" />
          <span className={`fstatus s-${f.status === "?" ? "new" : f.status}`} title={STATUS_LABEL[f.status]}>{f.status === "?" ? "A" : f.status}</span>
          <span className="fpath ellipsis">{tree ? f.path.split("/").pop() : f.path}</span>
          {comments.some((c) => c.file === f.path) && (
            <span className="file-comments"><MessageSquareText size={11} /> {comments.filter((c) => c.file === f.path).length}</span>
          )}
          <span className="diffstat small"><span className="add">+{f.additions}</span> <span className="del">−{f.deletions}</span></span>
        </button>
        <button className="icon file-compose" title="将此文件的差异放入消息输入框" onClick={() => composeDiff([f.path])}>
          <TextCursorInput size={12} />
        </button>
      </div>
      {isOpen(f.path) && (
        <DiffView file={f.path} diff={open[f.path]!} comments={comments.filter((c) => c.file === f.path)}
          onComment={(c) => setComments((cs) => [...cs, { ...c, id: crypto.randomUUID() }])}
          onRemoveComment={(id) => setComments((cs) => cs.filter((c) => c.id !== id))} />
      )}
    </div>
  );

  /** A folder's folders (a chain of single folders shown as one, `src/review`) and then its files. */
  const renderNode = (n: TreeNode, depth: number): React.ReactNode => (
    <>
      {[...n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name)).map((d) => {
        let node = d;
        let name = d.name;
        while (node.files.length === 0 && node.dirs.size === 1) {
          node = [...node.dirs.values()][0];
          name += `/${node.name}`;
        }
        const closed = closedDirs.has(node.path);
        const all = filesUnder(node);
        return (
          <div key={node.path} className={`tree-dir ${closed ? "" : "open"}`}>
            <button className="tree-dir-head" style={{ paddingLeft: 8 + depth * 12 }} title={node.path}
              onClick={() => setClosedDirs((c) => { const next = new Set(c); if (!next.delete(node.path)) next.add(node.path); return next; })}>
              <ChevronRight size={12} className="chev" />
              <Folder size={12} className="tree-dir-icon" />
              <span className="fpath ellipsis">{name}</span>
              <span className="muted small">{all.length}</span>
              <span className="diffstat small"><span className="add">+{all.reduce((a, f) => a + f.additions, 0)}</span> <span className="del">−{all.reduce((a, f) => a + f.deletions, 0)}</span></span>
            </button>
            {!closed && renderNode(node, depth + 1)}
          </div>
        );
      })}
      {[...n.files].sort((a, b) => a.path.localeCompare(b.path)).map((f) => fileEl(f, depth))}
    </>
  );

  return (
    <div className="changes">
      <div className="changes-head">
        <div className="branch">
          <GitBranch size={13} />
          {editingBranch === null ? (
            <button className="branch-name" title="重命名分支" disabled={checkout} onClick={() => setEditingBranch(worktree.branch)}>
              <span className="ellipsis">{worktree.branch}</span> <Pencil size={11} />
            </button>
          ) : (
            <input
              className="branch-input"
              autoFocus
              value={editingBranch}
              onChange={(e) => setEditingBranch(e.target.value)}
              onBlur={() => setEditingBranch(null)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditingBranch(null);
                if (e.key === "Enter" && !composing(e)) {
                  const name = editingBranch.trim();
                  setEditingBranch(null);
                  if (!name || name === worktree.branch) return;
                  act("rename", `正在将分支重命名为 ${name}…`, async () => {
                    setWorktree(await api.sessionRenameBranch(vault, sessionId, name, repo));
                    return { text: `分支已重命名为 ${name}` };
                  });
                }
              }}
            />
          )}
          {editingBranch === null && (
            <button className="icon branch-copy" title={"复制分支名\n按住 Alt 点击可复制工作树路径"}
              onClick={(e) => {
                navigator.clipboard.writeText(e.altKey ? worktree.path : worktree.branch).then(() => {
                  setBranchCopied(true);
                  setTimeout(() => setBranchCopied(false), 1200);
                }, () => {});
              }}>
              {branchCopied ? <Check size={12} /> : <Copy size={12} />}
            </button>
          )}
          {checkout ? <span className="muted">未提交</span> : <span className="muted">← {worktree.base_branch}</span>}
        </div>
        <div className="diffstat">
          <span className="add">+{changes?.additions ?? 0}</span> <span className="del">−{changes?.deletions ?? 0}</span>
        </div>
        <button className="icon" onClick={() => composeDiff(changes?.files.map((f) => f.path) ?? [])} disabled={!changes?.files.length}
          title="将全部差异放入消息输入框"><TextCursorInput size={13} /></button>
        <button className="icon" onClick={openSearch} disabled={!changes?.files.length} title="在差异中查找"><Search size={13} /></button>
        <button className={`icon ${tree ? "on" : ""}`} onClick={() => setTree((t) => { try { localStorage.setItem(TREE_KEY, String(!t)); } catch {} return !t; })}
          title={tree ? "以列表显示文件" : "以目录树显示文件"}>{tree ? <List size={13} /> : <ListTree size={13} />}</button>
        <button className="icon" onClick={refresh} title="刷新"><RefreshCw size={13} /></button>
      </div>
      {search !== null && (
        <div className="diff-search">
          <Search size={13} className="muted" />
          <input ref={searchRef} autoFocus value={search} placeholder="在差异中查找" spellCheck={false}
            onChange={(e) => { setSearch(e.target.value); setHit(0); }}
            onKeyDown={(e) => {
              if (composing(e)) return;
              if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
              if (e.key === "Escape") setSearch(null);
            }} />
          <span className="muted small">{found ? (found.total ? `${current + 1}/${found.total}` : "没有匹配项") : ""}</span>
          <button className="icon" onClick={() => step(-1)} disabled={!found?.total} title="上一个（Shift+Enter）"><ChevronUp size={13} /></button>
          <button className="icon" onClick={() => step(1)} disabled={!found?.total} title="下一个（Enter）"><ChevronDown size={13} /></button>
          <button className="icon" onClick={() => setSearch(null)} title="关闭（Esc）"><X size={13} /></button>
        </div>
      )}
      <div className="open-in">
        <button className="icon" onClick={() => api.openIn(worktree.path, "finder")} title="在文件管理器中打开"><FolderOpen size={14} /></button>
        <button className="icon" title="在工作树中打开终端"
          onClick={() => window.dispatchEvent(new CustomEvent("marq:terminal", { detail: { cwd: worktree.path, title: worktree.branch } }))}>
          <TerminalIcon size={14} />
        </button>
        <button className="icon" onClick={() => api.openIn(worktree.path, "vscode")} title="在 VS Code 中打开"><Code2 size={14} /></button>
        <span className="spacer" />
        {!checkout && <button className="icon danger" onClick={remove} disabled={running || busy} title="移除工作树"><Trash2 size={14} /></button>}
      </div>

      {notice && (
        <div className={`banner ${notice.ok ? "ok" : "error"}`} onClick={() => setNotice(null)}>
          {notice.ok ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
          <span>{notice.text}</span>
          {notice.url && <a onClick={(e) => { e.stopPropagation(); openUrl(notice.url!); }}>{notice.url}</a>}
        </div>
      )}

      <div className="files">
        {changes?.files.length === 0 && <div className="muted small pad">{checkout ? "没有未提交的更改。" : "工作树暂无更改。"}</div>}
        {/* While searching, only files with matches are listed, expanded. */}
        {found && found.files.map((m) => (
          <div key={m.path} className="file open">
            <div className="file-row">
              <button className="file-head" onClick={() => setHit(m.start)}>
                <ChevronRight size={12} className="chev" />
                <span className="fpath ellipsis">{m.path}</span>
                <span className="muted small">{m.n}</span>
              </button>
            </div>
            <DiffView file={m.path} diff={diffs[m.path]} highlight={query}
              current={current >= m.start && current < m.start + m.n ? current - m.start : -1}
              comments={comments.filter((c) => c.file === m.path)}
              onComment={(c) => setComments((cs) => [...cs, { ...c, id: crypto.randomUUID() }])}
              onRemoveComment={(id) => setComments((cs) => cs.filter((c) => c.id !== id))} />
          </div>
        ))}
        {!found && changes && (tree ? renderNode(buildTree(changes.files), 0) : changes.files.map((f) => fileEl(f, 0)))}
      </div>

      {comments.length > 0 && (
        <div className="review-bar">
          <MessageSquareText size={13} />
          <span>{comments.length} 条评论</span>
          <span className="spacer" />
          <button className="icon" title="丢弃所有评论" onClick={() => setComments([])}><Trash2 size={13} /></button>
          <button onClick={() => { onCompose(reviewMessage(comments, repo ? worktree.path : undefined) + "\n\n"); setComments([]); }} title="将评论放入消息输入框，以便补充说明">
            <TextCursorInput size={13} /> 先编辑
          </button>
          <button className="primary" onClick={sendReview} disabled={sendingReview}
            title={running ? "待本轮结束后发送" : "发送到此会话"}>
            {sendingReview ? <Loader2 size={13} className="spin" /> : <Send size={13} />} 发送审阅意见
          </button>
        </div>
      )}

      {(changes?.commits.length ?? 0) > 0 && (
        <div className="commits">
          <div className="section-title">提交记录</div>
          {changes!.commits.map((c) => (
            <div key={c} className="commit"><GitCommitHorizontal size={12} /> <span className="mono">{c.slice(0, 7)}</span> {c.slice(8)}</div>
          ))}
        </div>
      )}

      {!checkout && <div className="review-actions">
        <Resizer axis="y" sign={-1} pane={commitHeight} />
        <textarea className="commit-message" value={message} onChange={(e) => setMessage(e.target.value)}
          placeholder="提交说明（首行为标题）" style={{ height: commitHeight.size }} />
        {pending ? (
          <div className="push-status small working"><Loader2 size={12} className="spin" /> {pending.label}</div>
        ) : changes && (changes.commits.length > 0 || changes.upstream) && (
          <div className="push-status small">
            {changes.ahead > 0 ? (
              <span><ArrowUp size={12} /> {changes.ahead} 个尚未推送的提交{changes.upstream ? `，目标为 ${changes.upstream}` : ""}</span>
            ) : (
              <span className="muted"><Check size={12} /> {changes.upstream ? `已与 ${changes.upstream} 同步` : "没有待推送的提交"}</span>
            )}
          </div>
        )}
        <div className="row">
          <button onClick={commit} disabled={!uncommitted || running || busy}>
            {icon("commit", GitCommitHorizontal)} {pending?.kind === "commit" ? "正在提交…" : "提交"}
          </button>
          <button onClick={push} disabled={running || busy || !changes?.ahead}
            title={changes?.ahead ? `git push -u origin ${worktree.branch}` : "没有待推送的提交"}>
            {icon("push", ArrowUp)} {pending?.kind === "push" ? "正在推送…" : "推送"}
          </button>
          <button className="primary" onClick={pr} disabled={running || busy || uncommitted || !changes?.commits.length}
            title={uncommitted ? "请先提交更改，再创建拉取请求" : ""}>
            {icon("pr", GitPullRequest)} {pending?.kind === "pr" ? "正在创建拉取请求…" : "创建拉取请求"}
          </button>
        </div>
      </div>}
    </div>
  );
}

/** Memoized: the session view renders on every keystroke in its composer. */
export const ChangesPanel = memo(ChangesPanelView);
