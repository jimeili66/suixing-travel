# DeepSeek联网选择行程背景照片

此文为最初城市背景实现记录。2026-11-15根据用户澄清，已改为具体行程景点匹配，现行规则见DESTINATION_IMAGE_PLAN.md及CONTRACT.md，城市泛景不作为景点替代。

目标：用户截图中 #today.lede 背景使用与行程城市相符的真实摄影图，保持标题、统计和当前节点清晰；找不到/图片失败保留原SVG底纹。不是AI绘图。

## 流程与安全

DeepSeek deepseek_web_search按城市查找Pexels免费照片页。只发城市，不发用户名称、行程标题、票据、坐标或密钥。候选必须确实出现在本次服务器搜索来源中，不能仅相信模型编造的链接。选用公开Pexels照片页及固定images.pexels.com图源；图库许可https://www.pexels.com/license/允许网站/app使用，UI保留来源及许可入口。

从已验证照片页提取photo ID后构造固定CDN地址，限流、超时、无重定向，检查真实JPEG、尺寸和最多5MB，优先横幅。缓存为本地jpg，不转发任意URL，不暴露密钥；所有图片输出从受保护同源端点提供。Commons/Unsplash当前直接读取被拒绝，不绕过这些限制。

## 接口

- GET /api/trips/{id}/hero-image：认证/成员，读取缓存不触发付费搜索。返回 {status:AVAILABLE|NOT_FOUND|NOT_SEARCHED,city,imageUrl?,imageId?,subject?,sourceUrl?,sourceName:'Pexels',licenseUrl?,fetchedAt?,reason?}。
- POST /api/trips/{id}/hero-image/search {expectedVersion,refresh?:false}：认证/CSRF/成员/前后版本，用户每分钟最多3次。成功按城市缓存24小时，未找到缓存10分钟；refresh显式重新搜索。日期/进度变化优先复用同城缓存。
- GET /api/trips/{id}/hero-image/file/{imageId}：仅该行程成员且imageId属于该城市当前缓存，返回经过校验的JPEG，不接受外部URL。

## 前端

新hero-image.js独立管理账户/行程/城市/版本/loadEpoch与AbortController。loadTrip完成后自动GET缓存，未查过时POST一次；成功加载img后再淡入，late fetch/load不可覆盖新行程。背景绝对定位object-fit:cover，左侧较强浅玉白渐变遮罩，右侧现在卡片保持深色。保留现有SVG作fallback，不做全页背景。

小型来源/更新背景/恢复底纹入口，不打断行程操作。图片错误保持原底纹，不影响天气和AI攻略。不解析模型HTML/CSS或任意图片URL。

## 验证

TDD覆盖真实搜索来源、允许域/路径、恶意URL/重定向/超大/非图片、图片不存在、权限/CSRF/版本、缓存、旧响应/加载失败fallback。全后端前端回归及独立审查。真实Key小规模查图与本地JPEG加载验证；浏览器可用时截图检查对比度，不能用历史截图冒充新背景验证。
