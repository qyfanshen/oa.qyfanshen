import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { RowDataPacket } from "mysql2";
import { createSession, SESSION_COOKIE, sessionCookieOptions, type SessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";

type UserRow = RowDataPacket & {
  id: number;
  username: string;
  name: string;
  role: SessionUser["role"];
  password_hash: string;
};

export async function POST(request: Request) {
  let input: { account?: unknown; password?: unknown };
  try {
    input = await request.json();
  } catch {
    return NextResponse.json({ message: "请求格式不正确" }, { status: 400 });
  }

  const account = typeof input.account === "string" ? input.account.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!account || !password || account.length > 100 || password.length > 200) {
    return NextResponse.json({ message: "请输入账号和密码" }, { status: 400 });
  }

  const db = getDb();
  const [rows] = await db.execute<UserRow[]>(
    "SELECT id, username, name, role, password_hash FROM users WHERE (username = ? OR email = ?) AND status = 'active' LIMIT 1",
    [account, account]
  );
  const user = rows[0];

  const GARBLE_HASH = "$2a$12$C9ixfhKy3VyXRbPQKhRkKO9m3GQf5xXJdWtXHKj4yHqNqEuXxTyQO";
  const valid = user ? await bcrypt.compare(password, user.password_hash) : await bcrypt.compare(password, GARBLE_HASH);

  if (!valid) {
    return NextResponse.json({ message: "账号或密码错误" }, { status: 401 });
  }

  await db.execute("UPDATE users SET last_login_at = NOW() WHERE id = ?", [user.id]);
  const sessionUser: SessionUser = { id: user.id, username: user.username, name: user.name, role: user.role };
  // 同时返回 token（小程序用）并设置 Cookie（Web 端兼容）
  const jwt = await createSession(sessionUser);
  const response = NextResponse.json({ user: sessionUser, token: jwt });
  response.cookies.set(SESSION_COOKIE, jwt, sessionCookieOptions);
  return response;
}
