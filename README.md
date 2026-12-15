# media-platform-specs

**媒体平台规格库**

根据平台入口、账号类别、地区和内容类型选取适用规则，用同一份媒体事实和文案判断能否执行，指出具体字段、计量单位、限制和依据。

P0a 预发布版已实现离线判定。内置两个虚构平台，不包含真实平台限额、账号或外发能力。

## 本地验证

使用 Node.js 24，在仓库根目录运行 `npm ci`、`npm test`、`npm pack`。严格编译输出 ESM 与类型声明。无运行时依赖。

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

`facts.video` 和可选的 `facts.cover` 各包含 `{sha256, byteLength, primary, report}`。前三个值来自调用方选定的素材及流，`report` 是对应的 Inspection/v1。用真实检测结果替换空对象即可联调。首版只接受一条主画面及已完整检查的音轨，封面为单帧 PNG、JPEG 或 WebP。未识别的交付范围需要核对。

时间参数用 UTC 毫秒。规则、适配器和账号分别提供证据，缺少必要证据时不放行。显式请求查询或设置 `requireQuery` 时才强制核对查询能力。所有输入为普通 JSON 数据，数值仅限安全整数，精确时长用十进制整数字符串表示分子和正分母。非 JSON 值、非法 Unicode 和丢失精度的数字会抛出类型错误，调用方须停止预检。结果仅解释本次输入。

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
