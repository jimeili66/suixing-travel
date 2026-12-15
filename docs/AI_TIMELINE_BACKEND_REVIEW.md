# AI 时间轴后端只读审查

日期：2026-11-14。范围：AI_TIMELINE_PLAN.md、itinerary.py、application.py 新增生成/保存与 ai_conditions 集成、通用 simulation 保存的类型隔离、test_itinerary.py，并检查相关存储/规划校验路径。未修改实施代码、未提交 Git、未读取 Key、未调用真实模型。

**后端最新结论：原重要问题已修复，后端当前无未解决 Critical/Important。最新前端并发天气发现另见 AI_TIMELINE_FRONTEND_REPORT.md，尚待修复复审。**

## 初审结论（历史记录）

**发现 1 项 Important 模型输出约束缺口，无 Critical 问题。** 权限、版本/CAS、提案隔离、未知结构化事实和已有历史保护未发现额外实质问题。负责人报告7项新增回归通过；本次未重复运行其测试集。以下缺口已独立用 SuggestedDay.model_validate 与合成文本复现，没有 settings/密钥/HTTP 操作。

## Important：禁止的价格/坐标/付款断言仍能作为正文保存，地址还绕过钟点检查

位置：`backend/app/itinerary.py:20-28`、`31-44`；保存到事实文档的位置：`itinerary.py:129-134`、`application.py:377-380`。

新契约要求模型不返回准确钟点、价格、坐标和已付/已预约等未经核实事实。Strict schema 确实拒绝额外 estimatedCostCents/坐标字段，并由服务器保持坐标和费用为 null；但普通字符串只使用既有 plain_text，它并不拦截费用、坐标或付款/预约已完成断言，而且 address 完全没有该文字校验。

纯校验复现：在合法模型输出中，将 advice 设为“门票已支付100元，坐标23.12,113.32。”，address 设为“10:00入场，票价100元，23.12,113.32”，SuggestedDay.model_validate 仍成功。随后这些内容分别成为 Stop.notes 和 place.address，并可通过显式保存进入正式行程。paidCents=0/坐标=null 与用户看到的文字相互矛盾。末尾追加“待核实”不能使前面的已支付事实成立。

建议：为空白建议使用专门的文本输出约束，覆盖 summary/weatherAdvice/advice/tips/warnings/title/placeName 及可为空的 address，拒绝准确钟点、数值价格、经纬度和已完成付款/预约等断言；或在不需地址/金额建议时直接不采用这类模型字段。保留纯文本转义和二次格式校正，不能仅禁止结构化字段后将正文视作已满足相同约束。增加正文/地址的反例回归，保持“核实是否需要预约”等正常建议可用。

## 已核查的保障

- 空白日仅由显式 ai-itinerary POST 触发，认证、CSRF/Origin、OWNER/EDITOR 权限与版本前后核查沿用既有路径。已归档行程拒绝生成。天气查询与 ai-guide 未调用空白日生成器。
- 模型仅建议2–8项和整数游玩分钟；服务器分配全部 ID、order、UTC 时间和状态。总停留加相邻30分钟缓冲不超过当天结束；当前行程日从有效当前时间后的下一刻钟开始，不改写服务器时间轴。
- 结构化费用、坐标、营业窗口、距离和真实交通时长均为未知；bufferMinutes=30 与 durationMinutes=null 分开，不把缓冲宣称成实际路程。AI 来源、未知票据状态和未支付零记录由服务器设置。正文例外见上。
- 非空日直接走既有 generate_guide 并深拷贝原 stops/legs；已有完成、进行中、锁定字段和实际记录不由模型替换。预览不写正式 Trip。
- 空白日提案仅保存为 Simulation.data.kind=AI_ITINERARY。保存入口重新按 trip/date/type 查服务端提案，不接收客户端传来的节点文档；仅 OWNER 可保存，要求版本相符、READY、当天仍为空。
- 保存调用 validate_formal 和现有 save_trip CAS，同一事务写节点、版本、修订和 ADOPTED。并发其他修改会在 CAS/版本唯一约束处拒绝，不存在独立检查后直接无条件覆盖的路径。重复保存仅在当前仍为该 adopted_version 时返回现有结果。
- 通用 simulation apply 在读取 candidates 前拒绝 AI_ITINERARY，专用保存也拒绝普通 simulation 类型，避免跨类型错误消费。
- 外部服务地址固定官方 HTTPS，禁用重定向/环境代理；模型校验失败最多校正一次，认证/余额/限流/HTTP/网络/超时直接失败，不回传坏输出或 Key。
- ai_conditions 在天气搜索无法核实时提供“未查找到天气”与 UNKNOWN，不为生成新景点伪造气象事实；认证/余额失败保留明确错误。

## 审查边界

本次没有真实模型/浏览器联调。提示词要求同城知名地点，但地点实际存在、同城归属、开放/预约可用性仍未通过地理或营业服务验证；当前结果以 AI 建议和待核实标识呈现，未将其误报为已验证事实。自然流逝导致已生成时间表过时没有在契约中约定失效期限，本次不将额外期限策略列为阻断问题。

## 最终文本约束与前端集成复核

**原 Important 已修复；当前未发现未解决 Critical/Important。** 最新 suggestion_text 覆盖节点 title/placeName/advice、允许空值的 address、总体/天气说明及 tips/warnings，拒绝数值金额、免费/已付款已预约断言、明确坐标和已有钟点格式。独立再次通过 SuggestedDay.model_validate 纯函数校验：原 advice 价格/已付款/坐标反例、含钟点与价格的 address、预约成功坐标、东经北纬，均被拒绝；合法空地址仍被接纳。没有调用 settings、访问 Key 或产生 HTTP。

前端只读检查了 ai-timeline.js、actions.js、render.js 的新集成及相关测试：

- 只有 AI攻略/重新生成动作请求 ai-itinerary；独立天气和 AI天气分析仍使用各自接口，不自动生成地点。AI结果直接复用行程时间轴卡片，空白提案标识尚未保存，包含单独的保存动作。
- 预览强制显示 PLANNED，并隐藏开始/完成/编辑/票据等实际进度操作；已有日保留服务器原状态、锁定及时间，逐站建议按 stopId 安全绑定。未知票价/开放信息与30分钟预留缓冲清楚标注，不被展示为实际交通时长。
- 请求/缓存身份包含账户、trip、date、version、loadEpoch；取消、切换、刷新及登录变化会失效处理。返回体必须匹配捕获的 trip/date/baseVersion。保存只引用当前服务端 proposalId，保存失败提供保存重试，不误触发收费重新生成。
- 生成和保存 pending 防重复；保存成功刷新正式行程。取消时不接纳晚响应。文本和模型建议均转义，复制使用纯文本。
- 天气无数据或查询失败会清空旧天气值和相关缓存，显示“未查找到天气”；天气查询与攻略结果分开，避免天气变化触发新景点生成。

独立执行最新 ai-timeline.test.mjs：**7 tests passed，约85.8ms**，包含预览无进度操作、既有当前/锁定记录、提案说明不重复、独立生成/保存、切换取消/缓存隔离及保存重试。未重复运行负责人后端全量。

**负责人报告全量后端149项通过（4.88s）、compileall通过。** 负责人还报告使用独立数据库真实DeepSeek生成广州5节点并保存为v2成功；缺天气时明确显示未查找到天气，用户真实数据未修改。本审查者未读取Key或执行该真实调用，以上真实联调明确归属于负责人报告；本轮独立验证只有源码、纯函数和前端单测，没有付费请求。

后续前端最终检查补充：发现正在等待的AI结果可在独立天气查询失败清空后恢复旧天气；新时间轴与原AI天气store均有纯Node反例。此为1项前端Important并发问题，负责人已安排weatherEpoch修复；不改变本报告的后端修复结论。详情见 AI_TIMELINE_FRONTEND_REPORT.md。
