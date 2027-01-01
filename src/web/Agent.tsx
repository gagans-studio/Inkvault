// Agent の画面。タスクに結び付けず、エージェントを選んで話す。
// 中身はタスクの agent 付箋と同じ部品（TaskChat）。会話の場所だけが違う（タスク番号 0）。
// 右上のリストのボタンで、過去の会話（タスクの agent 付箋で開いたものも含む、Inkvault 経由のすべて）を開いて続きを話せる
import { useState } from "react";
import { FREE_CHAT_ID } from "../shared/task-chat";
import { COL } from "./ui";
import { TaskChat, type ChatOpen } from "./TaskChat";

export function AgentPage() {
  // 履歴から開いた会話。開き直すたびに部品ごと作り直す（key）
  const [open, setOpen] = useState<ChatOpen | null>(null);
  const taskId = open?.taskId ?? FREE_CHAT_ID;
  return (
    <div className="h-full overflow-hidden">
      <div className={`${COL} flex h-full flex-col`}>
        <header className="flex flex-none items-center px-5 pb-1 pt-3">
          <h1 className="m-0 text-[22px] font-bold">Agent</h1>
        </header>
        <main className="min-h-0 flex-1 px-3 pb-3 pt-1">
          <TaskChat key={open ? `${open.taskId}:${open.agent}:${open.n}` : "free"} taskId={taskId} initial={open ?? undefined} onOpenHistory={setOpen} />
        </main>
      </div>
    </div>
  );
}
