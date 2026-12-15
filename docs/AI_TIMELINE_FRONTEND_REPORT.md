# AI 时间轴前端最终只读审查

日期：2026-11-14。范围：ai-timeline.js、actions.js、render.js、ai-guide.js、weather-search.js 和相关新测试。未修改实施代码、未读取Key、未调用付费模型，未将旧天气截图当作新时间轴界面证据。

## 当前结论

**发现 1 项 Important 并发天气状态问题；无 Critical。** 其余提案与正式记录区分、显式生成/保存、账户/日期/版本隔离、输出转义和独立天气入口未发现额外实质问题。负责人报告最新全前端62项及语法检查通过；本审查者独立执行 ai-timeline.test.mjs，7项通过，约85.8ms。

## Important：清天气不能阻止正在等待的旧生成结果恢复旧天气

位置：`frontend/js/ai-timeline.js` 的 clearWeather 与 run 成功分支；`frontend/js/actions.js:33-40` 的 applyWeatherConditions。

clearWeather 只清当前 visible/cache，不记录天气失效 epoch。因此“AI请求已开始并使用旧天气→独立天气查询失败→清空天气→AI结果随后返回”仍会将旧天气写回缓存，并调用 onWeather 重新显示旧值。applyWeatherConditions 的新旧 fetchedAt 比较也无法阻止：失败时已有天气已被置为 null。该行为与用户要求天气查询失败清空旧数值、显示未查找到天气不一致。

独立纯Node复现（无HTTP）：创建控制器并挂起 run；调用 clearWeather；再完成该请求，返回匹配 trip/date/version、weather.temperatureC=25 的结果。onWeather 仍发布25，getResult().weather 仍为25。当前单测只检查缓存/上下文失效，未覆盖天气失效与仍可接纳的节点结果之间的交叉。

建议：为天气单独维护 epoch。请求开始捕获，clearWeather 增加；跨天气 epoch 的响应仍可采用节点/攻略，但必须剥离 weather/weatherAdvice，不能重新发布/缓存旧天气。检查 AI天气分析的旧请求是否也需要相同保护：guideStore.dropCache 不增加请求 epoch，同样可能重新接纳带旧天气的在途结果。增加 clearWeather 发生在请求期间的回归，不需要付费调用。

原 AI天气 store 路径亦已独立纯Node复现：capture→dropCache→accept原token且weather.temperatureC=25，当前accept仍为true并缓存25。应与新时间轴一并修复；负责人已安排独立weatherEpoch修复和回归，尚待复审。

## 已确认的保障

- AI攻略明确请求 ai-itinerary，独立天气查询只请求 weather-search，AI天气分析使用单独 ai-weather 动作调用原 ai-guide，不生成新景点；页面初始化不自动生成空白行程。
- 提案使用相同时间轴卡片但明确尚未保存，固定为计划状态，隐藏实际进度/编辑/票据按钮，未知票价和交通时长不伪造；保存是独立服务端proposalId/expectedVersion操作。已存在当天活动保留原时间、进行中绿色/锁定橙色等正式记录。
- 生成缓存身份覆盖账户、trip、date、version、loadEpoch；上下文变化、取消、登录/退出会失效。返回体再次匹配服务器身份。保存失败重试只调用保存接口，不触发重新收费生成。
- 模型文本、标题、说明和错误信息转义；复制纯文本，剪贴板不可用时提供只读文本框。提案 notes 与相同 advice 去重已处理。
- 天气不可用时 weatherView 不显示旧数值或占位温度，准确显示“未查找到天气”；FORECAST 用温度范围，来源时间与实况时间区分，日期不一致有提示。缓存天气清除在没有在途旧结果的普通路径上有效；并发例外见上。
- 后端新 suggestion_text 已覆盖所有建议文本字段及允许空的地址；原未核实价格/坐标/付款/预约/钟点反例被拒绝。后端权限/CAS/提案隔离结论见 AI_TIMELINE_BACKEND_REVIEW.md。

## 验证来源和界面限制

负责人报告149项后端通过、compileall通过，并在独立数据库使用真实DeepSeek生成广州5节点、保存v2，未修改用户真实数据。以上属于负责人实际API操作报告；本审查者没有重复真实调用。CUA两次连接在dispatch前中止，故本轮尚无新时间轴的实际浏览器界面验证，不能用此前天气截图替代。
