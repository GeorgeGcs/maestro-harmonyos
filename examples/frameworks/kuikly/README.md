# Kuikly 的计数器，什么时候能按 ID 点击

[CounterPage.kt](CounterPage.kt) 中三个 `Text` 同时设置了 `testTag` 和无障碍文本。API 22 模拟器上，截图能看见「计数 0」「增加一次」「切换文案」，普通 UITest 布局只返回三个 `Custom` 节点。`counter.add` 和「增加一次」都匹配不到。对照包只给 `Text` 设置 `testTag` 时也得到同样的结果。

[TaggedCounterPage.kt](TaggedCounterPage.kt) 仍由 Kotlin 管理计数、文案和点击。不同之处在渲染环节。页面将 `labelId` 和 `caption` 传给 [CounterDelegate.ets](CounterDelegate.ets) 注册的 `CounterLabel`，由宿主绘制带 `.id()` 的 ArkUI 文本。三项 ID 和可见文案这次都能读到。

## 接到已有的 Kuikly 鸿蒙工程

1. 按 [Kuikly 鸿蒙接入说明](https://github.com/Tencent-TDS/KuiklyUI/blob/db1479e59d88dff61ca4e82546966ed827613ada/docs/DevGuide/harmony-dev.md) 先跑通自己的 Kotlin/Native 宿主。复制两个 Kotlin 文件到 `commonMain/kotlin/sample/`，确保路由生成器能找到 `MaestroCounter` 和 `TaggedCounter`。
2. 在鸿蒙 `pages/` 下放入 `CounterDelegate.ets`。如果已有 delegate，合并 `CounterLabel` 的注册项，保留已有的模块与回调。使用现有 Native Manager，冷启动分别指定两个入口。以下代码只列出对照包的变化。

```ts
import { CounterDelegate } from './CounterDelegate'

// 在宿主组件中保存 delegate，manager 沿用原工程已初始化的实例
private delegate = new CounterDelegate()

// 在 build() 的容器中
Kuikly({
  pageName: 'TaggedCounter',
  delegate: this.delegate,
  nativeManager: manager
})
```

3. 先用 `MaestroCounter` 保存普通布局，再换成 `TaggedCounter` 保存第二份。前者用来观察当前渲染器是否已提供语义。若能直接定位，就保留原页面。下面两条 Flow 用于已经暴露文字和 ID 的测试包。

```powershell
$bundle = 'org.harmonypanda.maestro.kuikly'
$env:MAESTRO_HARMONYOS_ABILITY = 'EntryAbility'
node examples/frameworks/inspect.mjs --sample kuikly --bundle $bundle --layout plain.json --after tagged.json
& $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" examples/frameworks/flows/counter-text.yaml
& $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" examples/frameworks/flows/counter-id.yaml
```

[设置 CLI 和目标设备](../README.md#先跑一条)。两条用例各自冷启动。ID 用例先按 `counter.add` 点击，切换文案后检查 `Add once`，再按同一个 ID 点击，断言计数是 2。文字用例检查计数从 0 变为 1。

## 本轮覆盖范围

使用 KuiklyUI `2.34.0` 源码和 `@kuikly-open/render` 同版 HAR。这个 HAR 随附的原生库仅有 ARM64，API 22 x86_64 模拟器使用了专门编译的测试宿主。

- 用 SDK 的 x86_64 工具链重编 `core-render-ohos` 原生库。Kotlin 采用鸿蒙工具链 `2.2.21-1.3.0`，目标 `ohosX64`，编译公共源码和鸿蒙实现。
- 在隔离工程中适配 `dladdr` 参数、`Dl_info` 指针类型和 HiLog 导入，显式注册两个页面，用宿主 N-API 入口加载生成的共享库。上述调整只为构建这个测试包。这里不分发引擎、工具链和宿主二进制。
- 本次镜像的 `uitest dumpLayout` 不识别扩展的 `-e` 参数。观察范围是普通布局，不能据此断言所有 Kuikly、无障碍服务和正式包都得到相同结果。

[横竖屏数据及反例](../../../docs/progress/2027-01-01-frameworks/README.md)
