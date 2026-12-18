# 随行智旅（Suixing Travel）

## Windows 免安装版

**[下载 Windows 10 / 11 x64 免安装包](https://github.com/jimeili66/suixing-travel/releases/download/windows-local-v1/suixing-travel-windows-x64.zip)**

完整解压后双击 `启动随行智旅.cmd`，保留启动窗口，浏览器会打开 [随行智旅首页](http://127.0.0.1:18081/index.html#home)。压缩包已附带 Python 和依赖。GitHub 的 “Code → Download ZIP” 仅下载源码。

注册本机账号或选择演示体验。未配置密钥时可以使用 10 个城市的内置路线、自选景点、行程管理、预算、住宿和预约提醒。DeepSeek 和高德联网功能需自行配置。详见 [Windows 使用说明](Windows使用说明.txt)。

基于 **FastAPI + SQLite + 原生 HTML/CSS/JS** 的个人旅行行程规划应用，开箱即用，无需前端构建步骤。

## 核心功能

- **多日行程规划**：支持账号登录/演示体验，创建 1–14 天本地/外地行程，自由增删、排序、记录各站进度与导出行程文字。
- **AI 逐站攻略与动态调整**：接入 DeepSeek 为空白日期生成具体景点与时间安排，或在延误、排队、降雨等突发情况下推演替代方案并对比采纳。
- **互动地图与路线预估**：集成高德地图，按游览顺序标注途经点、查询相邻站点交通耗时并规划分段路线。
- **实时天气与景点详情**：结合高德实时天气、百度百科与公开实景图库，自动呈现城市/景点封面、景点看点介绍与出行提醒。

## 从源码启动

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
$env:ALLOWED_ORIGINS = 'http://127.0.0.1:18081'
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
├── frontend/        # 静态页面、样式与原生 JS 模块
├── docs/            # 接口文档与地图配置说明
├── start.cmd        # Windows 一键启动脚本
├── Start-App.ps1    # PowerShell 启动脚本
└── .env.example     # 环境变量模板
```

## 运行测试

```powershell
.\.venv\Scripts\python.exe -m pytest backend/tests -q
node --test "frontend/js/*.test.mjs"
```

## 构建免安装包

使用 Windows x64 和 64 位 Python 3.13，在 Git 工作区运行 `python tools/build_windows.py ..\portable-build`，输出目录应尚未创建。脚本会下载并校验嵌入式 Python，安装应用依赖，并打包当前工作区已跟踪的应用代码。请勿分发运行过的解压目录，其中可能含个人数据。
