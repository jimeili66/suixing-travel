# DeepSeek 联网天气

用户授权：使用现有 DeepSeek Key 完成软件的真实天气查询，不再要求高德天气 Key。

## 数据与接口

独立 weather_web.py 服务，仅向固定 DeepSeek HTTPS 接口发送城市、服务器北京时间及当天日期，启用 deepseek_web_search。返回结构化天气，并检查确有服务器搜索调用、引用URL来自搜索响应元数据、城市/日期匹配、温度范围及发布时间合理。预测高低温与现场观测分开；过期、未知、无引用或无搜索结果不能变成当前观测。

Weather新增：city,date,conditionType(OBSERVATION/FORECAST),temperatureC,lowC,highC,description,reportedAt,fetchedAt,sourceType(WEB_SEARCH),provider(DEEPSEEK),status,sources:[{title,url}]。所有网页链接只允许公开HTTPS天气来源；前端转义文字与链接。

天气按实际今天查询，使用真实系统日期，不使用固定演示时间。DEMO行程或历史行程选中日期与天气日期不同时，清楚显示“天气对应实际今天，所选行程日期不同”。当前天气不能被称为历史日期实况。

POST /api/trips/{id}/days/{date}/weather-search，body {expectedVersion}，认证/CSRF/成员与版本保护，每用户4次/分钟。显式点击才发出搜索；按城市与真实日期缓存10分钟，GET dashboard不产生收费搜索。缓存最多128城市，响应标明资料及查询时间。

AI攻略首次生成会先复用或查询天气，再将资料交给现有攻略生成；天气搜索失败时仍可生成行程建议，并明确天气未知。生成不改正式行程。create_app新增weather_transport用于独立HTTP测试；测试里供应商传输不进入真实网络。

## 前端

现场天气增加“查询实时天气”，AI天气分析继续一键生成；两者成功后均更新天气事实、来源及资料时间，攻略建议保持独立。预报只显示温度范围，不冒充此刻温度。天气卡保留未知客流与未知降雨概率，不做补全。查询和AI请求捕获行程/日期/版本，取消或切换后不得覆盖新页面。

## 验证

先写失败测试覆盖无搜索、假引用、过期/错城市日期、预测与观测区分、异常脱敏、缓存与限额、权限/版本及演示日期。前端测试安全渲染来源/日期差异/预测。全量回归及独立审查后重启8001，实际浏览器使用既有Key验证联网天气、来源和攻略联动，保存效果截图。
