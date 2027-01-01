# 比对 ComponentCollection 的第一个页签

[只比较图标](../../docs/visual-calibration.md#只比较图标)提供同一个页签的 3 张实际裁剪图，下载源码后可离线复算。下面的用例每次新建基准，请使用默认的整图比较。

[stable-tab.yaml](stable-tab.yaml) 适合先验证截图裁剪、路径解析和比对能否工作。打开 [ComponentCollection](../component-collection/README.md)，回到首页第一个页签，等动画结束。用例不切换应用、不清数据。

在仓库根目录设置好 [CLI 和 HDC](../../docs/user-guide.md)，将 `YOUR_DEVICE_ID` 换成设备标识。第一条命令使用 v0.2.0 CLI 做离线检查，第二条才会在设备上运行。

```powershell
$cli = '.\.upstream\maestro\maestro-cli\build\install\maestro\bin\maestro.bat'
$flow = '.\examples\visual-regression\stable-tab.yaml'
& $cli --platform harmonyos harmonyos-check --format json -- $flow
& $cli --platform harmonyos --device YOUR_DEVICE_ID test --test-output-dir .\artifacts\visual-tab $flow
```

用例先保存 `tabBar0` 的画面，再抓取同一控件做比对。运行前没有 `first-tab.png`，因此检查器会提示要等本次截图生成。不要把同名图片放在这个 YAML 旁边，Maestro 会优先读取预先存在的文件。两次取图都在本次运行内完成，这只能检查短时间内画面是否一致。

## 文字通过，比图失败

[支付结果示例](receipt/README.md)有一个会裁掉部分图标的开关。用同一张基准图分别检查正常、裁切和还原后的页面，可以看出单独检查“支付成功”会漏掉哪类问题。

## 改成跨版本回归

1. 在认可的应用版本上运行一次。在本次输出目录的 `takeScreenshot/` 下找到 `first-tab.png`，确认截图只包含目标页签，手动将其复制到自己测试目录的 `approved/first-tab.png`。
2. 在自己的测试目录建立 `compare.yaml`，内容如下。省去 `takeScreenshot` 后，新运行不会自行产生可替代的基准图。
3. 用相同设备、显示设置、主题及语言打开待测版本。把上面的 `$flow` 指向 `compare.yaml`，另选新的输出目录，再执行检查和测试。

```yaml
appId: ohos.samples.componentcollection
---
- assertVisible:
    id: tabBar0
- assertScreenshot:
    path: approved/first-tab.png
    cropOn:
      id: tabBar0
    thresholdPercentage: 99
```

回归失败时按[视觉证据说明](../../docs/flow-check.md#一次视觉回归)检查画面和尺寸。需要更新基准时，保留旧图和对应的应用提交，单独审核图片差异。CI 和 Agent 交接场景请把 `approved/` 放在本次声明的源码根目录内。
