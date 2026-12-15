# AI生成后直接显示今日时间轴

用户要求：点击AI攻略才生成一天的景点与时间安排，并像参考图直接显示卡片；天气有资料则显示，没有则显示“未查找到天气”。沿用现有玉绿色、白卡片、橙色锁定节点与左侧时间布局。

## 行为与合同

- AI攻略使用新增POST `/api/trips/{id}/days/{date}/ai-itinerary`，body `{expectedVersion}`。不由页面加载、天气查询或AI天气分析触发。
- 空白当天：DeepSeek生成2–8个节点建议（地点、游玩时长、说明），服务器分配ID并从当天可用开始时间依序排程，节点间明确预留30分钟交通缓冲。真实路程/票价/坐标/营业时间未知，不编造。越界或重复无效输出最多校正一次。
- 已有当天安排：生成基于已有活动的逐站攻略，直接显示对应时间轴卡片，保留既有时间、实际记录和锁定项目。避免替换用户已有进度。
- 返回沿用guide metadata（tripId/date/baseVersion/provider/model/generatedAt/weather/summary/weatherAdvice/tips/warnings/timeline），新增 `stops`完整Stop[]、`legs`、`isProposal`、可选`proposalId`。所有文本安全转义。
- 空白生成结果为可查看的建议，保存在服务端Simulation数据（kind=AI_ITINERARY），正式行程版本不变。显示“保存到今日行程”。POST `/api/trips/{id}/days/{date}/ai-itinerary/{proposalId}/apply`，body `{expectedVersion}`：仅OWNER，版本核验、仍为空白、服务端提案来源/类型核验，保存一次并写修订。重复请求幂等；过期或其他行程提案不能保存。
- AI生成状态/失败/重试、复制、重新生成都在时间轴内，成功不要求用户查看大段弹窗。生成中的日期/账户/版本切换取消等待，旧响应不得覆盖新页面。
- AI天气分析仍使用原ai-guide接口，不生成新节点。独立天气查询仅查询天气。天气查询失败或guide.weather无资料时清空旧数值并显示“未查找到天气”。

## 验证步骤

先写失败回归：空白完整排程、边界/重复/非法模型输出、已有行程保留、权限/CSRF/前后版本、保存与幂等/未知交通、未查到天气显示；实现后跑全量后端/前端测试、独立审查。真实Key进行小规模联调，不改现有用户行程；服务启动8001并验证健康/页面。若浏览器自动连接不可用，明确记录界面复核限制。
