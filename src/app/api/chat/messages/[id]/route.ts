import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/auth";
import { getMessageForAction, deleteMessageForUser } from "@/lib/chat";

export const runtime = "nodejs";

// DELETE /api/chat/messages/[id]  单向删除消息（仅对自己隐藏，不影响他人）
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionFromRequest(_request);
  if (!session) return NextResponse.json({ message: "请先登录" }, { status: 401 });

  const { id } = await params;
  const msg = await getMessageForAction(id);
  if (!msg) return NextResponse.json({ message: "消息不存在" }, { status: 404 });

  // 权限：仅发送者本人或 superadmin/admin
  let isAdmin = session.role === "admin" || session.role === "superadmin";
  if (!isAdmin && msg.senderId !== session.id) {
    return NextResponse.json({ message: "无权删除此消息" }, { status: 403 });
  }

  const ok = await deleteMessageForUser(id, session.id);
  // 不广播 WS：其他人仍可见原始消息（单向删除语义）
  return NextResponse.json({ ok: true, messageId: id, alreadyDeleted: !ok });
}