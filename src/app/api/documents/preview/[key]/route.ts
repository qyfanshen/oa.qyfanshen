import { createReadStream, existsSync, mkdirSync, statSync } from "fs";
import { readFile } from "fs/promises";
import { exec } from "child_process";
import path from "path";
import { promisify } from "util";
import { createHash } from "crypto";
import { Readable } from "stream";
import { NextRequest, NextResponse } from "next/server";
import mammoth from "mammoth";
import * as XLSX from "xlsx";
import { getSessionFromRequest } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { canAccessDocument } from "@/lib/documentAccess";

const execAsync = promisify(exec);

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

const uploadDir = path.join(process.cwd(), "uploads");
const cacheDir = path.join(uploadDir, "cache");

// Office 文档扩展名
const OFFICE_EXTS = [
  "doc", "docx", "dot", "dotx", "docm",
  "xls", "xlsx", "xlt", "xltx", "xlsm",
  "ppt", "pptx", "pot", "potx", "pps", "ppsx", "pptm",
  "wps", "et", "dps", "wpt",
  "odt", "ods", "odp", "odb", "odf", "odg",
  "rtf", "mht", "mhtml",
];

// 支持原生预览的格式
const NATIVE_DOCX_EXTS = ["docx"];
const NATIVE_EXCEL_EXTS = ["xlsx", "xls"];
const NATIVE_TEXT_EXTS = ["txt", "md", "json", "csv", "xml", "html", "css", "js", "ts", "log", "yml", "yaml", "ini", "conf"];

// LibreOffice Docker
let resolvedContainer: string | null | undefined = undefined;

async function getContainerName(): Promise<string | null> {
  if (resolvedContainer !== undefined) return resolvedContainer;
  try {
    const { stdout } = await execAsync(
      `docker ps --filter "ancestor=lscr.io/linuxserver/libreoffice" --format "{{.Names}}" 2>nul || echo ""`,
      { timeout: 5000 }
    );
    const name = stdout.trim();
    if (name && !name.includes("Error")) {
      resolvedContainer = name;
      return name;
    }
  } catch {
    // ignore
  }
  resolvedContainer = null;
  return null;
}

function getCachePath(storageKey: string): string {
  const hash = createHash("md5").update(storageKey).digest("hex");
  return path.join(cacheDir, `${hash}.pdf`);
}

async function convertToPdf(srcFile: string, storageKey: string, container: string): Promise<string> {
  const ext = path.extname(storageKey);
  const containerSrc = `/tmp/lo-src-${Date.now()}${ext}`;
  const containerOutDir = "/tmp";
  const destPath = getCachePath(storageKey);

  try {
    await execAsync(`docker cp "${srcFile}" ${container}:${containerSrc}`, { timeout: 30000 });
    const convertCmd = `docker exec ${container} soffice --headless --norestore --nologo --nofirststartwizard --invisible --convert-to pdf --outdir ${containerOutDir} ${containerSrc}`;
    const { stdout, stderr } = await execAsync(convertCmd, { timeout: 60000, maxBuffer: 10 * 1024 * 1024 });
    if (stderr && !stderr.includes("Warning")) console.warn("[convert] stderr:", stderr);
    const actualPdfInContainer = containerSrc.replace(/\.[^.]+$/, ".pdf");
    await execAsync(`docker cp ${container}:${actualPdfInContainer} "${destPath}"`, { timeout: 30000 });
    return destPath;
  } finally {
    try {
      await execAsync(`docker exec ${container} rm -f ${containerSrc} ${containerSrc.replace(/\.[^.]+$/, ".pdf")} 2>/dev/null`);
    } catch { /* ignore */ }
  }
}

async function convertDocxToHtml(filePath: string, displayName: string): Promise<string> {
  const buffer = await readFile(filePath);
  const result = await mammoth.convertToHtml({ buffer });
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${displayName}</title>
    <style>
      body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:900px;margin:20px auto;padding:0 20px;color:#333;line-height:1.8}
      h1,h2,h3{color:#1e3a5f} table{border-collapse:collapse;width:100%} td,th{border:1px solid #ddd;padding:8px}
      img{max-width:100%} pre{background:#f5f5f5;padding:12px;border-radius:4px;overflow-x:auto}
    </style></head><body>${result.value}</body></html>`;
}

async function convertExcelToHtml(filePath: string, displayName: string): Promise<string> {
  const buffer = await readFile(filePath);
  const workbook = XLSX.read(buffer, { type: "buffer" });
  const sheetNames = workbook.SheetNames;
  let tablesHtml = "";

  for (const sheetName of sheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    const rows: any[][] = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: "" });
    
    if (rows.length === 0) {
      tablesHtml += `<div class="sheet"><h3>${sheetName}</h3><p class="empty">（空表）</p></div>`;
      continue;
    }

    const headerRow = rows[0];
    const dataRows = rows.slice(1);

    let html = '<table>';
    html += '<thead><tr>';
    for (const cell of headerRow) {
      html += `<th>${String(cell ?? "")}</th>`;
    }
    html += '</tr></thead>';

    html += '<tbody>';
    for (const row of dataRows) {
      html += '<tr>';
      for (let c = 0; c < headerRow.length; c++) {
        html += `<td>${String(row[c] ?? "")}</td>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table>';

    tablesHtml += `<div class="sheet"><h3>${sheetName}</h3>${html}</div>`;
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${displayName}</title>
    <style>
      body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;margin:0;padding:20px;background:#fff;color:#333}
      .sheet{margin-bottom:30px} h3{color:#1e3a5f;margin-bottom:10px;border-bottom:2px solid #1e3a5f;padding-bottom:6px}
      table{border-collapse:collapse;width:100%} td,th{border:1px solid #ccc;padding:6px 10px;font-size:13px}
      th{background:#f0f4f8;font-weight:600} tr:nth-child(even){background:#fafafa}
      .empty{color:#999;font-style:italic;padding:10px}
    </style></head><body>${tablesHtml}</body></html>`;
}

function renderDownloadPage(displayName: string, storageKey: string, message: string): string {
  const downloadUrl = `/api/documents/download/${encodeURIComponent(storageKey)}`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${displayName}</title>
    <style>
      body{display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
      .card{background:#fff;border-radius:16px;padding:48px;text-align:center;box-shadow:0 4px 24px rgba(0,0,0,0.08);max-width:420px}
      .icon{font-size:64px;margin-bottom:16px}
      h2{color:#1e3a5f;margin:0 0 12px;font-size:20px}
      p{color:#666;margin:0 0 24px;font-size:14px;line-height:1.6}
      a{display:inline-block;padding:12px 32px;background:#1e3a5f;color:#fff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:500}
      a:hover{background:#2a4a73}
    </style></head><body>
      <div class="card">
        <div class="icon">📄</div>
        <h2>${displayName}</h2>
        <p>${message}</p>
        <a href="${downloadUrl}" download="${displayName}">下载文件</a>
      </div>
    </body></html>`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ key: string }> }
) {
  const session = await getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ message: "请先登录后再预览。" }, { status: 401 });
  }

  const { key: rawKey } = await params;
  if (!rawKey) {
    return NextResponse.json({ message: "参数错误。" }, { status: 400 });
  }

  const storageKey = decodeURIComponent(rawKey);

  if (storageKey.includes("..") || storageKey.includes("/") || storageKey.includes("\\")) {
    return NextResponse.json({ message: "非法文件名。" }, { status: 400 });
  }

  const allowed = await canAccessDocument(storageKey, session.id, session.role);
  if (!allowed) {
    return NextResponse.json({ message: "无权访问此文档。" }, { status: 403 });
  }

  const ext = path.extname(storageKey).toLowerCase().replace(".", "");
  const filePath = path.join(uploadDir, storageKey);

  if (!existsSync(filePath)) {
    return NextResponse.json({ message: "文件不存在。" }, { status: 404 });
  }

  // 从数据库获取原始文件名
  const [rows] = await getDb().execute<any[]>(
    "SELECT name FROM documents WHERE storage_key = ? LIMIT 1",
    [storageKey]
  );
  const displayName = rows[0]?.name || storageKey;

  // 文本文件直接返回内容
  if (NATIVE_TEXT_EXTS.includes(ext)) {
    const text = (await readFile(filePath)).toString("utf-8");
    return new NextResponse(text, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-cache" },
    });
  }

  // 非 Office 文件（图片、PDF、视频、音频等）重定向到下载 API 内联展示
  if (!OFFICE_EXTS.includes(ext)) {
    const downloadUrl = `/api/documents/download/${encodeURIComponent(storageKey)}?inline=1`;
    return NextResponse.redirect(new URL(downloadUrl, request.url));
  }

  // Office 文档：优先尝试 LibreOffice，不可用时使用原生转换
  const container = await getContainerName();

  if (container) {
    // LibreOffice 可用，走 PDF 转换路径
    try {
      mkdirSync(cacheDir, { recursive: true });
      const cachePath = getCachePath(storageKey);
      let pdfPath = cachePath;
      if (!existsSync(cachePath)) {
        pdfPath = await convertToPdf(filePath, storageKey, container);
      }
      if (existsSync(pdfPath)) {
        const fileStat = statSync(pdfPath);
        const stream = createReadStream(pdfPath);
        const webStream = Readable.toWeb(stream) as ReadableStream;
        return new NextResponse(webStream, {
          status: 200,
          headers: {
            "Content-Type": "application/pdf",
            "Content-Length": String(fileStat.size),
            "Content-Disposition": `inline; filename="preview.pdf"`,
            "Cache-Control": "public, max-age=3600",
          },
        });
      }
    } catch (err: any) {
      console.warn("[preview] LibreOffice conversion failed, falling back:", err?.message);
    }
  }

  // ===== 原生降级转换 =====
  // .docx → mammoth → HTML
  if (NATIVE_DOCX_EXTS.includes(ext)) {
    try {
      const html = await convertDocxToHtml(filePath, displayName);
      return new NextResponse(html, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-cache" },
      });
    } catch (err: any) {
      const fallbackHtml = renderDownloadPage(displayName, storageKey, `Word 文档预览失败：${err?.message || "未知错误"}`);
      return new NextResponse(fallbackHtml, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
  }

  // .xlsx/.xls → xlsx → HTML
  if (NATIVE_EXCEL_EXTS.includes(ext)) {
    try {
      const html = await convertExcelToHtml(filePath, displayName);
      return new NextResponse(html, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-cache" },
      });
    } catch (err: any) {
      const fallbackHtml = renderDownloadPage(displayName, storageKey, `Excel 表格预览失败：${err?.message || "未知错误"}`);
      return new NextResponse(fallbackHtml, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }
  }

  // .pptx/.ppt 及其他 Office 格式 → 显示下载页面
  const fallbackHtml = renderDownloadPage(
    displayName,
    storageKey,
    ext === "pptx" || ext === "ppt"
      ? "PowerPoint 演示暂不支持在线预览，请下载后打开"
      : `此 .${ext} 格式暂不支持在线预览，请下载后用对应软件打开`
  );
  return new NextResponse(fallbackHtml, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
