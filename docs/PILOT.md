# 抖音与微信视频号的本地材料准备

核对日期为 2026-12-30。范围是公开文档。没有访问真实账号，也未测试任何远端写入。`pilotFacts` 返回文档核对结果，`DOCUMENTED` 只表示存在相应公开说明。`UNVERIFIED` 包括尚无充分依据、适用范围不明和入口不可读。两个目标的账号均为 `UNVERIFIED`，本版本只提供 `LOCAL_ONLY`。

| 需要确认 | 抖音 | 微信视频号 |
|---|---|---|
| 入口与主体 | [创作者中心](https://creator.douyin.com/)供本人核对。开放平台移动和网站应用的投稿接口需申请能力并取得用户授权，涉及 `video.create.bind` 和对应用户标识。具体账号和应用资质待验 | [视频号助手入口](https://channels.weixin.qq.com/index)在[腾讯云导播说明](https://developer.cloud.tencent.com/article/1778858)中出现。说明针对直播，本轮未能读取助手页面，普通视频的入口和主体关联待验 |
| 上传与创建 | [上传文档](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/upload-video)说明上传返回素材标识。[创建文档](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/video-create)将创建作品列为另一次请求。两步均会产生远端影响 | 两步是否可分、是否需本人确认及各自返回标识均待验 |
| 大小与格式 | 上传接口说明采用 MB、GB。超过 50 MB 建议分片，超过 300 MB 需要分片，总量上限写为 4 GB。平台计量和账号实测尚未对齐，不据此放行或折算为桌面 MiB 限制 | 未核实。不套用抖音数字或虚构规则 |
| 文案、封面、范围 | 创建接口的 `text` 可带话题，文档写明最多 1000 字。可指定视频帧或已上传的图片。可见范围需显式核对。网页实际字段、计数方式和声明待验 | 文案、封面、必要声明和可见范围待验 |
| 草稿与恢复 | 创建返回作品标识后仍有审核。审核期间的可见性不能证明最终设置。结合[数据权限变更公告](https://developer.open-douyin.com/forum/bulletin/post/6736c38048f043667b75f70a)逐账号验证能否查回本次作品。独立远端草稿和丢回复时的唯一查询均待验 | 远端草稿、发布结果、丢回复恢复均待验 |

## 启用条件

1. 每个入口分别记录文档版本、适用应用、账号类别、地区、可验证的稳定主体、核实日期与失效条件。应用能力、本人授权和适配器版本独立核对。上述资料不能直接转换为规则或账号权限。
2. 先只读核对，再按另行授权的账号、样片和可见范围逐项验证。记录脱敏的上传标识、作品标识和状态证据。不得以标题、文件名或列表位置归属作品。
3. 超时、身份失效或需要本人操作时停止自动步骤。只能用原操作核对，缺少唯一证据时保留未验证。本人报告和已核实发布分开。禁用入口后仍能访问已有记录。
4. 在有实测依据前，`pilotFacts` 只用于列出注意事项和手动访问地址。`exampleProfiles` 继续只服务本地模拟。
