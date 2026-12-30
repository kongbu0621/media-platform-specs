# media-platform-specs

**媒体平台规格库**

根据平台入口、账号类别、地区和内容类型选取适用规则，用同一份媒体事实和文案判断能否执行，指出具体字段、计量单位、限制和依据。

0.1.0-alpha.19 支持 P0a 预演、完整检测证据判定和独立远端建稿。内置两个虚构平台，不包含真实平台限额、账号或外发能力。

新增 `pilotFacts('douyin')` 和 `pilotFacts('wechat-channels')`，供本地准备材料。详见[平台能力与待验条件](docs/PILOT.md)。这些资料不产生账号授权或发布判定。

## 本地验证

使用 Node.js 24。先在同级目录构建 [media-quality-core 0.1.0-alpha.17](https://github.com/kongbu0621/media-quality-core/tree/25dd8ccc01a67bd9f01d743a6879479307e9a041)，再构建本包。运行时只导入其公开的 `/evidence` 接口，不解码文件，不调用 FFmpeg。

```sh
(cd ../media-quality-core && npm ci && npm run build)
npm ci
npm test
npm run test:pack
npm pack
```

如需独立安装，在两个目录分别生成 tarball 并在新项目共同安装。不要复用旧版 dist。缺少匹配的 peer 时应重新安装和编译。

```sh
npm install ./kongbu0621-media-quality-core-0.1.0-alpha.17.tgz ./kongbu0621-media-platform-specs-0.1.0-alpha.19.tgz
```

## 选择判定入口

`evaluateVerified(profile, facts, fields, capabilities, asOf)` 用于新的正式判定。每份报告须由可信检测流程提供。调用方从选定文件独立取得 SHA-256、长度及主流编号。校验报告无法证明签发人身份，也不取代授权和交付前的字节复核。示例使用合成素材的完整报告。

```js
import { evaluateVerified, exampleProfiles, exampleCapabilities } from './dist/index.js'
import facts from './test/current.json' with { type: 'json' }
const profile = exampleProfiles()[0]
const cap = exampleCapabilities(profile, 'local')
cap.requested = ['UPLOAD']
console.log(evaluateVerified(profile, facts, {title:'示例'}, cap, 50).state)
```

`evaluate` 兼容原有预演和历史判定重放，允许精简测量投影。其 ALLOW 只说明所提供的事实满足规则，不能证明检测仍然有效。两个入口都返回 `Decision/v1`，调用方须自行区分用途，不得在正式检查失败时回退到预演。

```js
import {createRegistry, evaluate, exampleProfiles, exampleCapabilities} from './dist/index.js'

const profiles = exampleProfiles()
const registry = createRegistry(profiles)
const now = Date.now()
const selection = registry.resolve(profiles[0].selector, now, 'r1')
if (!selection.ok) throw Error(selection.reason)
const profile = selection.profile
const capabilities = exampleCapabilities(profile, 'test-1')
// 尚未提供视频。标题有测量结果，整份预检保持未确定。
console.log(evaluate(profile, {}, {title: '北碚游'}, capabilities, now))
```

规则绑定特定账号时，使用 `registry.resolve(selector, asOf, revision, stableAccountId)` 明确传入稳定账号标识。前三个参数的用法保持不变。未提供主体时不会自动选择某个账号。若通用规则与该账号的专属规则同时匹配，返回 `AMBIGUOUS`。调用 `evaluate` 时仍会核对实际主体和有效期。

查找时，选择条件、修订和账号标识使用同一套普通 JSON 校验。含有未配对 UTF-16 代理码元的字符串会抛出 `TypeError`，调用方应停止预检。省略修订或账号标识的用法保持不变。

`resolve` 成功后返回的 `profile` 在运行时和 TypeScript 类型中均为深层只读。要编辑下一版，请先复制成独立的 `Profile` 草稿。

```ts
import type { Profile, ResolvedProfile } from '@kongbu0621/media-platform-specs'

function nextRevision(profile: ResolvedProfile, revision: string): Profile {
  const draft: Profile = structuredClone(profile)
  draft.revision = revision
  return draft
}
```

`facts.video` 和可选的 `facts.cover` 各包含 `{sha256, byteLength, primary, report}`。前三个值来自调用方选定的素材及流，`report` 是对应的 Inspection/v1。用真实检测结果替换空对象即可联调。首版只接受一条主画面及已完整检查的音轨，封面为单帧 PNG、JPEG 或 WebP。未识别的交付范围需要核对。

时间参数用 UTC 毫秒。规则、适配器和账号分别提供证据，缺少必要证据时不放行。显式请求查询或设置 `requireQuery` 时才强制核对查询能力。所有输入为普通 JSON 数据，数值仅限安全整数，精确时长用十进制整数字符串表示分子和正分母。非 JSON 值、非法 Unicode 和丢失精度的数字会抛出类型错误，调用方须停止预检。结果仅解释本次输入。

## 如何读预检结果

- `state` 是本次全部必要条件的结论。`actions` 分别说明各动作的结果。即使上传通过，必要的查询、封面或提交未通过，整份计划仍不能自动执行。
- `evidence.rules / adapter / account` 记录各来源的摘要、失效原因和所需动作的有效支持情况。失效来源的旧结论按未知处理，其他有效来源的明确禁止仍能阻断。
- `window` 使用左闭右开的时间区间。定时请求还须在 `scheduleAt` 之前发起。无效评估时刻返回 `asOf: null` 和 `window: null`，执行时应取当前时间重新评估。
- `measurements` 和超限项保留测量口径。例如流编号 7 在清单中排第二，显示宽度路径为 `video.report.streamInventory[1].displayWidth`，同时记录 `streamIndex: 7`。修订素材或规则不会改写旧报告。超限项与测量记录分别保存分数，修改其一不会改动另一项。

调用方应提供非空、无重复的 `requested`。`requireQuery` 只能补充查询要求。写入计划带有封面、可见性或定时字段时，会自动核对对应能力。只读查询不检查投稿素材和稿件字段。规则库查找时检查完整配置，直接判定时按本次所需规则检查。输入为合法 JSON 但必要字段缺失或类型错误时，结果会标明原因。

规则库会检查 `rules.supports` 中声明的全部动作和状态。动作表可以只列出部分动作。拼错动作名或填写非法状态时，查找返回 `INVALID_SUPPORT`。直接预检只读取计划所需的动作，区分非法状态（`INVALID_SUPPORT`）与未声明或显式未知（`NO_EVIDENCE`）。二者都不能证明该动作可用。

整张动作表缺失或类型错误时，不能放行，也没有可用时间窗口。若规则版本、来源、适用范围和时效仍有效，已确认的标题、声明、尺寸或时长限制继续生效。

规则不完整时，仍会报告已能独立确认的问题。例如画面宽度超过明确上限，同时缺少高度上限，结果为 `BLOCK`。修正宽度后，仍须补齐高度上限，才能通过预检。规则失效或解释器版本未知时，不使用其中的限制。

### 联调注意事项

- 请先检查 `state`。`issues[].scope` 取 `ALL`、`WRITES` 或具体动作名，分别影响全部动作、全部写入或该动作。例如仅封面超限时，`actions.UPLOAD` 可以通过，`actions.COVER` 和整份计划都为 `BLOCK`。单项通过不能授权执行。
- 视频和单帧封面应各自提供独立的文件摘要。报告中的检测器版本、工具记录、结束原因和抽样区间如有提供，须与完整检测相符。发生矛盾时请重新检测对应素材。
- 完整解码报告若提供帧数和解码区间，预检会按流编号核对。视频解码帧数少于声明值、区间倒置、时间基无效，或明确给出 `range: null` 时，该素材的完整性未确定。视频问题影响全部写入，封面问题仅影响 `COVER`。只读查询不依赖媒体检查。没有封面时请省略 `cover` 字段，传入 `null` 或 `false` 会被视为提供了无效封面。
- 使用显示尺寸或主画面时长时，检测报告若提供 `rotation`、`pixelAspect` 或 `timeBase`，会校验所需测量与相应元数据是否一致。即使省略角度，每个用于判定的显示尺寸也须能与已知的编码轴对应。缺失的测量不会由预检补算。
- 规则、选择条件和判定输入须可按普通 JSON 读回。请使用可枚举的数据字段和连续数组。JavaScript 代理对象（`Proxy`）、隐藏字段、取值器、符号键、稀疏数组、数组附加属性与循环引用会触发 `TypeError`。请先把界面状态转换为普通数据快照。

## 职责范围

离线评估调用方提供的事实。规则未知或证据过期时明确说明，保留原始输入，不代替用户改稿。

## 首个验收场景

用两套虚构规格检查「北碚游」。按 4 个 Unicode 码点的上限应通过，按 8 个 UTF-8 字节的上限应超出 1 字节。

## 设计文档

| 文档 | 关注点 |
| --- | --- |
| [需求](docs/REQUIREMENTS.md) | 适用范围、规则依据与未知能力 |
| [架构](docs/ARCHITECTURE.md) | 规则选择、能力判定和结果结构 |
| [实施方案](docs/IMPLEMENTATION.md) | 边界样例、规则修订与回放 |

正式入口仅接受规定的素材字段。诊断可以使用普通 JSON 字典或无原型字典。请按每个问题的 `state` 解释依据，汇总阻断不代表所有问题都是损坏。

正式写入时，规则、适配器和账号的能力表均只能声明已定义的动作名称。拼错名称时写入结论需要核实。对已有动作仍逐项判定，合法的明确禁止不会被覆盖，独立查询不依赖稿件。历史投影保留原判定语义。

### alpha.5 正式标识

`evaluateVerified` 和规则注册表拒绝含内嵌 NUL 的正式标识。例如把稳定账号改为 `"a\u0000b"`，即使三个来源完全一致，也不能取得有效的账号判定。无效的可见性值只影响对应动作。标题等自由文本和原有 `evaluate` 投影维持原口径。

### alpha.18 · 通用检查与正式判定

配套 Quality α17。对同一份绑定正确的旧视频报告，`check` 与 `evaluateVerified` 的上传判定都区分未启动和真实解码失败。正式判定仍使用 `validateEvidence`，保留独立的查询能力和封面测量。已有 `evaluate` 历史投影的复算方式不变。

### alpha.17 · 解码未启动时的判定

配套 Quality α16。`evaluateVerified` 对旧报告中的 `DECODE` 复查实际解码记录。所有轨道都未启动时，视频上传待核对，问题位于 `video.report.reason`。另一轨确有解码失败时仍阻断上传。两种情况下查询权限均按自身条件判断。

### alpha.16 · MKV 和 WebM 的判定

正式判定时，旧版视频报告会在 `video.report.videoDisplayVersion` 提示重新检测。重检后，`DISPLAY` 用旋转后的宽高，`ENCODED` 用编码宽高。查询已有作品的能力仍独立判定。请与 Quality α15 一起升级。

### alpha.15 解码器启动失败

配套 Quality α14。`TOOL_UNAVAILABLE` 表示工具未能启动，`exitCode` 可以为空。视频检测未完成时写入依据不足。仅封面遇到该错误时，保留视频上传的独立判定，含该封面的计划不能批准。

### alpha.14 取消后的报告

配套 Quality α13。检测在清理期间被取消时，`diagnostics.priorReason` 可保留先前故障。判定仍依据报告状态和检测证据。即使有文件摘要和长度，也不能仅凭这些诊断信息允许上传。

### alpha.13 核对具体字段

配套 Quality α12。`evaluateVerified` 会区分选择参数和报告字段。选成音轨时核对 `video.primary`，封面报告长度与所选原件不符时核对 `cover.report.byteLength`。报告整体有未知字段时定位到对应的 `report`。已通过的正式判定与历史预演沿用原规则。

### alpha.12 原件复读

配套 Quality α11。最终复读或关闭失败时，既有解码记录只供排查。`READ_FAILED` 报告保持 `UNRESOLVED`，请检查存储并再次检测。规格和账号能力规则保持不变。

### alpha.11 解码证据一致性

配套 Quality α10。工具超时和启动失败都不能取得发布许可。双轨文件的一条流声称正常退出却缺少结束依据，退出码同时显示异常时，判定为 `UNRESOLVED`。请核对检测工具并重新检测，避免把报告矛盾解释成素材损坏。已有一致的损坏证据仍会阻断。

### alpha.10 清理失败的证据

配套 Quality α9。即使已解码全部帧，检测端因快照清理失败返回的 `INCOMPLETE` 仍无法证明检测成功。正式判定使用 `/evidence` 的结论。平台规则不解释临时文件路径或诊断标记。

### alpha.9 检测依赖

配套 Quality α8，修正长进度行下的解码结束判定。Specs 仍通过 `/evidence` 核对原报告，没有进度原文可供重算。若旧检测工具曾出现异常输出，请先重新检测。平台规则和判定接口保持不变。

### alpha.8 检测依赖

本版锁定 Quality α7 的取消修复。判定接口、动作集合及历史报告要求与 α7 一致。仅使用公开的 `/evidence` 校验结果，调用方取消检测后仍不能用不完整报告取得写入许可。

### alpha.7 远端建稿

若入口需要先上传再独立保存远端草稿，调用方应请求 `['UPLOAD', 'DRAFT']`。还要最终提交时追加 `'SUBMIT'`。检查 `evaluateVerified` 的整体结论和有效窗口，三方证据都须覆盖所选动作。`actions.DRAFT` 单项通过不能证明最终发布，也不能代替批准。

示例配置没有声明 `DRAFT`。旧配置可继续按原动作判定，新增建稿请求会得到 `UNRESOLVED`，有有效禁止时为 `BLOCK`。请为新能力登记有依据的新版本。升级 TypeScript 调用方时检查穷举分支和 `Record<Action, …>`。本地编辑或保存文案不请求该动作。

### alpha.6 规则歧义

同一选择键和修订有多条候选时，只有来源和范围足以明确绑定另一账号，注册表才可排除该候选。例如另一候选声明不同账号，还包含未定义的范围字段，此时不能直接选择通用规则，`resolve` 返回 `AMBIGUOUS`。调用方需要先核实规则来源和适用范围。
