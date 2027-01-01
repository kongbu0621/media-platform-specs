// Evidence for a human preparing files. Never a Profile or an account grant.
export type PilotPlatform = 'douyin' | 'wechat-channels'
export type PilotAction = 'upload' | 'create' | 'cover' | 'visibility' | 'remoteDraft' | 'lookup'
export type PilotEvidence = 'DOCUMENTED' | 'UNVERIFIED'

const docs = 'https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/'
export function pilotFacts(platform: PilotPlatform) {
  if (platform !== 'douyin' && platform !== 'wechat-channels') throw Error('未知辅助平台')
  const douyin = platform === 'douyin'
  const documented: PilotEvidence = douyin ? 'DOCUMENTED' : 'UNVERIFIED'
  const api: Record<PilotAction, PilotEvidence> = {
    upload: documented, create: documented, cover: documented, visibility: documented,
    remoteDraft: 'UNVERIFIED', lookup: 'UNVERIFIED',
  }
  return {
    platform, name: douyin ? '抖音' : '微信视频号',
    // Keep the last substantiated review per platform, including in archived kits.
    checkedOn: douyin ? '2027-01-02' : '2026-12-30',
    portal: douyin ? 'https://creator.douyin.com/' : 'https://channels.weixin.qq.com/index',
    api,
    sources: douyin ? [docs + 'upload-video', docs + 'video-create'] :
      ['https://developer.cloud.tencent.com/article/1778858'],
    account: 'UNVERIFIED' as const,
    mode: 'LOCAL_ONLY' as const,
    instruction: douyin
      ? '在创作者中心核对账号、话题、封面和可见范围。接口文档不代表账号已获授权。提交后仍需核对审核结果。'
      : '请本人核对视频号助手中的投稿入口、账号及字段。普通视频投稿与结果查询能力待核实。',
  }
}
