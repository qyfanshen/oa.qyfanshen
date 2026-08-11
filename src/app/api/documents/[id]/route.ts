import { unlink } from "fs/promises";
import path from "path";
import { NextRequest, NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2";
import { getSessionFromRequest } from "@/lib/auth";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
const uploadDir = path.join(process.cwd(), "uploads");

/**
 * DELETE /api/documents/[id]
 * 权限：admin / superadmin / manager 可删除任意文档；上传者本人可删除自己的文档
 * 删除内容：document_viewers + documents + uploads/ 下的物理文件
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ message: "请先登录。" }, { status: 401 });

  const { id } = await params;
  if (!id) return NextResponse.json({ message: "参数错误。" }, { status: 400 });

  const [rows] = await getDb().execute<RowDataPacket[]>(
    "SELECT d.id, d.storage_key AS storageKey, e.id AS uploaderEmployeeId, e.account_user_id AS uploaderAccountId, d.name FROM documents d LEFT JOIN employees e ON e.id = d.uploader_id WHERE d.id = ? LIMIT 1",
    [id]
  );
  const doc = rows[0];
  if (!doc) return NextResponse.json({ message: "文档不存在。" }, { status: 404 });

  const isAdmin = session.role === "admin" || session.role === "superadmin" || session.role === "manager";
  const isOwner = doc.uploaderAccountId != null && Number(doc.uploaderAccountId) === session.id;
  if (!isAdmin && !isOwner) {
    return NextResponse.json({ message: "无权删除该文档（仅管理层或上传者本人可删）。" }, { status: 403 });
  }

  // 1. 删 document_viewers
  await getDb().execute("DELETE FROM document_viewers WHERE document_id = ?", [id]);
  // 2. 删 documents 行
  await getDb().execute("DELETE FROM documents WHERE id = ?", [id]);

  // 3. 物理文件（注意：storage_key 可能包含中文或特殊字符）
  if (doc.storageKey && !doc.storageKey.includes("..") && !doc.storageKey.includes("/") && !doc.storageKey.includes("\\")) {
    try {
      await unlink(path.join(uploadDir, doc.storageKey));
    } catch (e: any) {
      // 文件可能已被删，记录但不阻塞
      console.warn("[documents DELETE] unlink failed:", doc.storageKey, e?.message);
    }
  }

  return NextResponse.json({ ok: true, id, deletedName: doc.name });
}