# uni-app x 的按钮和输入框，运行后怎么找

[计数器源码](pages/index/index.uvue)里给“增加一次”写了 `id="counter.add"`。本例在 Vue 渲染结果里能按 `counter.add` 找到按钮。把同一页面装进鸿蒙宿主后，系统控件树里只找到一次“增加一次”，没有找到这个 ID。

## 先看实际页面

用自己的 uni-app x 工程保留 `pages/index/index` 路由，换入上面的页面，按 [DCloud 的鸿蒙开发说明](https://doc.dcloud.net.cn/uni-app-x/app-harmony/index.html)构建并安装。以下用例运行在独立鸿蒙应用内，不依赖网页调试端口。首次打开前处理好应用引导和输入法初始化。请用测试设备，备注中只输入固定的样例数据。

在仓库根目录设置 `$cli`、`$device`、`$bundle` 为 CLI 可执行文件路径、设备标识和测试应用包名。先在应用首页按[布局检查方法](../README.md)取得 UITest 布局，再查看计数。

```powershell
node examples/frameworks/inspect.mjs --sample uni-app-x --bundle $bundle --layout ./before.json
```

本次在 API 22 模拟器读取到属于样例窗口的 50 个节点。10 个源码 ID 在 `id` 和 `key` 中的精确命中数都是 0。按钮文字在 `Text` 子节点中，输入框的 `hint` 为“填写备注”。输入框当次返回的数字标识是 `28`，它和页面里写的 `reference` 没有稳定映射。

## 分别执行四个场景

```powershell
$samples = 'examples/frameworks'
foreach ($case in @('flows/counter-text', 'uni-app-x/change-text', 'uni-app-x/state-text', 'uni-app-x/input')) {
    & $cli --platform harmonyos --device $device test -e "BUNDLE_ID=$bundle" "$samples/$case.yaml"
    if ($LASTEXITCODE) { throw "$case 执行失败" }
}
```

| 用例 | 在页面上核对的结果 | 此次耗时 |
| --- | --- | ---: |
| [文字点击](../flows/counter-text.yaml) | 点击一次后显示“计数 1”，“计数 0”消失 | 50.218 秒 |
| [切换文案](change-text.yaml) | 先点击中文标题，切换后点击“Add once”，计数从 0 到 1 再到 2 | 77.298 秒 |
| [切换可用性](state-text.yaml) | 禁用后点“提交”，计数仍为 0。重新启用再点一次，计数变为 1 | 79.262 秒 |
| [输入、收键盘、保存](input.yaml) | 按输入提示定位，保存后显示“已保存 Maestro22”，初始值消失 | 54.486 秒 |

每条单独启动 CLI，计时到进程退出。四条都使用 HDC 读取布局，各有一条通过的 JUnit 记录、一张结果截图和已完成的会话清理记录。这些是单次样例数据，不作性能对比。

## 结果能说明什么

- **可用性看业务结果。** 样例的提交函数还会判断 `ready`。禁用时计数保持不变，可能是控件拦截了点击，也可能是处理函数返回。这个验证不能代替 `enabled: false` 断言。
- **按 ID 运行有前提。** 应用导出了稳定 ID 时，仍可使用[按 ID 点击](../flows/counter-id.yaml)和[取控件状态](../flows/button-state.yaml)。本次单独运行这两条对照，前者在点击 `counter.add` 时找不到目标，后者在初始断言 `testButton` 时失败，未进入切换步骤。两个负例都有失败截图、JUnit 和已完成的清理记录。测试框架不会把失败的 ID 选择器改成坐标或相似文案。
- **编译验证与设备验证分开。** [check-vdom.mjs](check-vdom.mjs) 检查编译产物的标识、回调和数据变化。它不会触发系统输入法，无法证明真实控件可以点击。

本次用 HBuilderX 5.39.2026120809 提供的鸿蒙工程模板、DCloud 编译包 `3.0.0-5030920261208001`、Vue 3.4.21 和鸿蒙运行库 5.38.2026112501。测试应用使用 release 构建，安装在 HarmonyOS 6.0.0 API 22 x86_64 模拟器。debug 构建在这台模拟器上三次启动均被系统记录为 `LIFECYCLE_TIMEOUT`，没有计入四条用例。尚未验证物理设备、其他运行库和渲染模式。
