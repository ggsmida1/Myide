import { Loader2 } from "lucide-react";
import type { Verification } from "./api";

const LABEL: Record<Verification, string> = { pass: "已通过", fail: "未通过", running: "检查中", none: "未验证" };

/** The state of a session's checks: PASS, FAIL, a running state, or Unverified when none ran. */
export function VerifyBadge({ state }: { state?: Verification }) {
  const s = state ?? "none";
  return (
    <span className={`verify-badge ${s}`} title={s === "running" ? "正在运行检查" : s === "none" ? "尚未运行检查" : s === "pass" ? "检查通过" : "检查未通过"}>
      {s === "running" && <Loader2 size={10} className="spin" />}{LABEL[s]}
    </span>
  );
}
