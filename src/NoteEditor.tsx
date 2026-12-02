import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import CodeMirror, { EditorView, ReactCodeMirrorRef, type ViewUpdate } from "@uiw/react-codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { LanguageDescription, LanguageSupport } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { mq } from "./mqLang";
import { listen } from "@tauri-apps/api/event";
import { MessageSquarePlus, Eye, Columns2, PenLine, Save, Sparkles, PanelRight, AlertCircle, Send, MoveHorizontal, Copy, Check, Search, ChevronUp, ChevronDown, X, KanbanSquare, MessageSquare } from "lucide-react";
import { parseFrontmatter } from "./markdown/segments";
import { api, SessionInfo } from "./api";
import { Preview } from "./markdown/Preview";
import { Outline } from "./markdown/Outline";
import { editorHighlight, editorTheme } from "./editorTheme";
import { Resizer, usePaneSize } from "./Resizer";
import { CONTENT_WIDTHS, getSettings, organizeKeys, setSettings, useSettings } from "./settings";
import { AskDialog, AskOptions } from "./AskDialog";
import { CommentDialog } from "./CommentDialog";
import { addComment, ALL_COMMENTS_REQUEST, commentRequest, findComments, hasMention, markSent, removeComment, subjectOf } from "./comments";
import { SelectionPopover } from "./SelectionPopover";
import type { Excerpt } from "./SendToSessionDialog";
import { EditorState } from "@codemirror/state";
import { vim, Vim } from "@replit/codemirror-vim";
import { NoteLinksPanel } from "./NoteLinks";
import { WorkspacePanel } from "./WorkspacePanel";
import { wikiCompletion } from "./wikilinks";
import { composing, FIND_EVENT } from "./keys";
import { sessionStatusLabel } from "./zh";
import { directoryPrefix } from "./links";

// `[[` completes note names, through the autocompletion basicSetup already has.
const wikiCompletions = EditorState.languageData.of(() => [{ autocomplete: wikiCompletion }]);

// Built once: the editor reconfigures itself, parsing the whole note again, whenever these change identity.
// ```mq blocks in Markdown get mq's colors; the other fenced languages load on demand.
const mqSupport = new LanguageSupport(mq);
const mqDescription = LanguageDescription.of({ name: "mq", alias: ["mq"], extensions: ["mq"], support: mqSupport });
const MARKDOWN = markdown({ codeLanguages: [mqDescription, ...languages] });
const editorPhrases = EditorState.phrases.of({
  Find: "查找", Replace: "替换", next: "下一个", previous: "上一个", all: "全选",
  "match case": "区分大小写", regexp: "正则表达式", "by word": "整词匹配",
  replace: "替换", "replace all": "全部替换", close: "关闭",
  "Go to line": "跳转到行", go: "跳转", Completions: "补全建议",
  "current match": "当前匹配项", "on line": "所在行", "replaced match on line $": "已替换第 $ 行的匹配项",
  "replaced $ matches": "已替换 $ 个匹配项", "Selection deleted": "已删除选区",
  "Control character": "控制字符", "Folded lines": "已折叠行", "Unfolded lines": "已展开行",
  to: "至", "folded code": "已折叠的代码", unfold: "展开", "Fold line": "折叠行", "Unfold line": "展开行",
});
const EXTENSIONS = [MARKDOWN, editorHighlight, EditorView.lineWrapping, wikiCompletions, editorPhrases];
const PLAIN_EXTENSIONS = [editorHighlight, EditorView.lineWrapping, editorPhrases];
// `[editor] vim`: Vim keys with a mode line. `marq-vim` lets the app leave ⌃-keys to Vim while it is focused.
const VIM_EXTENSIONS = [vim({ status: true }), EditorView.editorAttributes.of({ class: "marq-vim" }), ...EXTENSIONS];
/** Dispatched by `:w`; `detail` is the CodeMirror view that ran it. */
const VIM_WRITE = "marq:vim-write";
Vim.defineEx("write", "w", (cm: { cm6?: EditorView }) => window.dispatchEvent(new CustomEvent(VIM_WRITE, { detail: cm.cm6 })));
Vim.defineEx("wq", "wq", (cm: { cm6?: EditorView }) => window.dispatchEvent(new CustomEvent(VIM_WRITE, { detail: cm.cm6 })));
const BASIC_SETUP = { lineNumbers: false, foldGutter: false, highlightActiveLine: false };

type Mode = "edit" | "split" | "preview";

/** A session whose context is this full (0 to 1) gets no more comments: the next one starts a new session. */
const COMMENT_SESSION_FULL = 0.5;

// Marq's own marker comments (anchors, result blocks, pinned mq output); the text between them stays.
const MARKER = /^<!-- \/?(?:(?:marq|claude):(?:anchor|result)|mq:output)\b[^>]*-->$/;

/** The note as Markdown to paste elsewhere: no frontmatter and no marker comments. */
function forCopy(text: string) {
  const body = text.startsWith("---\n") && text.indexOf("\n---", 3) > 0 ? text.slice(text.indexOf("\n---", 3) + 4) : text;
  return body.split("\n").filter((l) => !MARKER.test(l.trim()) && !/^<!-- comment( \(sent\))?: .* -->$/.test(l.trim())).join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

type Props = {
  vault: string;
  path: string;
  /** Shown now; a hidden tab checks the disk again when it comes back. */
  active?: boolean;
  jump?: { line: number; nonce: number };
  /** Just created: open in the editor, cursor at the end. */
  fresh?: boolean;
  onOpenSession: (id: string, title: string) => void;
  onOpenFile: (path: string) => void;
  onSendExcerpt: (excerpt: Excerpt) => void;
  /** Breadcrumbs before the file name, for a note shown inside another view; they replace its folders. */
  parents?: { label: string; onClick: () => void }[];
};

/** What the toolbar offers for a spec or a request in phases, from the note's frontmatter. */
function workflowOf(text: string | null) {
  const fm = new Map(parseFrontmatter(text ?? "").fields);
  const phases = (fm.get("phases") ?? "").replace(/^\[|\]$/g, "").split(",").map((p) => p.trim().toLowerCase()).filter(Boolean);
  const set = (fm.get("phase") ?? "").trim().toLowerCase();
  const phase = fm.get("type") === "request" && phases.length ? (phases.includes(set) ? set : phases[0]) : null;
  return { spec: fm.get("type") === "spec", phase, phases };
}

/** `[editor] default_mode`, preview unless set. */
function initialMode(): Mode {
  return getSettings().editor?.default_mode ?? "preview";
}

export function NoteEditor({ vault, path, active = true, jump, fresh, onOpenSession, onOpenFile, onSendExcerpt, parents }: Props) {
  const previewRef = useRef<HTMLDivElement>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [text, setText] = useState<string | null>(null);
  // The preview follows the text at a lower priority, so typing in the editor never waits for it.
  const previewText = useDeferredValue(text);
  const [dirty, setDirty] = useState(false);
  // Anything but a vault Markdown note is plain text in the editor: no preview, no frontmatter, no panels.
  const prefix = directoryPrefix(vault);
  const external = !path.startsWith(prefix);
  const plain = external || !/\.md$/i.test(path);
  const [chosenMode, setMode] = useState<Mode>(() => {
    const m = initialMode();
    return fresh && m === "preview" ? "edit" : m;
  });
  const mode: Mode = plain ? "edit" : chosenMode;
  // The language of a code file loads on demand, by its file name.
  const [lang, setLang] = useState<{ path: string; ext: LanguageSupport } | null>(null);
  useEffect(() => {
    if (!plain) return;
    const desc = LanguageDescription.matchFilename([mqDescription, ...languages], path.split("/").pop() ?? "");
    let alive = true;
    desc?.load().then((ext) => alive && setLang({ path, ext }), () => {});
    return () => {
      alive = false;
    };
  }, [plain, path]);
  const vimPlain = useSettings().editor?.vim === true;
  const plainExtensions = useMemo(() => {
    const base = lang?.path === path ? [lang.ext, ...PLAIN_EXTENSIONS] : PLAIN_EXTENSIONS;
    return vimPlain ? [...VIM_EXTENSIONS.slice(0, 2), ...base] : base;
  }, [lang, path, vimPlain]);
  const readText = useCallback(() => (external ? api.readFile(path) : api.readNote(vault, path)), [external, vault, path]);
  const writeText = useCallback(
    (content: string) => (external ? api.writeFile(path, content) : api.writeNote(vault, path, content)),
    [external, vault, path],
  );
  const [showLinks, setShowLinks] = useState(true);
  const [copied, setCopied] = useState(false);
  // ⌥-click copies the file as it is, frontmatter included.
  const copy = (raw: boolean) => {
    if (text === null) return;
    navigator.clipboard.writeText(raw ? text : forCopy(text)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    }, (e) => setError(`无法复制 Markdown。${e}`));
  };
  /** The note's title (frontmatter `title`, else the file name), to paste elsewhere. */
  const [titleCopied, setTitleCopied] = useState(false);
  const copyTitle = () => {
    const name = path.split("/").pop()?.replace(/\.md$/, "") ?? "";
    const title = (text && new Map(parseFrontmatter(text).fields).get("title")) || name;
    navigator.clipboard.writeText(title).then(() => {
      setTitleCopied(true);
      setTimeout(() => setTitleCopied(false), 1200);
    }, (e) => setError(`无法复制笔记标题。${e}`));
  };
  const width = useSettings().appearance?.content_width ?? "wide";
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  // For a document an agent wrote: the sessions that wrote or revised it, latest first.
  const [writers, setWriters] = useState<SessionInfo[]>([]);
  // For a workspace note: every session, for the panel to pick those that ran on it. Null for other notes.
  const [workspaceSessions, setWorkspaceSessions] = useState<SessionInfo[] | null>(null);
  // For a topic page (type: topic): which key of your own it stands for, and its value.
  const [topic, setTopic] = useState<{ key: string; value: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingJump, setPendingJump] = useState<number | null>(null);
  const ref = useRef<ReactCodeMirrorRef>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  // The editor's share of the split, in thousandths, so it is stored as an integer.
  const split = usePaneSize("noteSplit", 500, 200, 800);
  const linksWidth = usePaneSize("noteLinks", 240, 180, 480);
  const dirtyRef = useRef(false);
  const textRef = useRef<string | null>(null);
  // Kept current for handlers and timers, after each render.
  useLayoutEffect(() => {
    dirtyRef.current = dirty;
    textRef.current = text;
  });
  // The text on disk as of the last load or save, to tell our own writes from others'.
  const saved = useRef<string | null>(null);
  // Changed on disk while there were unsaved edits: autosave stops until a manual save.
  const conflict = useRef(false);
  const [conflicted, setConflicted] = useState(false);

  /** Text that is now on disk. */
  const loaded = useCallback((content: string) => {
    saved.current = content;
    conflict.current = false;
    setConflicted(false);
    setText(content);
    setDirty(false);
  }, []);

  const load = useCallback(async () => loaded(await readText()), [readText, loaded]);

  useEffect(() => {
    load().catch((e) => setError(String(e)));
  }, [load]);

  /** Picks up a change made on disk, unless there are unsaved edits. */
  const reconcile = useCallback(async () => {
    if (saved.current === null) return;
    const disk = await readText().catch(() => null);
    if (disk === null || disk === saved.current) return;
    if (dirtyRef.current) {
      conflict.current = true;
      setConflicted(true);
      setError("磁盘上的笔记已被修改。自动保存已暂停。手动保存将覆盖磁盘上的版本。");
    } else loaded(disk);
  }, [readText, loaded, setError]);

  // When marq writes a result back into this note.
  useEffect(() => {
    const un = listen<{ path: string }>("vault://changed", (e) => {
      if (e.payload.path === path) void reconcile();
    });
    return () => {
      un.then((f) => f());
    };
  }, [path, reconcile]);

  // Edits from other apps: checked when the tab is shown or the window comes back, not watched.
  useEffect(() => {
    if (!active) return;
    void reconcile();
    const onFocus = () => void reconcile();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active, reconcile]);

  const refreshLinks = useCallback(async (content: string) => {
    if (plain) return;
    const found = await api.noteAnchors(content);
    const all = await api.listSessions(vault);
    const id = content.match(/^id:\s*(\S+)/m)?.[1];
    const origins = new Set([...found.map((a) => a.id), ...(id ? [id] : [])]);
    const next = all.filter((s) => origins.has(s.origin));
    // Unchanged lists keep their identity, so the preview is not rendered again for nothing.
    setSessions((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    const fm = new Map(parseFrontmatter(content).fields);
    const ids = fm.get("type") === "doc" ? (fm.get("sessions") ?? "").replace(/^\[|\]$/g, "").split(",").map((x) => x.trim()).filter(Boolean) : [];
    const by = [...new Set(ids)].reverse().flatMap((sid) => all.filter((x) => x.id === sid));
    setWriters((prev) => (JSON.stringify(prev) === JSON.stringify(by) ? prev : by));
    const topicKey = fm.get("type") === "topic" ? organizeKeys(getSettings()).find((k) => fm.get(k)) : undefined;
    const ofTopic = topicKey ? { key: topicKey, value: fm.get(topicKey)!.replace(/^["']|["']$/g, "") } : null;
    setTopic((prev) => (JSON.stringify(prev) === JSON.stringify(ofTopic) ? prev : ofTopic));
    const ofWorkspace = fm.get("type") === "workspace" ? all.filter((s) => s.workspace) : topicKey ? all : null;
    setWorkspaceSessions((prev) => (JSON.stringify(prev) === JSON.stringify(ofWorkspace) ? prev : ofWorkspace));
  }, [vault, plain, setSessions, setWriters]);

  // Hidden tabs catch up when they are shown again, rather than on every change.
  useEffect(() => {
    if (active && text !== null && !dirty) refreshLinks(text);
  }, [active, text, dirty, refreshLinks]);

  useEffect(() => {
    if (!active) return;
    const un = listen("session://exit", () => text !== null && refreshLinks(text));
    return () => {
      un.then((f) => f());
    };
  }, [active, text, refreshLinks]);

  const goToLine = useCallback((line: number) => {
    const view = ref.current?.view;
    if (!view) return false;
    const l = view.state.doc.line(Math.min(line + 1, view.state.doc.lines));
    view.dispatch({ selection: { anchor: l.from }, effects: EditorView.scrollIntoView(l.from, { y: "center" }) });
    view.focus();
    return true;
  }, []);

  useEffect(() => {
    if (fresh && text !== null) setPendingJump(text.split("\n").length - 1);
  }, [fresh, text === null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Jumps from other tabs (search results, links, session cards). In the preview they scroll it
  // there and mark the spot, so a note opened to be read stays read-only; in the editor they move the cursor.
  useEffect(() => {
    if (!jump || text === null) return;
    if (mode !== "preview") return setPendingJump(jump.line);
    const t = setTimeout(() => {
      const blocks = [...(previewRef.current?.querySelectorAll<HTMLElement>("[data-line]") ?? [])];
      const at = blocks.filter((el) => Number(el.dataset.line) <= jump.line).pop() ?? blocks[0];
      if (!at) return;
      at.scrollIntoView({ block: "center" });
      at.classList.remove("jumped");
      void at.offsetWidth;
      at.classList.add("jumped");
    }, 50);
    return () => clearTimeout(t);
  }, [jump?.nonce, text === null]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (pendingJump === null || text === null) return;
    if (mode === "preview") setMode("split");
    const t = setTimeout(() => goToLine(pendingJump) && setPendingJump(null), 30);
    return () => clearTimeout(t);
  }, [pendingJump, mode, text === null, goToLine]); // eslint-disable-line react-hooks/exhaustive-deps

  const vimOn = useSettings().editor?.vim === true;
  const save = useCallback(async () => {
    const content = textRef.current;
    if (content === null) return;
    await writeText(content);
    saved.current = content;
    conflict.current = false;
    setConflicted(false);
    // Typing during the write leaves the newer text unsaved.
    if (textRef.current === content) setDirty(false);
    setError(null);
  }, [writeText, setError]);
  // `:w` in Vim mode saves this note.
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<EditorView>).detail === ref.current?.view) save().catch((err) => setError(`无法保存文件。${err}`));
    };
    window.addEventListener(VIM_WRITE, on);
    return () => window.removeEventListener(VIM_WRITE, on);
  }, [save, setError]);
  const flow = useMemo(() => workflowOf(text), [text]);
  const breakDown = async () => {
    try {
      await save();
      const r = await api.specToBoard(vault, path);
      onOpenFile(r.board);
    } catch (e) {
      setError(`无法拆解规格说明中的任务。${e}`);
    }
  };

  // `[editor] autosave`: shortly after typing stops, and when the note closes.
  const autosave = getSettings().editor?.autosave !== false;
  useEffect(() => {
    if (!autosave || !dirty || conflict.current) return;
    const t = setTimeout(() => save().catch((e) => setError(`无法自动保存文件。${e}`)), 800);
    return () => clearTimeout(t);
  }, [autosave, dirty, text, save]);
  useEffect(() => {
    if (!autosave) return;
    const flush = () => dirtyRef.current && !conflict.current && save().catch((e) => setError(`无法自动保存文件。${e}`));
    window.addEventListener("blur", flush);
    return () => window.removeEventListener("blur", flush);
  }, [autosave, save]);
  useEffect(() => () => {
    if (getSettings().editor?.autosave !== false && dirtyRef.current && !conflict.current && textRef.current !== null) {
      writeText(textRef.current).catch((e) => console.error(e));
    }
  }, [writeText]);

  const cursorLine = () => {
    const view = ref.current?.view;
    return view ? view.state.doc.lineAt(view.state.selection.main.head).number - 1 : 0;
  };

  const rel = external ? path : path.slice(prefix.length);

  /** Sends the editor's selection with its line range (1-based, as shown to people). */
  const sendEditorSelection = () => {
    const view = ref.current?.view;
    if (!view) return;
    const sel = view.state.selection.main;
    const text = view.state.sliceDoc(sel.from, sel.to);
    if (!text.trim()) return;
    const doc = view.state.doc;
    onSendExcerpt({ text, source: rel, lines: [doc.lineAt(sel.from).number, doc.lineAt(sel.to).number] });
  };

  // ---- find in the note (⌘F) ----
  // The preview's matches are marked with the CSS Custom Highlight API, so the rendered DOM is left alone.
  // With the editor alone, matches are found in the source and selected there one at a time.
  const [find, setFind] = useState<string | null>(null);
  const [hit, setHit] = useState(0);
  const [found, setFound] = useState(0);
  const findRef = useRef<HTMLInputElement>(null);
  const ranges = useRef<Range[]>([]);
  const offsets = useRef<number[]>([]);
  const q = find?.trim().toLowerCase() ?? "";

  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== `note:${path}`) return;
      // The selected text, when there is some, is what to look for.
      const view = ref.current?.view;
      const sel = mode !== "preview" && view && !view.state.selection.main.empty
        ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)
        : window.getSelection()?.toString() ?? "";
      if (sel.trim() && !sel.includes("\n")) {
        setFind(sel);
        setHit(0);
      } else setFind((f) => f ?? "");
      requestAnimationFrame(() => findRef.current?.select());
    };
    window.addEventListener(FIND_EVENT, on);
    return () => window.removeEventListener(FIND_EVENT, on);
  }, [path, mode]);

  // Collect the matches: in the preview's text when it is shown, else in the source.
  useEffect(() => {
    ranges.current = [];
    offsets.current = [];
    if (q && mode !== "edit" && previewRef.current) {
      const walker = document.createTreeWalker(previewRef.current, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n.textContent!.toLowerCase();
        for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + q.length)) {
          const r = new Range();
          r.setStart(n, i);
          r.setEnd(n, i + q.length);
          ranges.current.push(r);
        }
      }
    } else if (q && text !== null) {
      const t = text.toLowerCase();
      for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + q.length)) offsets.current.push(i);
    }
    setFound(ranges.current.length || offsets.current.length);
  }, [q, text, previewText, mode]);

  const current = found ? ((hit % found) + found) % found : -1;

  // Mark and scroll to the current match.
  useEffect(() => {
    const highlights = (CSS as unknown as { highlights?: Map<string, Highlight> }).highlights;
    // `found` is state and lags the matches by a render: when the query is cleared (Esc closes the
    // find bar) or edits remove matches, `current` can point past them for that render.
    if (current < 0 || current >= Math.max(ranges.current.length, offsets.current.length)) return;
    if (ranges.current.length) {
      highlights?.set("marq-find", new Highlight(...ranges.current));
      highlights?.set("marq-find-current", new Highlight(ranges.current[current]));
      ranges.current[current].startContainer.parentElement?.scrollIntoView({ block: "center" });
    } else {
      const view = ref.current?.view;
      const from = offsets.current[current];
      if (!view || from + q.length > view.state.doc.length) return;
      view.dispatch({ selection: { anchor: from, head: from + q.length }, effects: EditorView.scrollIntoView(from, { y: "center" }) });
    }
    return () => {
      highlights?.delete("marq-find");
      highlights?.delete("marq-find-current");
    };
  }, [current, found, q, mode]);

  const step = (d: number) => setHit((h) => h + d);
  const closeFind = () => {
    setFind(null);
    if (mode !== "preview") ref.current?.view?.focus();
  };

  /** Lines of a preview selection, from the source lines on the rendered blocks. */
  // ⌘E (note.toggleEdit) on this note's tab: preview → edit at the first line in view, edit or split → preview.
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== path) return;
      if (mode !== "preview") return setMode("preview");
      const top = previewRef.current?.getBoundingClientRect().top ?? 0;
      const first = [...(previewRef.current?.querySelectorAll("[data-line]") ?? [])].find((el) => el.getBoundingClientRect().bottom > top);
      setMode("edit");
      if (first) setPendingJump(Number(first.getAttribute("data-line")));
    };
    window.addEventListener("marq:note-toggle", on);
    return () => window.removeEventListener("marq:note-toggle", on);
  }, [path, mode]);

  const previewLines = (): [number, number] | undefined => {
    const sel = window.getSelection();
    const line = (n: Node | null | undefined) => {
      const el = (n instanceof Element ? n : n?.parentElement)?.closest("[data-line]");
      return el ? Number(el.getAttribute("data-line")) + 1 : undefined;
    };
    const a = line(sel?.anchorNode);
    const b = line(sel?.focusNode);
    return a && b ? [Math.min(a, b), Math.max(a, b)] : undefined;
  };

  // The Ask dialog: a section (line) or a selection, with run options shown for ⌥.
  const [ask, setAsk] = useState<{ line: number; options: boolean; excerpt?: AskOptions["excerpt"] } | null>(null);
  const askAt = (line: number, withOptions = false) => !plain && setAsk({ line, options: withOptions });
  const runAsk = async (line: number, options: AskOptions) => {
    if (dirty) await save();
    const started = await api.runFromNote(vault, path, line, options);
    loaded(started.content);
    const first = options.excerpt?.text.trim().split("\n")[0] ?? started.content.split("\n")[line];
    onOpenSession(started.session_id, first?.replace(/^[#\-*\s]+/, "").slice(0, 60) || "会话");
  };

  // Comments: written into the note under the text they are about; one with @marq goes to an agent at once.
  const [commenting, setCommenting] = useState<{ line: number; about?: string } | null>(null);
  const comments = useMemo(() => (plain || text === null ? [] : findComments(text)), [plain, text]);
  const unsent = comments.filter((c) => !c.sent);
  /** Saves `next` (with the comments at `lines` marked as sent), then asks a session about `lines` of it. */
  const askAboutComments = async (current: string, lines: number[], excerpt: [number, number], instruction: string, fresh = false) => {
    const all = current.split("\n");
    const marked = markSent(current, lines);
    await writeText(marked);
    loaded(marked);
    const about = all.slice(excerpt[0], excerpt[1] + 1).join("\n");
    try {
      // Comments go on in one session rather than a new one each time: the session that wrote the
      // document or the one this note's earlier comments started, whichever is newer. A session
      // whose context is filling up is left alone, and so is any session when a new one is asked for.
      const key = `marq.commentSession:${path}`;
      const known = [writers[0]?.id, localStorage.getItem(key)];
      const target = fresh ? undefined : (await api.listSessions(vault))
        .filter((s) => known.includes(s.id))
        .sort((a, b) => b.started.localeCompare(a.started))[0];
      if (target && (target.context ?? 0) < COMMENT_SESSION_FULL) {
        const range = `${excerpt[0] + 1}-${excerpt[1] + 1}`;
        const sent = await api.sendMessage(vault, target.id,
          `以下是我的笔记 \`${rel}\` 的第 ${range} 行。\n\n<note path="${rel}" lines="${range}">\n${about.trim()}\n</note>\n\n我的请求：${instruction}`,
        ).then(() => true, () => false);
        if (sent) return onOpenSession(target.id, target.title);
      }
      const started = await api.runFromNote(vault, path, excerpt[0], {
        intent: "do", instruction, excerpt: { text: about, from: excerpt[0], to: excerpt[1] },
      });
      loaded(started.content);
      localStorage.setItem(key, started.session_id);
      const first = all[lines[0]].replace(/^<!-- comment( \(sent\))?: /, "").replace(/ -->$/, "");
      onOpenSession(started.session_id, first.slice(0, 60) || "评论");
    } catch (e) {
      // Not sent after all: the comments are open again.
      await writeText(current).catch(() => {});
      loaded(current);
      throw e;
    }
  };
  const runComment = async (line: number, fresh = false) => {
    if (dirty) await save();
    const current = (await readText().catch(() => textRef.current)) ?? "";
    const c = findComments(current).find((x) => x.line === line);
    if (!c) return;
    const lines = current.split("\n");
    await askAboutComments(current, [line], subjectOf(lines, line), commentRequest(c.text), fresh);
  };
  const runAllComments = async (fresh = false) => {
    if (dirty) await save();
    const current = (await readText().catch(() => textRef.current)) ?? "";
    const open = findComments(current).filter((c) => !c.sent);
    if (!open.length) return;
    const n = current.split("\n").length;
    await askAboutComments(current, open.map((c) => c.line), [0, n - 1], ALL_COMMENTS_REQUEST, fresh);
  };
  const addNewComment = async (line: number, comment: string) => {
    const base = (dirty ? textRef.current : await readText().catch(() => textRef.current)) ?? "";
    const added = addComment(base, line, comment);
    await writeText(added.text);
    loaded(added.text);
    if (hasMention(comment)) await runComment(added.line);
  };
  const deleteComment = async (line: number) => {
    if (textRef.current === null) return;
    const next = removeComment(textRef.current, line);
    await writeText(next);
    loaded(next);
  };

  // Handlers that keep their identity, so the memoized preview renders again only when the text or sessions change.
  const onEditorChange = useCallback((v: string) => {
    setText(v);
    setDirty(true);
  }, []);
  const onEditorUpdate = useCallback((u: ViewUpdate) => {
    if (u.selectionSet) setHasSelection(!u.state.selection.main.empty);
  }, []);
  const latest = useRef({ askAt, setPendingJump, onOpenFile, onOpenSession, loaded, setCommenting, runComment, deleteComment, setError });
  useLayoutEffect(() => {
    latest.current = { askAt, setPendingJump, onOpenFile, onOpenSession, loaded, setCommenting, runComment, deleteComment, setError };
  });
  const previewHandlers = useMemo(() => ({
    onRunAt: (line: number, withOptions?: boolean) => latest.current.askAt(line, withOptions),
    onEditAt: (line: number) => latest.current.setPendingJump(line),
    onCommentAt: (line: number) => latest.current.setCommenting({ line }),
    onRunComment: (line: number, fresh?: boolean) => latest.current.runComment(line, fresh).catch((e) => latest.current.setError(`无法发送评论。${e}`)),
    onDeleteComment: (line: number) => latest.current.deleteComment(line).catch((e) => latest.current.setError(`无法删除评论。${e}`)),
    onOpenFile: (p: string) => latest.current.onOpenFile(p),
    onOpenSession: (id: string, title: string) => latest.current.onOpenSession(id, title),
    onPinned: (t: string) => latest.current.loaded(t),
  }), []);

  if (text === null) return <div className="pane-msg">{error ? `无法打开文件。${error}` : "正在加载…"}</div>;
  if (previewText === null) return null;

  /** Normal → wide → full width, saved to config.toml. */
  const nextWidth = () => {
    const i = CONTENT_WIDTHS.findIndex((w) => w.value === width);
    const next = CONTENT_WIDTHS[(i + 1) % CONTENT_WIDTHS.length].value;
    const s = getSettings();
    setSettings({ ...s, appearance: { ...s.appearance, content_width: next } });
    api.writeConfig({ "appearance.content_width": next === "wide" ? null : next }).catch((e) => setError(`无法保存内容宽度。${e}`));
  };

  const crumbs = parents ? rel.split("/").slice(-1) : external ? path.split("/").filter(Boolean).slice(-3) : rel.split("/");

  return (
    <div className="note">
      <div className="toolbar">
        <span className="crumbs">
          {parents?.map((p, i) => <a key={`p${i}`} className="crumb link" onClick={p.onClick}>{p.label}</a>)}
          {crumbs.map((c, i) => (i === crumbs.length - 1
            ? (
              <span key={i} className="crumb last" title="点击复制标题"
                // A click copies; a drag still selects, so part of it can be copied too.
                onClick={() => { if (!window.getSelection()?.toString()) copyTitle(); }}>
                {c}{titleCopied && <Check size={12} className="crumb-copied" />}
              </span>
            )
            : <span key={i} className="crumb">{c}</span>))}
          {dirty && <span className="dirty" title={autosave && !conflicted ? "即将自动保存" : "有未保存的更改"} />}
        </span>
        {!plain && <div className="segmented">
          <button className={mode === "edit" ? "on" : ""} onClick={() => setMode("edit")} title="编辑笔记"><PenLine size={14} /></button>
          <button className={mode === "split" ? "on" : ""} onClick={() => setMode("split")} title="分屏显示编辑和预览"><Columns2 size={14} /></button>
          <button className={mode === "preview" ? "on" : ""} onClick={() => setMode("preview")} title="预览"><Eye size={14} /></button>
        </div>}
        <button className="icon" onClick={save} disabled={!dirty} title="保存（Ctrl+S）"><Save size={14} /></button>
        {mode !== "preview" && (
          <button className="icon" onClick={sendEditorSelection} disabled={!hasSelection} title="将选中的内容发送到会话（Ctrl+Shift+Enter）">
            <Send size={14} />
          </button>
        )}
        {!plain && <button className="icon" onClick={(e) => copy(e.altKey)}
          title="复制 Markdown 正文。按住 Alt 点击可复制整个文件及其元数据。">
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>}
        <button className="icon" onClick={nextWidth}
          title={`内容宽度为${CONTENT_WIDTHS.find((w) => w.value === width)?.label ?? "默认值"}。点击切换，也可在设置中更改。`}>
          <MoveHorizontal size={14} />
        </button>
        {writers.length > 0 && (
          <button onClick={() => onOpenSession(writers[0].id, writers[0].title)}
            title={`打开撰写此文档的会话「${writers[0].title}」${writers.length > 1 ? `\n共有 ${writers.length} 个会话参与撰写，可在侧栏查看` : ""}\n按住 Alt 点击可在文档旁打开`}>
            <MessageSquare size={14} /> 会话
          </button>
        )}
        {!plain && <button className={`icon ${showLinks ? "on" : ""}`} onClick={() => setShowLinks(!showLinks)} title="会话和链接侧栏">
          <PanelRight size={14} />
        </button>}
        {flow.spec && (
          <button onClick={breakDown} title="把 `## Tasks` 下的未完成事项添加到看板，并将卡片链接到此规格说明">
            <KanbanSquare size={14} /> 拆解任务
          </button>
        )}
        {!plain && mode !== "preview" && (
          <button className="icon" onClick={() => setCommenting({ line: cursorLine() })} title="评论光标处的文字，输入 @marq 可立即询问智能体">
            <MessageSquarePlus size={14} />
          </button>
        )}
        {unsent.length > 0 && (
          <button onClick={(e) => runAllComments(e.altKey).catch((err) => setError(`无法发送评论。${err}`))}
            title={"让智能体处理这篇笔记中尚未发送的评论\n按住 Alt 点击可新建会话"}>
            <MessageSquarePlus size={14} /> 询问 Marq（{unsent.length}）
          </button>
        )}
        {!plain && <button
          className="primary"
          onClick={(e) => askAt(mode === "preview" ? 0 : cursorLine(), e.altKey)}
          title={flow.phase
            ? `在新会话中开始「${flow.phase}」阶段（${flow.phases.indexOf(flow.phase) + 1}/${flow.phases.length}）`
            : "若当前笔记是请求，则发送整篇笔记。其他笔记发送光标所在的章节。"}
        >
          <Sparkles size={14} /> {flow.phase ? `开始 ${flow.phase}` : "询问"}
        </button>}
      </div>
      {find !== null && (
        <div className="find-bar">
          <Search size={13} className="muted" />
          <input ref={findRef} autoFocus value={find} placeholder="在当前笔记中查找" spellCheck={false}
            onChange={(e) => { setFind(e.target.value); setHit(0); }}
            onKeyDown={(e) => {
              if (composing(e)) return;
              if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
              if (e.key === "Escape") closeFind();
            }} />
          <span className="muted small">{q ? (found ? `${current + 1}/${found}` : "没有匹配项") : ""}</span>
          <button className="icon" onClick={() => step(-1)} disabled={!found} title="上一个（Shift+Enter）"><ChevronUp size={13} /></button>
          <button className="icon" onClick={() => step(1)} disabled={!found} title="下一个（Enter）"><ChevronDown size={13} /></button>
          <button className="icon" onClick={closeFind} title="关闭（Esc）"><X size={13} /></button>
        </div>
      )}
      {error && (
        <div className="banner error" onClick={() => setError(null)}>
          <AlertCircle size={14} /> {error}
        </div>
      )}
      <div className={`note-body mode-${mode}`}>
        <div className="note-split" ref={splitRef}>
        {mode !== "preview" && (
          <div className="editor-wrap" style={mode === "split" ? { flex: `0 0 ${split.size / 10}%` } : undefined}>
            <CodeMirror
              ref={ref}
              value={text}
              height="100%"
              className="editor"
              theme={editorTheme}
              basicSetup={BASIC_SETUP}
              extensions={plain ? plainExtensions : vimOn ? VIM_EXTENSIONS : EXTENSIONS}
              onUpdate={onEditorUpdate}
              onChange={onEditorChange}
              onKeyDown={(e) => {
                const mod = e.metaKey || e.ctrlKey;
                if (mod && e.key === "s") {
                  e.preventDefault();
                  save();
                } else if (mod && e.shiftKey && e.key === "Enter") {
                  e.preventDefault();
                  sendEditorSelection();
                } else if (mod && e.key === "Enter") {
                  e.preventDefault();
                  askAt(cursorLine(), e.altKey);
                }
              }}
            />
          </div>
        )}
        {mode === "split" && (
          <Resizer axis="x" sign={1} pane={split} scale={() => (splitRef.current?.clientWidth ?? 1000) / 1000} />
        )}
        {mode !== "edit" && (
          <div className="preview-wrap" ref={previewRef}>
            <SelectionPopover container={previewRef}
              onSend={(text) => onSendExcerpt({ text, source: rel, lines: previewLines() })}
              toSession={writers[0] && { title: writers[0].title, onSend: (text) => onSendExcerpt({ text, source: rel, lines: previewLines(), target: writers[0].id }) }}
              onComment={plain ? undefined : (text) => {
                const l = previewLines();
                setCommenting({ line: l ? l[1] - 1 : 0, about: text });
              }}
              onAsk={(text) => {
                const l = previewLines();
                setAsk({ line: l?.[0] ?? 0, options: false, excerpt: l ? { text, from: l[0], to: l[1] } : undefined });
              }} />
            <Outline container={previewRef} text={previewText} />
            <Preview vault={vault} path={path} text={previewText} sessions={sessions} {...previewHandlers} />
          </div>
        )}
        </div>
        {showLinks && !plain && <Resizer axis="x" sign={-1} pane={linksWidth} />}
        {showLinks && !plain && (
          <aside className="links" style={{ width: linksWidth.size }}>
            {writers.length > 0 && <h4>撰写会话</h4>}
            {writers.map((s) => (
              <a key={s.id} className="session-card" onClick={() => onOpenSession(s.id, s.title)}>
                <div className="session-card-title"><span className={`dot ${s.status}`} /> {s.title}</div>
                <div className="muted small">{s.started.slice(0, 16).replace("T", " ")} · {sessionStatusLabel(s.status)}</div>
              </a>
            ))}
            {workspaceSessions && <WorkspacePanel path={path} sessions={workspaceSessions} topic={topic ?? undefined} onOpenSession={onOpenSession} onOpenFile={onOpenFile} />}
            {!workspaceSessions && <h4>会话</h4>}
            {!workspaceSessions && sessions.length === 0 && (
              <p className="muted small">将鼠标移到预览中的标题上，点击「询问」即可开始会话。</p>
            )}
            {sessions.map((s) => (
              <a key={s.id} className="session-card" onClick={() => onOpenSession(s.id, s.title)}>
                <div className="session-card-title"><span className={`dot ${s.status}`} /> {s.title}</div>
                <div className="muted small">{s.started.slice(0, 16).replace("T", " ")} · {sessionStatusLabel(s.status)}</div>
              </a>
            ))}
            <NoteLinksPanel vault={vault} path={path} onOpenFile={onOpenFile} />
          </aside>
        )}
      </div>
      {commenting && (
        <CommentDialog about={commenting.about} onClose={() => setCommenting(null)}
          onAdd={(c) => addNewComment(commenting.line, c)} />
      )}
      {ask && text !== null && (
        <AskDialog vault={vault} note={text} excerpt={ask.excerpt} showOptions={ask.options}
          onClose={() => setAsk(null)} onRun={(o) => runAsk(ask.line, o)} />
      )}
    </div>
  );
}
