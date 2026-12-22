# 随行智旅（Suixing Travel）

随行智旅是一款在本机运行的旅行规划工具。你可以安排每天的景点、交通和住宿，记录预算与预约，也可以用 AI 生成路线，随时调整行程。

## 下载与启动

**[下载随行智旅 Windows 版 1.2（约 31 MB）](https://github.com/jimeili66/suixing-travel/releases/download/windows-v1.2/suixing-travel-windows-x64.zip)**

适用于 Windows 10 / 11 64 位，已包含 Python 和运行依赖。GitHub 的 `Code → Download ZIP` 和 `Source code` 提供的是项目源码。

1. 右键 ZIP 选择「全部解压」，打开 `SuixingTravel` 文件夹，双击 `启动随行智旅.cmd`。
2. 看到「访问码 >」后，按需选择启动方式。有访问码就粘贴并按回车，输入时不会显示字符。看到「已启用联网配置」即可使用配置的 AI 和地图服务。**没有访问码，直接按回车**即可使用本地模式。
3. 保持启动窗口开启，等待浏览器自动打开。也可以在这台电脑上打开 [随行智旅首页](http://127.0.0.1:18081/index.html#home)。

## 开始规划

- **创建自己的行程**　点击「登录 / 注册」→「注册账户」，填写用户名、显示姓名和密码，再点「注册并登录」。已有账户可直接登录。
- **用 AI 规划**　在首页选择「AI 智能规划」，例如输入杭州，选择未来连续两天，点击「开始规划」。生成后，在「今日行程」切换日期查看安排，在「地图与天气」查看站点。联网功能取决于网络和服务额度。
- **先看示例**　点击「登录 / 注册」→「进入演示（行程所有者）」，无需注册即可查看杭州五日游，也能从「导出 / 路书」下载日历。

## 下次继续使用

在启动窗口按 `Ctrl+C` 退出。下次从同一文件夹启动，使用相同的浏览器和地址即可继续。访问码不会自动保存，启用联网配置时需要重新输入。请勿公开分享访问码。

若启动后仍是旧界面，请先退出正在运行的旧版。升级前备份旧目录里的 `data` 和 `uploads` 文件夹，再将它们复制到全新解压的目录中，保留原件。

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

## 外部服务配置

以下配置供从源码运行的开发者参考。可参照 `.env.example` 设置本地环境，修改后重启服务。请勿将个人密钥提交到公开仓库。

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
