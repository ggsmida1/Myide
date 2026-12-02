// The `ask` and `deny` rules of an environment note, matched against Bash commands.

export type Rules = { ask: string[]; deny: string[] };

export type Verdict = { decision: "ask" | "deny"; reason: string };

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Whether a command line is denied or needs the user's approval. A rule matches when the command
 * contains it, so `wrangler deploy` also catches `pnpm exec wrangler deploy --env prod` and a
 * command in the middle of `a && b`. Deny wins over ask. This is a safety net against slips: a command
 * built at run time (a variable, `sh -c`, a script that runs it) is not seen.
 */
export function checkRules(command: string, rules: Rules): Verdict | null {
  const c = squash(command);
  const hit = (list: string[]) => list.find((r) => squash(r) && c.includes(squash(r)));
  const denied = hit(rules.deny);
  if (denied) return { decision: "deny", reason: `项目的环境笔记禁止执行包含 "${denied}" 的命令。如确需执行，请询问用户是否愿意手动运行。` };
  const asked = hit(rules.ask);
  if (asked) return { decision: "ask", reason: `项目的环境笔记要求在执行包含 "${asked}" 的命令前取得批准。` };
  return null;
}
