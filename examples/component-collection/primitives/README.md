# ComponentCollection 输入、按键与长按

用例从已位于前台的 ComponentCollection 中文首页或单层详情页开始。应用包为 `ohos.samples.componentcollection`，参照的官方源码提交为 `38a78a4aedfbf332ecc5da768b55d28d416474f0`。详情页通过应用内的 `backBtn` 返回，首页须能读到两个底部页签。

2026 年 12 月 3 日，v0.1.5 发行 CLI 在 MRDI-W00 平板（API 26）上的结果如下。

| 用例 | 可以在应用内观察到的变化 | 真机结果 |
|---|---|---|
| [长按菜单](01-longpress-menu.yaml) | 长按前看不到“香蕉”，长按后“香蕉”和“葡萄”同时出现。Back 关闭菜单，原按钮仍可见。 | 首批通过，1 分 12 秒 |
| [多行输入](02-textarea-newline.yaml) | 聚焦 `textarea_001`，输入两行后，在同一控件 ID 上断言完整字符串含 LF。 | 首批导航失败，修订导航后通过，1 分 17 秒 |
| [搜索框按键](03-search-keys.yaml) | Backspace 删除末位 Z；Enter 后 `onSubmit` 更新为 `m42keys`；Back 返回目录，搜索框消失。 | 首批通过，1 分 38 秒 |
| [精确删除 50 字符](04-erase-50.yaml) | 先断言输入框完整接收 57 个字符。执行 `eraseText: 50` 后必须精确留下 `keep42-`。 | 首批导航失败，修订导航后通过，2 分钟 |

首批 4 条中通过 2 条。两个 TextArea 用例原先在已展开的“文本与输入”上又点击了一次，收起分类后找不到子项，输入步骤未执行。修订后的导航先检查同组的 TextInput 子项，再决定是否展开分类；这两条在同一次重跑中通过，原生会话正常释放。

源码中的 `MenuSample.ets` 将菜单绑定到长按事件，`SearchSample.ets` 分别展示输入值和提交值，`TextAreaSample.ets` 提供多行输入框。其他输入法、按键和设备可复用相同方法，另行验证页面效果。
