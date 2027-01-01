# 在页面操作之间核对系统主题

`assertLightMode` 和 `assertDarkMode` 读取系统的深浅色设置。应用可以使用自己的颜色模式，页面颜色也可以写死。核对页面最终显示效果时，请另加[截图断言](../visual-regression/README.md)或读取应用显示的[资源模式](../frameworks/README.md#系统主题和应用主题)。

## 安装一次

1. 在 API 20 及以上的 HarmonyOS 测试设备上安装[操作核对样例](../command-lab/README.md)。这里只用它提供可见按钮。自己的 Flow 不依赖这个样例。
2. 用 DevEco Studio 打开 [app](app)，构建 `entry` 的 debug HAP。真机需使用该设备可安装的调试签名。保持包名 `org.harmonypanda.maestro.themeprobe`、模块 `entry` 和 `versionCode` 1000000。这个测试包没有界面，构建后直接安装即可。
3. 从仓库根目录执行下方命令。使用本分支构建的 CLI，把设备 ID 与文件名替换为本地实际值。模拟器允许未签名 debug HAP 时用 `entry-default-unsigned.hap`。

```powershell
$device = '127.0.0.1:5555'
$hap = 'examples/theme-probe/app/entry/build/default/outputs/default/entry-default-signed.hap'
hdc -t $device install $hap
$env:MAESTRO_HARMONYOS_ABILITY = 'EntryAbility'
$env:MAESTRO_HARMONYOS_THEME_PROBE = 'true'
maestro --platform harmonyos --device $device test -- examples/theme-probe/light/theme.yaml
```

系统处于浅色时，运行[浅色用例](light/theme.yaml)。切换为深色并确认后，单独运行[深色用例](dark/theme.yaml)。两份用例的预期互斥，连续运行前需要切换系统设置。没有开启此选项时，驱动会解释如何准备测试包，不会擅自安装或切换系统设置。

## 如何判断读数可信

[ThemeRunner.ets](app/entry/src/main/ets/testrunner/ThemeRunner.ets) 使用 [uiAppearance.getDarkMode](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-references/js-apis-uiappearance/) 读取系统主题，模块没有申请权限。驱动先核对已安装的调试包元数据，再通过 [aa test](https://developer.huawei.com/consumer/en/doc/harmonyos-guides/aa-tool/) 启动这次查询。只有返回码、请求标识、主题值、结束行和 HDC 完成记录均有效，才会比较期望值。预检只读取 API 和安装元数据，不会启动测试。请自行构建并核对安装来源，元数据不能证明安装包的签名归属。

在 API 22 模拟器上，前台应用在调用前后仍持有相同的焦点窗口。系统浅色时，`assertLightMode` 通过，反向断言用于核对错误路径。其他系统的 `aa test` 输出如果不同，读数将被拒绝。`setDarkMode` 和 `toggleDarkMode` 仍不可用。

不用时在当前终端执行 `Remove-Item Env:MAESTRO_HARMONYOS_THEME_PROBE`。确认测试设备上不再需要这个辅助包后，可单独卸载它。

```powershell
hdc -t $device uninstall org.harmonypanda.maestro.themeprobe
```
