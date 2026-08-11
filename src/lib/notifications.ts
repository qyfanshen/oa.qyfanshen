/**
 * 通知中心
 * - 接收方以 users.id 为准
 * - type: approval_pending | approval_approved | approval_rejected | leave | expense | seal | document | announcement | system
 *
 * 通知规则（业务层调用）：
 *   1. 请假/报销/用章申请提交 → 通知员工所属部门上级 + 管理层
 *      （即审批流 steps 中所有 approverId 对应的用户）
 *   2. 文档上传：
 *      - 私密文档（指定 viewers）→ 仅通知 viewers 对应用户
 *      - 公开文档（visibility = 'all'）→ 通知所有 active 用户
 *   3. 公告发布 → 通知所有 active 用户
 */
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import { getDb } from "@/lib/db";

export const NOTIFICATION_TYPE = {
  approval_pending: "approval_pending",
  approval_approved: "approval_approved",
  approval_rejected: "approval_rejected",
  leave: "leave",
  expense: "expense",
  seal: "seal",
  document: "document",
  announcement: "announcement",
  system: "system",
} as const;

export type NotificationType = keyof typeof NOTIFICATION_TYPE;

export interface CreateNotificationInput {
  recipientId: number;
  type: NotificationType | string;
  title: string;
  content?: string;
  relatedUrl?: string;
  relatedId?: string;
}

export async function createNotification(input: CreateNotificationInput): Promise<void> {
  if (!input.recipientId || !input.title) return;
  try {
    await getDb().execute<ResultSetHeader>(
      "INSERT INTO notifications (recipient_id, type, title, content, related_url, related_id) VALUES (?, ?, ?, ?, ?, ?)",
      [
        input.recipientId,
        input.type,
        input.title.slice(0, 255),
        input.content ?? null,
        input.relatedUrl ?? null,
        input.relatedId ?? null,
      ]
    );
  } catch (error) {
    // 通知失败不影响主流程
    console.error("[notifications] create failed:", error);
  }
}

/**
 * 批量给多个用户发通知
 */
export async function createNotificationBatch(
  recipientIds: (number | undefined | null)[],
  payload: Omit<CreateNotificationInput, "recipientId">
): Promise<void> {
  const valid = Array.from(
    new Set(
      recipientIds.filter((x): x is number => Number.isInteger(x) && (x as number) > 0)
    )
  );
  if (valid.length === 0) return;
  const placeholders = valid.map(() => "(?, ?, ?, ?, ?, ?)").join(", ");
  const values: (number | string | null)[] = [];
  for (const id of valid) {
    values.push(
      id,
      payload.type,
      payload.title.slice(0, 255),
      payload.content ?? null,
      payload.relatedUrl ?? null,
      payload.relatedId ?? null
    );
  }
  try {
    await getDb().query(
      `INSERT INTO notifications (recipient_id, type, title, content, related_url, related_id) VALUES ${placeholders}`,
      values
    );
  } catch (error) {
    console.error("[notifications] batch create failed:", error);
  }
}

/**
 * 根据 employees.id 列表查出对应 user.id（用于按员工/部门发通知）
 */
export async function resolveUserIdsByEmployeeIds(
  employeeIds: string[]
): Promise<number[]> {
  if (employeeIds.length === 0) return [];
  const placeholders = employeeIds.map(() => "?").join(",");
  const [rows] = await getDb().query<RowDataPacket[]>(
    `SELECT account_user_id AS userId FROM employees WHERE id IN (${placeholders}) AND account_user_id IS NOT NULL`,
    employeeIds
  );
  return rows.map((r) => r.userId as number).filter((x) => Number.isInteger(x));
}

/**
 * 获取所有 active 用户的 user.id（用于全员通知：公开文档、公告发布）
 * - 同时校验 employees.status='active' 和 users.status='active'
 * - 排除 account_user_id 为空的非账号员工
 */
export async function getAllActiveUserIds(excludeUserId?: number): Promise<number[]> {
  const [rows] = await getDb().query<RowDataPacket[]>(
    `SELECT DISTINCT e.account_user_id AS userId
     FROM employees e
     JOIN users u ON u.id = e.account_user_id
     WHERE e.status = 'active' AND u.status = 'active' AND e.account_user_id IS NOT NULL`
  );
  const ids = rows
    .map((r) => r.userId as number)
    .filter((x): x is number => Number.isInteger(x) && x > 0);
  const unique = Array.from(new Set(ids));
  return excludeUserId ? unique.filter((id) => id !== excludeUserId) : unique;
}

/**
 * 通知整个审批流中的所有审批人（部门上级 + 管理层）。
 * 用于请假/报销/用章申请提交时一次性提醒所有相关审批人。
 *
 * @param steps 审批流步骤列表（buildLeaveSteps / buildExpenseSteps / buildSealSteps 的返回值）
 * @param payload 通知内容（不含 recipientId）
 * @param excludeEmployeeId 申请人 employeeId，避免通知到申请人自己
 */
export async function notifyApprovalApprovers(
  steps: { approverId?: string; approverName?: string }[],
  payload: { type: string; title: string; content?: string; relatedUrl?: string; relatedId?: string },
  excludeEmployeeId?: string
): Promise<void> {
  const approverIds = steps
    .map((s) => s.approverId)
    .filter((id): id is string => typeof id === "string" && id.length > 0 && id !== excludeEmployeeId);
  if (approverIds.length === 0) return;
  const userIds = await resolveUserIdsByEmployeeIds(approverIds);
  if (userIds.length === 0) return;
  await createNotificationBatch(userIds, payload);
}
