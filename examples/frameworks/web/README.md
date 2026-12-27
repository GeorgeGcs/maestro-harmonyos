# 在 ArkWeb 中验证 uni-app 计数页

用开发者自己的调试包加载本地 H5，验证原生 Web 控件、DOM 选择器和业务结果。这个实验不能证明 DCloud 原生宿主或 uni-app x 会以相同方式暴露控件。

## 准备页面

1. 在 Vue 3 版 uni-app 工程中替换 [首页](../uni-app/pages/index/index.vue)。保留 `pages/index/index` 作为首屏，H5 路由用 `hash` 模式。
2. 在 H5 的 `index.html` 头部添加 `<meta name="maestro-webview-id" content="probe-uni">`，与下方示例的 Web 控件 ID 对应。
3. 仅在该 H5 调试工程中使用单文件构建。实测依赖为 `@dcloudio/vite-plugin-uni` 和 `@dcloudio/uni-h5` 同为 `3.0.0-5030920261208001`，Vue 3.4.21、Vite 5.2.8 和 `vite-plugin-singlefile` 2.0.1。

```js
import { defineConfig } from 'vite'
import uni from '@dcloudio/vite-plugin-uni'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  base: './',
  plugins: [uni(), viteSingleFile()],
})
```

执行 `npx --no-install uni build -p h5`。在本轮测试中，直接复制分块资源后 ArkWeb 的本地页面为空白，改成内联 JS 和 CSS 的单个 `index.html` 后才显示计数器。先核实该文件包含文档标记和计数页代码，且没有依赖单独的模块文件。

## 准备调试包

在空白 Stage 工程里，将 [Index.ets](Index.ets) 放到 `entry/src/main/ets/pages/Index.ets`，构建出的网页放到 `entry/src/main/resources/rawfile/index.html`。安装并打开该独立测试包。确认计数为 0，再点击「开启 ArkWeb 调试」。这份页面只供测试，请勿给线上应用开启调试。

按 [ArkWeb 说明](../../arkweb-probe/README.md) 为当前测试包进程建立临时转发，设置 `MAESTRO_HARMONYOS_ARKWEB_PORT` 和 `MAESTRO_HARMONYOS_ARKWEB_BUNDLE`。指定 `MAESTRO_HARMONYOS_ARKWEB_WEBVIEW_ID=probe-uni`，`MAESTRO_HARMONYOS_ARKWEB_PAGE_URL` 使用调试列表中的完整 URL。重启后须重新确认进程和转发。

## 两条用例按顺序运行

在仓库根目录运行。请将 `$cli`、`$device` 和 `$bundle` 替换为本地适配版 CLI、设备和测试包。两次调用之间保持页面前台，不重启应用。

```powershell
& $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" -- examples/frameworks/web/bound-document.yaml
if ($LASTEXITCODE -ne 0) { throw '计数未到 1，停止后续用例' }
& $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" -- examples/frameworks/web/bound-language.yaml
if ($LASTEXITCODE -ne 0) { throw '切换文案后未能计数' }
```

[第一条](bound-document.yaml)按按钮 ID 和中文点击，计数应从 0 到 1。[第二条](bound-language.yaml)切换文案，以原 ID 和 `Add once` 再点一次，计数应到 2。运行结束或中途失败都应移除自己建立的转发，点击「关闭 ArkWeb 调试」并确认按钮恢复为「开启 ArkWeb 调试」。

### 为什么能看到文字，CSS 断言却失败

这里 `counter.value` 是父元素的 ID，计数文字在它的直接子元素上。Maestro 的 `css` 和 `text` 要在同一元素上匹配。第一个用例把查找范围限定为该 ID 元素及其直接子元素。第二个用例专门检查子元素。按钮本身有 ID 和文字，点击只匹配按钮。定位失败时，先看失败步骤附带的布局，注意 ID 和文字分别在哪一层。
