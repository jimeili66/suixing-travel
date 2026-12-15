# AI 接口配置

支持兼容聊天生成接口的服务端配置：DEEPSEEK_API_KEY、DEEPSEEK_MODEL、DEEPSEEK_BASE_URL。默认地址仍为 https://api.deepseek.com；请求使用地址后附 /chat/completions。仅接受不含凭证、查询参数和片段的 HTTPS 地址，不跟随重定向。

联网检索可单独指定 DEEPSEEK_WEB_API_KEY、DEEPSEEK_WEB_MODEL、DEEPSEEK_WEB_BASE_URL；留空则使用普通生成连接。天气、景点介绍与城市背景使用联网配置；攻略解读和 AI 一日行程使用生成配置。所有密钥只在本地 .env 后端读取，不返回前端。

本次用户提供的 https://api.gitapihub.com/v1 已通过认证、普通生成、完整攻略与一日行程结构验证；实际生成攻略包含5个节点解读，空日生成8个行程节点。该平台虽接受联网工具参数，但实测未返回实际检索调用或来源，天气测试回复也明确无法访问实时网络，因此未把联网功能切换到该平台；原联网连接已保留。

验证：230项后端检查通过，配置测试覆盖接口地址、独立联网凭证、默认兼容及错误地址拒绝。测试隔离本地私人 AI 配置，不依赖用户的真实凭证。
