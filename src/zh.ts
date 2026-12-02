function labelFor(labels: Record<string, string>, value: string): string {
  return Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : value;
}

const sessionStatuses = {
  pending: "待处理", queued: "排队中", running: "运行中", waiting: "等待处理",
  done: "已完成", error: "出错", failed: "失败", interrupted: "已中断",
  stopped: "已停止", cancelled: "已取消", dismissed: "已忽略", idle: "空闲",
};

const noteKinds = {
  note: "笔记", request: "请求", spec: "规格说明", knowledge: "知识笔记", workspace: "工作区",
  topic: "主题", doc: "文档", scratch: "随手记", board: "看板", playbook: "流程模板",
  session: "会话", query: "查询", schedule: "计划任务", loop: "看板循环", glossary: "术语表",
  file: "文件", review: "审阅报告", environment: "项目环境",
};

const noteStatuses = {
  todo: "待办", draft: "草稿", running: "进行中", doing: "进行中", pending: "待处理",
  review: "待审阅", reviewed: "已审阅", done: "已完成", dropped: "已放弃",
  open: "待处理", closed: "已关闭", archived: "已归档",
};

const efforts = { minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高" };

export const sessionStatusLabel = (value: string) => labelFor(sessionStatuses, value);
export const noteKindLabel = (value: string) => labelFor(noteKinds, value);
export const noteStatusLabel = (value: string) => labelFor(noteStatuses, value);
export const effortLabel = (value: string) => labelFor(efforts, value);
