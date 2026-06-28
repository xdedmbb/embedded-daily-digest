#!/usr/bin/env node
/**
 * 嵌入式日报 — 独立自动脚本
 * 读进度 → 调 DeepSeek API 生成 HTML → SMTP 发邮件 → 更新进度
 * 搭配 Windows Task Scheduler 每 30 分钟自动跑
 */
const https = require("https");
const fs = require("fs");
const path = require("path");

// ── 加载 .env ──────────────────────────────────────────────
function loadEnv(envFile) {
  if (!fs.existsSync(envFile)) return;
  const lines = fs.readFileSync(envFile, "utf-8").split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 0) continue;
    const key = t.slice(0, eq).trim();
    const val = t.slice(eq + 1).trim();
    if (!process.env[key]) process.env[key] = val;
  }
}
loadEnv(path.join(__dirname, ".env"));

// ── 配置 ──────────────────────────────────────────────────
const BASE_DIR = path.resolve(__dirname);
const PROGRESS_FILE = process.env.PROGRESS_FILE || path.join(BASE_DIR, "reading-progress.md");
const OUTPUT_DIR = process.env.OUTPUT_DIR || path.join(BASE_DIR, "outputs");
try { if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true }); } catch {}

// 三线书单（读完当前书自动切下一本）
const BOOK_LISTS = {
  A: [
    "FreeRTOS内核源码解析与移植实战详解",
    "STM32通信接口：UART、I2C、SPI与CAN从入门到精通",
    "Linux内核外设驱动核心技术剖析",
    "Bootloader原理与实战详解：Uboot核心技术剖析",
    "ARM Cortex-M内核核心技术剖析：寄存器、中断与启动流",
    "ThreadX在STM32H7上的原理与实战详解",
    "裸机编程与RTOS编程核心技术剖析",
    "乐鑫ESP32-C3 RISC-V开发：从物联网到AIoT快速上手",
    "USB Type-C与PD供电协议全面解析",
  ],
  B: [
    "嵌入式软件架构设计：模块化、低耦合与高内聚原理与实践",
    "硬件工程师电磁兼容（EMC）设计与测试实战指南",
    "Yocto嵌入式Linux构建从入门到精通",
    "四层板PCB Layout实战与阻抗控制深入浅出",
    "信号完整性与电源完整性原理与实战详解",
    "电路仿真与SPICE分析：LTspice从入门到精通",
    "电源管理IC应用：LDO与DCDC选型与PCB布局实战",
    "硬件工程师从入门到精通：电路设计到调试全流程",
  ],
  C: [
    "Zephyr OS开发基础教程：嵌入式Linux替代方案",
    "Zephyr OS蓝牙协议栈开发实战详解",
    "嵌入式AI部署：量化与剪枝技术实战从入门到精通",
    "嵌入式端YOLO目标检测部署项目实战",
    "语音增强与降噪技术实战",
    "ESP32物联网开发完整教程：从传感器到云平台",
  ],
};

function nextBook(line, currentBook) {
  const list = BOOK_LISTS[line];
  if (!list) return null;
  const idx = list.findIndex(b => currentBook.includes(b) || b.includes(currentBook));
  if (idx >= 0 && idx < list.length - 1) return list[idx + 1];
  return null; // last book, no next
}
const LOG_FILE = path.join(__dirname, "digest.log");

const API_KEY = process.env.ANTHROPIC_API_KEY || "";
const API_BASE = process.env.ANTHROPIC_BASE_URL || "https://api.deepseek.com/anthropic";
const API_MODEL = process.env.ANTHROPIC_MODEL || "deepseek-chat";

const SMTP = {
  host: process.env.SMTP_HOST || "smtp.qq.com",
  port: parseInt(process.env.SMTP_PORT) || 587,
  secure: false,
  user: process.env.SMTP_USER || "",
  pass: process.env.SMTP_PASS || "",
  from: process.env.SMTP_FROM || process.env.SMTP_USER || "",
  to: process.env.SMTP_TO || process.env.SMTP_USER || "",
};

// ── 日志 ──────────────────────────────────────────────────
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + "\n", "utf-8"); } catch {}
}

// ── 日期 ──────────────────────────────────────────────────
function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

// ── 读进度文件 ────────────────────────────────────────────
function readProgress() {
  const raw = fs.readFileSync(PROGRESS_FILE, "utf-8");
  const lastUpdate = (raw.match(/最后更新:\s*(\d{4}-\d{2}-\d{2})/) || [])[1] || "";
  const issueNum = parseInt((raw.match(/日报期数:\s*#(\d+)/) || [])[1] || "0");
  const lines = {};
  const patterns = {
    A: /##\s*🔴\s*A线[\s\S]*?当前书:\s*(.+?)\n[\s\S]*?当前章:\s*第(\d+)章[\s\S]*?下一批:\s*第(\d+)-(\d+)章[\s\S]*?进度:\s*(\d+)\/(\d+)/,
    B: /##\s*🔵\s*B线[\s\S]*?当前书:\s*(.+?)\n[\s\S]*?当前章:\s*第(\d+)章[\s\S]*?下一批:\s*第(\d+)-(\d+)章[\s\S]*?进度:\s*(\d+)\/(\d+)/,
    C: /##\s*🟢\s*C线[\s\S]*?当前书:\s*(.+?)\n[\s\S]*?当前章:\s*第(\d+)章[\s\S]*?下一批:\s*第(\d+)-(\d+)章[\s\S]*?进度:\s*(\d+)\/(\d+)/,
  };
  for (const [k, re] of Object.entries(patterns)) {
    const m = raw.match(re);
    if (m) {
      lines[k] = {
        book: m[1].trim(),
        current: parseInt(m[2]),
        nextStart: parseInt(m[3]),
        nextEnd: parseInt(m[4]),
        done: parseInt(m[5]),
        total: parseInt(m[6]),
      };
    }
  }
  return { lastUpdate, issueNum, lines };
}

// ── 构建 API Prompt ───────────────────────────────────────
function buildPrompt(progress) {
  const { lines } = progress;
  const aC = lines.A ? `${lines.A.nextStart}-${lines.A.nextEnd}` : "X-Y";
  const bC = lines.B ? `${lines.B.nextStart}-${lines.B.nextEnd}` : "X-Y";
  const cC = lines.C ? `${lines.C.nextStart}-${lines.C.nextEnd}` : "X-Y";
  const aB = lines.A ? lines.A.book : "";
  const bB = lines.B ? lines.B.book : "";
  const cB = lines.C ? lines.C.book : "";

  const today = todayStr();
  const issueNum = (() => {
    try { const r = readProgress(); return r.issueNum + 1; } catch { return "?"; }
  })();

  return `你是嵌入式系统专家。请生成一份技术日报。

【硬参数 - 禁止编造】
日报期数：第${issueNum}期
日期：${today}
年份：2026年

当前进度：
- A线：${aB} 第${aC}章（${lines.A ? lines.A.done : 0}/${lines.A ? lines.A.total : 30}）
- B线：${bB} 第${bC}章
- C线：${cB} 第${cC}章

每章要求：核心概念 + C代码示例 + 踩坑(yellow left border) + 避坑(blue left border)

【HTML模板 - 必须严格复制此结构，CSS一个字符不改，只替换内容和章节】
${(() => { try { return fs.readFileSync(path.join(VAULT,"feishu","outputs","daily-digest-04.html"),"utf-8"); } catch { return ""; } })()}

【重复一遍】CSS和HTML结构原封不动。只替换：标题中的期数/日期、各章节内容、进度条数值、明日预告。标题格式必须是 "📰 嵌入式日报 #${issueNum} · 三线并行"。输出纯HTML。`;
}

// ── 调用 API ──────────────────────────────────────────────
function callAPI(prompt) {
  const url = new URL(API_BASE);
  const basePath = url.pathname.replace(/\/$/, "");
  const isDeepSeekAnt = url.hostname.includes("deepseek") && basePath.includes("anthropic");
  const apiPath = isDeepSeekAnt
    ? `${basePath}/v1/messages`
    : (url.hostname.includes("anthropic") ? "/v1/messages" : "/v1/chat/completions");

  log(`API: ${url.hostname}${apiPath}`);

  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: API_MODEL,
      max_tokens: 12000,
      temperature: 0.7,
      messages: [{ role: "user", content: prompt }],
    });

    const req = https.request({
      hostname: url.hostname, port: 443, path: apiPath, method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${API_KEY}`,
        "anthropic-version": "2023-06-01",
      },
    }, (res) => {
      let data = "";
      res.on("data", (c) => data += c);
      res.on("end", () => {
        try {
          const json = JSON.parse(data);
          if (json.error) return reject(new Error(json.error.message || JSON.stringify(json.error)));
          // Anthropic format: content is an array of blocks
          if (Array.isArray(json.content)) {
            // DeepSeek v4 returns thinking block first, find text block
            for (const block of json.content) {
              if (block.type === "text" && block.text) return resolve(block.text);
            }
            // Fallback: use last block's text
            const last = json.content[json.content.length - 1];
            if (last && last.text) return resolve(last.text);
          }
          // OpenAI-compatible format
          if (json.choices && json.choices.length > 0 && json.choices[0].message) {
            return resolve(json.choices[0].message.content);
          }
          log("DEBUG response keys: " + Object.keys(json).join(", "));
          reject(new Error("Unknown format: " + data.slice(0, 300)));
        } catch (e) {
          reject(new Error("Parse fail: " + data.slice(0, 300)));
        }
      });
    });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// ── 发邮件 ────────────────────────────────────────────────
function sendEmail(html, subject) {
  let nodemailer;
  try { nodemailer = require("nodemailer"); } catch {
    throw new Error("nodemailer not installed. Run: npm install nodemailer");
  }
  const t = nodemailer.createTransport({
    host: SMTP.host, port: SMTP.port, secure: SMTP.secure,
    auth: { user: SMTP.user, pass: SMTP.pass },
  });
  return t.sendMail({ from: SMTP.from, to: SMTP.to, subject, html });
}

// ── 更新进度 ──────────────────────────────────────────────
function updateProgress(lines, newIssue) {
  const today = todayStr();

  function lineBlock(lineKey, label, line) {
    if (!line) return "";
    const newDone = line.nextEnd;  // completed up to this chapter
    const newNext = line.nextEnd + 1;  // next chapter to read
    const total = line.total;

    // Check if book is finished
    if (newDone >= total) {
      const nextBook = nextBook(lineKey, line.book);
      if (nextBook) {
        // Switch to next book
        return `## ${label}
当前书: ${nextBook}
当前章: 第1章（上一本已完成：${line.book} ${total}/${total}章）
下一批: 第1-3章
进度: 0/30`;
      } else {
        // All books finished for this line
        return `## ${label}
当前书: ${line.book}（已完成）
当前章: 已完成全部${total}章 ✅
下一批: -
进度: ${total}/${total}`;
      }
    }

    // Normal progress
    const nextEnd = Math.min(newNext + 2, total);
    return `## ${label}
当前书: ${line.book}
当前章: 第${newNext}章（已完成1-${newDone}章）
下一批: 第${newNext}-${nextEnd}章
进度: ${newDone}/${total}`;
  }

  const content = `# 日报阅读进度（三线并行）

${lineBlock("A", "🔴 A线（系统底层）", lines.A)}

${lineBlock("B", "🔵 B线（架构应用硬件）", lines.B)}

${lineBlock("C", "🟢 C线（Zephyr）", lines.C)}

---
最后更新: ${today}
日报期数: #${newIssue}
`;
  fs.writeFileSync(PROGRESS_FILE, content, "utf-8");
}

// ── 主流程 ──────────────────────────────────────────────────
async function main() {
  log("日报检查开始");

  if (!fs.existsSync(PROGRESS_FILE)) {
    log("ERROR: 进度文件不存在"); process.exit(1);
  }

  const progress = readProgress();

  if (progress.lastUpdate === todayStr()) {
    log(`已发送 (${todayStr()} #${progress.issueNum})，跳过`);
    return;
  }

  log(`最后更新 ${progress.lastUpdate}，生成今日日报...`);

  if (!API_KEY) {
    log("ERROR: API_KEY 未设置"); process.exit(1);
  }

  // 调 API
  const prompt = buildPrompt(progress);
  log("调用 API...");
  let html;
  try {
    html = await callAPI(prompt);
  } catch (e) {
    log("ERROR: API调用失败 " + e.message);
    process.exit(1);
  }

  // 提取 HTML
  const start = html.indexOf("<!DOCTYPE html>");
  const end = html.lastIndexOf("</html>");
  if (start >= 0 && end > start) html = html.slice(start, end + 7);

  // 保存
  const newIssue = progress.issueNum + 1;
  const fn = `daily-digest-${String(newIssue).padStart(2, "0")}.html`;
  const fp = path.join(OUTPUT_DIR, fn);
  fs.writeFileSync(fp, html, "utf-8");
  log(`已保存: ${fn}`);

  // 发邮件
  const { lines } = progress;
  const sA = lines.A ? lines.A.book.replace(/：.*/, "").slice(0, 12) : "A线";
  const sB = lines.B ? lines.B.book.replace(/：.*/, "").slice(0, 12) : "B线";
  const sC = lines.C ? lines.C.book.replace(/：.*/, "").slice(0, 12) : "C线";
  const cA = lines.A ? `${lines.A.nextStart}-${lines.A.nextEnd}` : "";
  const cB = lines.B ? `${lines.B.nextStart}-${lines.B.nextEnd}` : "";
  const cC = lines.C ? `${lines.C.nextStart}-${lines.C.nextEnd}` : "";
  const subject = `嵌入式日报｜${sA} ${cA}章 ｜${sB} ${cB}章 ｜${sC} ${cC}章`;
  try {
    const info = await sendEmail(html, subject);
    log(`邮件发送成功: ${info.messageId}`);
  } catch (e) {
    log("ERROR: 邮件发送失败 " + e.message);
  }

  // 更新进度
  updateProgress(progress.lines, newIssue);
  log(`完成 — #${newIssue}`);
}

main().catch((e) => {
  log("ERROR: " + e.message);
  process.exit(1);
});
