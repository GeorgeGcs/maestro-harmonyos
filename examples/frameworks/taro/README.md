# 用 Taro React 验证文案变化后的点击

[计数页](src/pages/index/index.jsx)有两个按钮。第一个按钮点一下计数加一，第二个把第一个按钮的文字从「增加一次」切为 `Add once`。在本次 C-API 渲染结果中，按钮 ID 在外层的 `Stack` 上，文字在子节点上。实际业务中也要看系统返回的布局，不能要求 ID 和文字一定在同一节点。

## 准备测试包

在本目录的工作副本中运行。`MAESTRO_TARO_PROJECT` 填一份空白 DevEco Stage 工程副本的绝对路径，工程需有 `entry` 模块。Taro 会生成和更新应用文件，请勿指向业务仓库或当前框架仓库。

```powershell
$env:MAESTRO_TARO_PROJECT = (Resolve-Path '..\CounterStage').Path
npm install --legacy-peer-deps --ignore-scripts
npm run build:harmony
```

[构建配置](config/index.js)选择 `harmony_cpp`、Vite 和 React。核对生成工程的 `AppScope/app.json5`、`entry/src/main/module.json5`，设置调试包名和签名。用 DevEco 同步依赖，构建运行到指定设备。先确认可以从桌面打开计数器。

测试工程用 Taro 4.4.0、React 18.3.1 和 Vite 4.5.14。模板生成后，本次按 SDK 检查结果将 `app.ets` 中的 `levelRes` 初始化为 0。ARM64 与 x86_64 所需的动态库不同。我们拿到的 `@taro-oh/library` 包只有 ARM64 版 `libTaroHarmonyLibrary.so`，本次为模拟器从[同版 C-API 渲染库](https://github.com/NervJS/taro-harmony-capi-library/commit/c3bdbdb44e243c2ae47f88f7405f9a6015c4b980)另行编译了 x86_64 版。在调试工程中将该库和 SDK 对应的 `libc++_shared.so` 放入 `entry/libs/x86_64/`。本目录不包含这些二进制。

## 横屏启动时的注意点

有两个早期测试包在横屏启动中断。故障报告都指向生成的 `entry/src/main/ets/pages/index/index.ets`，`avoidAreaChange` 先于布局初始化到达，回调读取未定义对象的 `width`。出现相同错误时，先检查自己的模板和版本。本轮在测试宿主的回调开头补了以下判断，保留原有的后续处理。重新生成工程可能覆盖这处修改。

```ts
if (!this.__layoutSize) {
  const host: oh_window.WindowStage | undefined = AppStorage.get(WINDOW_STATE)
  if (!host) return
  this.__layoutSize = host.getMainWindowSync().getWindowProperties().windowRect
}
```

## 跑两条 Flow

回到框架仓库根目录。照[使用说明](../README.md#先跑一条)设置 CLI 和设备。将下面的包名和 Ability 换成自己安装的值。本次生成的模块名为 `default`，Ability 为 `app`。

```powershell
$bundle = 'org.harmonypanda.maestro.taro'
$env:MAESTRO_HARMONYOS_ABILITY = 'app'
& $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" examples/frameworks/flows/counter-id.yaml
& $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" examples/frameworks/flows/counter-text.yaml
```

ID 用例在切换文案前后各点一次，最后检查「计数 2」。文字用例重新启动应用，点一次后检查「计数 1」并排除旧文案。[横竖屏结果和失败记录](../../../docs/progress/2027-01-01-frameworks/README.md)
