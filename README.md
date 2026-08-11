# 梵燊 OA 部署包（2026-08-11）

本部署包包含本次在本地修改的全部源码文件与数据库迁移脚本，用于发布到生产服务器（宝塔面板）。

## 包含的变更

| 模块 | 变更 | 涉及文件 |
|------|------|---------|
| 登录 | 移除 5次/15分钟 登录失败限速 | `src/app/api/auth/login/route.ts` |
| 聊天 | 消息删除改为**单向删除**（仅对自己隐藏，对方仍可见） | `src/lib/chat.ts`、`src/app/api/chat/messages/[id]/route.ts`、`src/app/api/chat/conversations/[id]/messages/route.ts`、`src/app/api/chat/conversations/route.ts` |
| 聊天 | 新增会话右键 **"清空聊天记录"**（单向，仅对自己隐藏） | `src/app/api/chat/conversations/[id]/clear/route.ts`（新增）、`src/lib/chat.ts` |
| 聊天 | 删除消息不再弹确认框，点击即删 | `src/app/chat/page.tsx` |
| 文档 | 新增 **管理层删除文档** 接口（admin/superadmin/manager 可删任意，上传者可删自己） | `src/app/api/documents/[id]/route.ts`（新增） |
| 文档 | 前端管理层显示"删除"按钮 | `src/app/documents/page.tsx` |

## 部署步骤

### 1. 备份（强烈建议）

```bash
# 在服务器项目根目录（如 /www/wwwroot/oa.qyfanshen.com）
cp -r src src.bak.$(date +%Y%m%d)
# 备份数据库（宝塔面板 → 数据库 → 备份）
```

### 2. 覆盖源码

将本包 `patch/` 目录下的所有文件按相同路径覆盖到项目根目录：

```
patch/src/app/api/auth/login/route.ts                    → src/app/api/auth/login/route.ts
patch/src/app/api/chat/conversations/route.ts            → src/app/api/chat/conversations/route.ts
patch/src/app/api/chat/conversations/[id]/messages/route.ts → src/app/api/chat/conversations/[id]/messages/route.ts
patch/src/app/api/chat/conversations/[id]/clear/route.ts → src/app/api/chat/conversations/[id]/clear/route.ts
patch/src/app/api/chat/messages/[id]/route.ts            → src/app/api/chat/messages/[id]/route.ts
patch/src/app/api/documents/[id]/route.ts                → src/app/api/documents/[id]/route.ts
patch/src/app/chat/page.tsx                              → src/app/chat/page.tsx
patch/src/app/documents/page.tsx                         → src/app/documents/page.tsx
patch/src/lib/chat.ts                                    → src/lib/chat.ts
```

或在服务器上直接执行：

```bash
cd /www/wwwroot/oa.qyfanshen.com
# 将 patch 目录上传到项目下后执行：
cp -r patch/src/* src/
```

### 3. 执行数据库迁移

宝塔面板 → 数据库 → 选择 `fanshen_oa` → 导入 `sql/001_chat_message_deletions.sql`
（或命令行：`mysql -u fanshen_oa_app -p fanshen_oa < 001_chat_message_deletions.sql`）

### 4. 重新构建并重启

```bash
cd /www/wwwroot/oa.qyfanshen.com
npm run build
# 通过宝塔 Node 项目重启，或：
pm2 reload ecosystem.config.cjs   # 若使用 PM2
```

> **注意**：必须重新 `npm run build`，生产模式运行的是构建产物，覆盖源码后不构建不生效。

### 5. 验证

- 登录页：连续错误登录 10 次不再出现"尝试次数过多"提示
- 聊天：右键消息删除 → 自己看不到、对方仍可见
- 聊天：右键会话 → "清空聊天记录" → 自己清空、对方仍可见
- 文档：用管理员账号打开文档管理 → 中栏头部出现红色"删除"按钮，可删任意文档
- 文档：私密文档，未指定人员访问下载/预览返回 403

## 回滚

```bash
# 还原源码
rm -rf src && mv src.bak.20260811 src
# 还原数据库（宝塔面板恢复备份）
# 重新构建
npm run build && 重启
```

## 附：本地开发环境已同步的配置（生产服务器不需要）

- `.env.local`：本地开发模式（APP_ENV=development / APP_URL=http://localhost:3000）
- `my.ini`：本地 MySQL 便携版路径修复
