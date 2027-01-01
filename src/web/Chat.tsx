// チャットの画面。タスクに結び付けず、エージェントを選んで話す。
// 中身はタスクの agent 付箋と同じ部品（TaskChat）。会話の場所だけが違う（タスク番号 0）
import { FREE_CHAT_ID } from "../shared/task-chat";
import { COL } from "./ui";
import { TaskChat } from "./TaskChat";

export function ChatPage() {
  return (
    <div className="h-full overflow-hidden">
      <div className={`${COL} flex h-full flex-col`}>
        <header className="flex flex-none items-center px-5 pb-1 pt-3">
          <h1 className="m-0 text-[22px] font-bold">チャット</h1>
        </header>
        <main className="min-h-0 flex-1 px-3 pb-3 pt-1">
          <TaskChat taskId={FREE_CHAT_ID} />
        </main>
      </div>
    </div>
  );
}
