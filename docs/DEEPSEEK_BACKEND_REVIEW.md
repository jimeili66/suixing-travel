# DeepSeek 后端只读审查

审查日期：2026-11-14。范围：deepseek.py、application.py 新增 ai-guide 接口、providers.py 能力声明、test_deepseek.py 与 DEEPSEEK_PLAN.md。未修改实施代码、未提交 Git、未访问或使用真实密钥，未发送真实 DeepSeek/天气请求。本报告只记录源码与现有测试的审查结论。

## 最终源码复审结论

**当前审查范围内未发现尚未解决的 Critical 或 Important 问题。** 以下初审的 Important/Minor 两项均已修复，并检查了对应新增测试：空地点使用 `(stop.get('place') or {})`，异常 choice 在读取字段前显式验证为字典。负责人报告修复后的 15 项新增测试通过；本次未重复运行该测试集。

版本竞争控制流另行复核：初始 checked_trip 校验权限/版本，rollback 结束初始读事务，外部调用结束后 expire_all 再 checked_trip，避免返回生成期间已过期的版本。未发现这个流程存在实质竞争错误。随后检查了新增 test_trip_updated_during_generation_returns_version_conflict：在模拟上游返回之前，另一个数据库会话更新行程版本；接口必须返回 409 VERSION_CONFLICT。负责人报告该回归已实际通过；缺 Key 不调用供应商的 API 回归亦通过。

最终后端验证由负责人执行：**全量 109 tests passed in 4.24 s，其中 17 项 DeepSeek 测试；compileall 成功。** 本次复审检查了相关实现和回归源码，未重复运行上述全量测试。

前端集成亦已独立审查，11 项新前端测试实际通过；当前未发现未解决的 Critical/Important，详见 [前端及集成最终审查](DEEPSEEK_FRONTEND_REPORT.md)。

负责人报告已使用用户私下配置的 Key 请求真实 DeepSeek，返回 401，并按 DEEPSEEK_AUTH_FAILED 告知用户更换密钥。该结果仅证明真实请求得到了认证失败响应，不代表攻略生成成功；本审查未读取该 Key 或重复真实调用。

## 初审结论（历史记录）

**发现 1 项 Important 正确性问题、1 项 Minor 异常处理问题；无 Critical 问题。** 修复后应补充针对性回归。负责人报告 12 项新增后端测试已通过，均使用模拟 HTTP；本次未重复运行这些测试，也不将其视为真实服务联调。

## 已修复 Important：合法的空地点节点会使整个日期的攻略生成返回 500

位置：`backend/app/deepseek.py:96-97`；可达入口：`backend/app/application.py:366-377`、`backend/app/schemas.py` 中 StopInput.place。

构造模型上下文时使用 `stop.get('place', {}).get(key)`。当 place 字段存在但值为 None 时，默认空字典不会生效，因而调用 None.get 抛出 AttributeError。现有 StopInput 明确允许 place:null，编辑接口会将其保存；其他规划代码通常使用 `(stop.get('place') or {})` 处理这种状态。因此用户能够通过合法节点编辑请求触发问题，而不是只能通过损坏数据库触发。该异常还发生在生成函数的 try 范围之外，最终返回泛化的 500，无法获得该日期任何节点的 AI 攻略。

建议：将地点提取改为 `(stop.get('place') or {})`，仅保留允许发送的 name/indoor 字段。增加 place:null 的直接生成测试，最好再覆盖编辑为空地点后调用 ai-guide 的 API 流程。保持未知地点属性为 null，不为了生成攻略伪造地点。

## 已修复 Minor：部分无效上游响应未被归类为约定的 502

位置：`backend/app/deepseek.py:118-120`、`129-130`。

当 HTTP 200 的 JSON 为 `{"choices":[null]}` 或 choices 首项为字符串时，choice.get 会抛出 AttributeError，现有捕获列表不包含该异常。按契约应返回 DEEPSEEK_INVALID_RESPONSE 的中文 502，而当前会落到通用 500。该问题不泄露上游正文，但丢失了约定的可用错误说明。

建议：在读取 finish_reason/message/content 前，显式验证整个响应信封结构，或用独立类型模型校验；不建议仅扩大捕获以掩盖上下文构造错误。补充 null/字符串 choice 和缺失 message 的测试，确认错误正文不包含上游内容或密钥。

## 已检查且未发现其他实质问题的部分

- 接口进入时检查身份、行程成员权限和 expectedVersion；通用写请求中间件检查 CSRF/Origin。跨账户访问为 404，未登录为 401，未提供正确 CSRF 为 403。
- 完成生成后 expire_all 并重新读取访问权限及版本；生成中版本变更会使结果被拒绝为 409。外部请求前 rollback 释放只读事务，结果不写入行程或修订表。当前测试覆盖开始时版本冲突和生成不修改行程；建议另补充模拟请求过程中修改行程的回归，以直接保护结束时核查行为。
- 请求地址固定为官方 HTTPS chat/completions，禁用环境代理和重定向；不接受用户提供的模型服务目标。API Key 仅放入 Authorization，不放入提示词、响应或能力声明。错误返回使用固定中文说明，不回传上游错误正文。
- 模型上下文按字段白名单生成；不发送票据、备注、文件地址、精确坐标或用户账号信息。地点名称、城市和预算/步行偏好是攻略所需信息。提示词明确将这些用户字段作为数据，不赋予其覆盖系统指令的能力。
- 温度/天气状态沿用服务端 conditions.weather，模型不拥有结构化天气字段。未知天气额外注入服务端警告，演示行程使用服务端 MOCK 标记和明确说明。真实日期的天气不可用时没有改填模型估计值。
- 时间轴标题、时间、状态和锁定字段来自原行程；模型只能提供文本建议。节点 ID 要属于当天，重复或虚构 ID 被拒绝。模型返回有长度边界的纯文本结构，不能通过返回额外字段改写正式行程。
- 每用户每分钟最多 4 次生成；缺 Key、401、402、429、普通上游失败、超时、截断和空/HTML/无效 JSON 输出均有明确处理。异常模型信封的遗漏见上面的 Minor 问题。

## 官方协议核对及限制

2026-11-14 只读核对了 [DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/)、[JSON Output](https://api-docs.deepseek.com/guides/json_mode/) 和 [当前模型说明](https://api-docs.deepseek.com/quick_start/pricing/)。固定 chat/completions、JSON object 响应模式、提示词包含 JSON 示例以及 deepseek-flash 默认模型与当前文档一致。服务端仍需使用用户私下配置的真实 Key 才能验证账户权限、余额、模型授权、网络与真实输出质量；此审查不宣称完成这些联调。

## 最终时区与真实生成补充复核（2026-11-14）

**本节为最新结论，取代前文“真实调用目前仅返回 401”的历史状态；当前未发现未解决的 Critical/Important 问题。**

独立只读检查了最新 deepseek.py、相关后端回归及前端服务端事实展示：发送给模型的节点 plannedStartAt/plannedEndAt/forecastEndAt/arrivalDeadline 已转换为显式 +08:00 的 Local 字段，原 UTC 节点时间字段不再并行发送；上下文包含 effective_now 对应的 currentTimeLocal 和进行中节点 remainingMinutes。提示词禁止再次换算，且要求时间以卡片为准。文本校验对常见数字/中文钟点格式进行拒绝，模型不再拥有时间事实的展示来源。返回时间轴仍绑定服务器原始时间、到达截止和缓冲，保持正式行程不变。

已检查回归源码：模型上下文要求演出截止为 19:10:00+08:00、不得仍有原 arrivalDeadline 字段；模型建议含 11:10 被拒绝。前端独立时间事实与复制文本要求显示北京时间到达截止 19:10、缓冲 20 分钟，且不出现错误的 11:10。未重复运行负责人已完成的全量回归。

**负责人报告的最终验证：后端 110 tests passed in 4.45 s，其中 18 项 DeepSeek；前端 41 tests passed，其中 12 项 AI。** 更换 Key 后负责人实际浏览器生成成功两次；首轮暴露 UTC 截止误读，完成上述修复后第二轮真实生成了 5 站攻略和天气建议，截止 19:10 正确。负责人另确认关闭后时间轴/天气卡回填，再打开 AI天气分析使用内存缓存，没有追加生成。

本审查者未读取 Key、未亲自调用真实服务或操作该浏览器流程。独立查看了负责人保存的 docs/preview-ai-guide.jpg：可见成功生成状态、DeepSeek 标识、总体/天气建议与明确 DEMO/MOCK 提示；截图当前可见范围不含演出截止卡片，因此 19:10 的实际浏览器核验归属于负责人报告，不冒充独立观察。

## 收尾复核（2026-11-14，最新测试数字）

只读检查了中文钟点识别的收窄：普通“一点水”“注意这一点”不再仅因“一点”被拒绝；带时间语境前缀/后缀的中文钟点和数字钟点仍被拦截。新增普通中文建议回归与实现相符。前端入口的 autoGenerate 仅在已配置且没有匹配缓存时触发，仍经过既有版本/epoch 校验和可取消请求路径；未发现新增 Critical/Important。

**负责人报告的最新全量结果：后端 111 tests passed，其中 19 项 DeepSeek；compileall 通过；前端 44 tests passed。** 这些数字取代前面的历史计数。本轮只独立检查相关源码与新增回归，没有重复运行全量测试或调用付费模型。负责人仍在核验一键自动生成的真实浏览器流程，本报告不提前写为完成；此前两次真实成功生成记录保持有效。


## 最终中文输出与一键生成确认（2026-11-14）

只读检查最新 deepseek.py：模型上下文的预算/预计费用由分转换为元，分别使用 budgetYuan/estimatedCostYuan；原 budgetCents/estimatedCostCents 不再发送，未知金额仍为 null。提示词要求自然中文和人民币元；文本层将 remainingMinutes、mustKeep、timeLocked、arrivalDeadline 四个内部字段名翻为中文，继续经过原有纯文本/钟点校验。新增字段名翻译回归与实现一致，未发现新增 Critical/Important；原时间事实、权限、版本和不改写行程边界保持。

**负责人报告最新全量结果：后端 112 tests passed（20 项 DeepSeek），前端 44 tests passed，compileall 通过。** 此计数取代前面历史数字。本轮只检查源码/回归，没有重复全量测试或发起付费调用。

负责人现已确认第三次有效 Key 浏览器测试中，一键打开后的自动生成真实成功，最新 docs/preview-ai-guide.jpg 已更新。因此上一节“一键浏览器核验中”的状态已完成；这是负责人实际操作报告，未冒充本审查者独立执行。本审查者没有读取密钥或追加真实服务请求。**最终无未解决的 Critical/Important 问题。**

## 联网天气集成后的格式重试补充复审（2026-11-14）

独立只读检查新增自动校正：一次用户生成操作最多两次攻略模型请求，仅首次 HTTP200 的 JSON/结构/内容格式校验失败时追加固定纠正指令；第二次校验仍失败则明确报错。纠正消息不包含坏输出或异常详情。认证/余额/限流、其他HTTP错误、网络失败和超时不进入重试分支；首次成功也不重试。短文本提示词不取代输出验证。未发现新增 Critical/Important。

负责人报告后端最新134项测试通过（4.43s），compileall通过；本审查只检查新实现和回归源码，未追加收费调用。联网天气已由负责人验证真实查询成功；新一轮浏览器攻略曾发生格式校验失败，最新重试修复后仍待其重启验证，不把历史成功记录当作当前回归的成功证明。详见 WEB_WEATHER_BACKEND_REVIEW.md。

