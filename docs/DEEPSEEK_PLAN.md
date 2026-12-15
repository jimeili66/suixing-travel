# DeepSeek 天气与今日攻略

## 目标和边界

移除百度路线入口，保留高德地图。在今日时间轴增加 AI攻略，在现场天气增加 AI天气分析。两者共用一次显式触发的 DeepSeek 生成，展示总体攻略、逐站建议、天气建议和提醒。正式行程和锁定时间保持用户编辑，生成攻略不自动写入行程。

真实天气仍通过高德 Web 服务获取，DeepSeek 只解读已有资料；DEMO 和未知天气明确标注。模型不能提供替代的温度、费用、营业时间或自行调整时间字段。密钥仅在后端 .env 中读取，固定访问官方 HTTPS 地址。

## 接口约定

POST `/api/trips/{tripId}/days/{date}/ai-guide`，认证及 CSRF，JSON `{expectedVersion: number}`。

成功返回 data：`{provider:'DEEPSEEK',model,generatedAt,tripId,date,baseVersion,dataMode,notice,weather,weatherAdvice,summary,timeline:[{stopId,title,plannedStartAt,plannedEndAt,forecastEndAt,status,timeLocked,mustKeep,advice}],tips:[string],warnings:[string]}`。所有时间和节点名称由服务器绑定原行程，模型只能返回文本建议。天气对象沿用 conditions.weather。

真实生成验证发现模型会误读UTC截止时刻，因此发送给模型的时间统一转换为明确+08:00的Local字段，附有效当前时间与进行中剩余分钟。模型文本禁止重复具体钟点，服务端校验拒绝；timeline另外返回arrivalDeadline/arrivalBufferMinutes，界面和复制稿独立显示服务器事实“北京时间到达截止”。

错误：缺少 Key 503 DEEPSEEK_NOT_CONFIGURED；上游密钥、余额、限流、超时、无效输出分别给出中文错误，不回传上游内容/密钥；版本冲突409、跨账户404、未登录401。每用户每分钟最多4次生成。生成开始和结束均核对行程版本，生成不修改数据库。

配置：`DEEPSEEK_API_KEY=`，`DEEPSEEK_MODEL=deepseek-flash`。AMAP_WEBSERVICE_KEY 是天气所需的独立 Web 服务 Key。模型默认值依据2026-11-14官方模型文档，允许在本地配置其他可用模型。

## 执行与验证

1. 后端先编写失败测试：上下文隐私、原时间约束、未知/演示天气、错误响应、权限和版本。实现独立 deepseek.py 服务与 API；配置与能力说明同步。
2. 前端独立实现 AI攻略对话框、等待/错误/重试/复制、天气分析展示和逐站建议。避免渲染模型 HTML；切换行程/日期或版本变化后清理不适用结果；生成中的旧请求不能污染新页面。
3. 运行完整后端和前端测试，审阅新增代码；重新启动本项目8001服务，浏览器核验真实入口与未配置提示。没有真实 Key 时不宣称上游联调完成。

官方参考：https://api-docs.deepseek.com/api/create-chat-completion/ ，https://api-docs.deepseek.com/guides/json_mode/ ，https://api-docs.deepseek.com/quick_start/pricing/ 。
