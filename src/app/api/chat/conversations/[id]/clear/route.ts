import { NextRequest, NextResponse } from "next/server";
import type { ResultSetHeader } from "mysql2";
import { getSessionFromRequest } from "@/lib/auth";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";

/**
 * POST /api/chat/conversations/[id]/clear
 * 单向清空聊天记录：仅为当前用户在 chat_message_deletions 表中标记该会话的所有消息
 * 其他人仍可正常看到所有消息
 */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionFromRequest(_request);
  if (!session) return NextResponse.json({ message: "请先登录" }, { status: 401 });

  const { id: conversationId } = await params;
  if (!conversationId) return NextResponse.json({ message: "参数错误" }, { status: 400 });

  // 校验：必须是会话成员
  const [memberRows] = await getDb().execute<any[]>(
    "SELECT 1 FROM chat_conversation_members WHERE conversation_id = ? AND user_id = ? LIMIT 1",
    [conversationId, session.id]
  );
  if (memberRows.length === 0) {
    return NextResponse.json({ message: "无权操作" }, { status: 403 });
  }

  // 把该会话所有消息批量插入 chat_message_deletions（单条 INSERT 多行，避免 N 次 round-trip）
  const [result] = await getDb().execute<ResultSetHeader>(
    `INSERT IGNORE INTO chat_message_deletions (user_id, message_id)
     SELECT ?, id FROM chat_messages WHERE conversation_id = ?`,
    [session.id, conversationId]
  );

  // 同时把 last_read_at 推到当前时间，避免清空后又被算成"未读"
  await getDb().execute(
    "UPDATE chat_conversation_members SET last_read_at = NOW() WHERE conversation_id = ? AND user_id = ?",
    [conversationId, session.id]
  );

  return NextResponse.json({ ok: true, conversationId, hiddenCount: result.affectedRows });
}