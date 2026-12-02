import { useMemo, useState } from "react";
import { ClipboardList, FileText, MessageSquare } from "lucide-react";
import { SessionInfo } from "./api";
import { useVaultFiles } from "./wikilinks";
import { topicContents, workspaceContents, workspaceTitle } from "./workspaces";
import { noteKindLabel, noteStatusLabel, sessionStatusLabel } from "./zh";

/** How many rows of a list show before "Show all". */
const FIRST = 15;

/** A workspace note's side panel: the sessions that ran on it, the requests that name it and their documents. */
export function WorkspacePanel({ path, sessions, topic, onOpenSession, onOpenFile }: {
  path: string; sessions: SessionInfo[]; onOpenSession: (id: string, title: string) => void; onOpenFile: (path: string) => void;
  /** For a topic page (`type: topic`): the key of your own and its value, instead of a workspace. */
  topic?: { key: string; value: string };
}) {
  const files = useVaultFiles();
  const ws = files.find((f) => f.path === path);
  const contents = useMemo(
    () => (!ws ? null : topic ? topicContents(ws, topic.key, topic.value, files, sessions) : workspaceContents(ws, files, sessions)),
    [ws, files, sessions, topic?.key, topic?.value], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [all, setAll] = useState<Record<string, boolean>>({});
  if (!ws || !contents) return null;
  const list = <T,>(key: string, items: T[], row: (x: T) => React.ReactNode) => (
    <>
      {(all[key] ? items : items.slice(0, FIRST)).map(row)}
      {!all[key] && items.length > FIRST && (
        <p className="small"><a onClick={() => setAll({ ...all, [key]: true })}>显示全部 {items.length} 条</a></p>
      )}
    </>
  );
  return (
    <>
      <h4><MessageSquare size={11} /> 会话 <span className="count">{contents.sessions.length}</span></h4>
      {contents.sessions.length === 0 && (
        <p className="muted small">{topic ? `「${topic.key}：${topic.value}」下暂无会话。可在新建任务时选择此主题。` : "此工作区暂无会话。可在新建任务时选择此工作区。"}</p>
      )}
      {list("sessions", contents.sessions, (s) => (
        <a key={s.id} className="session-card" onClick={() => onOpenSession(s.id, s.title)}>
          <div className="session-card-title"><span className={`dot ${s.status}`} /> {s.title}</div>
          <div className="muted small">{s.started.slice(0, 16).replace("T", " ")} · {sessionStatusLabel(s.status)}{s.worktree ? ` · ${s.worktree.branch}` : ""}</div>
        </a>
      ))}
      {contents.requests.length > 0 && <h4><ClipboardList size={11} /> 请求 <span className="count">{contents.requests.length}</span></h4>}
      {list("requests", contents.requests, (f) => (
        <div key={f.path} className="link-ref">
          <a onClick={() => onOpenFile(f.path)} title={f.rel}>
            <span className="link-ref-title">{workspaceTitle(f)}</span>
            <span className="muted small">{[f.kind && noteKindLabel(f.kind), f.status && noteStatusLabel(f.status), f.created?.slice(0, 10)].filter(Boolean).join(" · ")}</span>
          </a>
        </div>
      ))}
      {contents.docs.length > 0 && <h4><FileText size={11} /> 文档 <span className="count">{contents.docs.length}</span></h4>}
      {list("docs", contents.docs, (f) => (
        <div key={f.path} className="link-ref">
          <a onClick={() => onOpenFile(f.path)} title={f.rel}><span className="link-ref-title">{workspaceTitle(f)}</span></a>
        </div>
      ))}
    </>
  );
}
