# Embedded Daily Digest

自动生成嵌入式技术日报并邮件推送的独立脚本。

## 功能

- 读取三线阅读进度文件
- 调用 DeepSeek/Claude API 生成深色手机友好 HTML 日报
- 通过 QQ 邮箱 SMTP 自动发送
- 自动更新阅读进度（含多本书自动切换）
- Windows Task Scheduler 每 30 分钟定时检查

## 架构

```
Windows Task Scheduler (每30min)
  → daily-digest.js
    → 读 reading-progress.md
    → 今天已发？→ 跳过
    → 今天未发
      → 调 AI API 生成 HTML
      → 保存到 outputs/
      → QQ邮箱 SMTP 发送
      → 更新进度
```

## 快速开始

```bash
# 1. 安装依赖
npm install

# 2. 配置环境变量
cp env.template .env
# 编辑 .env 填入 API Key

# 3. 测试
node daily-digest.js

# 4. 安装 Windows 定时任务（管理员 PowerShell）
powershell -ExecutionPolicy Bypass -File install-scheduler.ps1
```

## 文件说明

| 文件 | 作用 |
|------|------|
| `daily-digest.js` | 主脚本 |
| `env.template` | 环境变量模板 |
| `install-scheduler.ps1` | 安装 Windows 定时任务 |
| `reading-progress.md` | 三线阅读进度示例 |

## 进度文件格式

```markdown
## 🔴 A线（系统底层）
当前书: FreeRTOS内核源码解析与移植实战详解
当前章: 第22章（已完成1-21章）
下一批: 第22-24章
进度: 21/30
```

## 踩坑记录

详见 [踩坑总结](https://github.com/your/repo/wiki)

## License

MIT
