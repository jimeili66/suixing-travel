# 随行智旅（Suixing Travel）

基于 **FastAPI + SQLite + 原生 HTML/CSS/JS** 的个人旅行行程规划应用，采用 iOS 26 Liquid Glass 视觉风格，开箱即用，无需前端构建步骤。

## 核心功能

- **多日行程规划**：支持账号登录/演示体验，创建 1–14 天本地/外地行程，自由增删、排序、记录各站进度与导出行程文字。
- **AI 逐站攻略与动态调整**：接入 DeepSeek 为空白日期生成具体景点与时间安排，或在延误、排队、降雨等突发情况下推演替代方案并对比采纳。
- **互动地图与路线预估**：集成高德地图，按游览顺序标注途经点、查询相邻站点交通耗时并规划分段路线。
- **实时天气与景点详情**：结合高德实时天气、百度百科与公开实景图库，自动呈现城市/景点封面、景点看点介绍与出行提醒。

## 快速启动

环境要求：**Python 3.11+**

### 方式一：一键启动（Windows）

双击根目录下的 `start.cmd`，或在 PowerShell 中运行：

```powershell
.\Start-App.ps1
```

启动后在浏览器访问：`http://127.0.0.1:18081/index.html`

> 如需指定其他端口，可运行 `.\Start-App.ps1 -Port 18082`。

### 方式二：手动安装运行

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --host 127.0.0.1 --port 18081
```

## 外部服务配置（可选）

将 `.env.example` 复制为 `.env` 并按需填写（切勿提交 `.env` 到仓库），修改后重启服务生效：

| 变量名 | 用途 |
| --- | --- |
| `DEEPSEEK_API_KEY` / `DEEPSEEK_MODEL` | AI 攻略生成、天气分析与景点介绍整理 |
| `AMAP_WEBSERVICE_KEY` | 高德实时天气、景点地理编码与交通路线耗时查询 |
| `AMAP_JS_KEY` / `AMAP_SECURITY_JS_CODE` | 页面内高德互动地图与路线弹窗（配置说明见 [docs/MAPS_SETUP.md](docs/MAPS_SETUP.md)） |
| `ADMIN_USER_IDS` | 可选，指定可访问 `/admin/users` 的管理员用户 ID（逗号分隔） |

## 项目结构

```text
suixing-travel/
├── backend/         # FastAPI 接口、SQLite/Alembic 数据层与自动化测试
├── frontend/        # 静态页面、iOS 26 Liquid Glass 样式与原生 JS 模块
├── docs/            # 接口文档与地图配置说明
├── start.cmd        # Windows 一键启动脚本
├── Start-App.ps1    # PowerShell 启动脚本
└── .env.example     # 环境变量模板
```

## 运行测试

```powershell
.\.venv\Scripts\python.exe -m pytest backend/tests -q
```
