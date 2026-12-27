// Native control for checking the Flow and device setup with the same visible labels.
@Entry
@Component
struct Index {
  @State count: number = 0
  @State english: boolean = false
  @State reversed: boolean = false
  @State last: string = '无'
  @State ready: boolean = true

  build() {
    Column({ space: 8 }) {
      Text('ArkUI 对照页')
      Text('计数 ' + this.count).id('counter.value').fontSize(24)
      Button(this.english ? 'Add once' : '增加一次')
        .id('counter.add')
        .onClick(() => { this.count++ })
      Button('切换文案').id('counter.language').onClick(() => { this.english = !this.english })
      Button('交换顺序').id('rows.swap').onClick(() => { this.reversed = !this.reversed })
      Row({ space: 12 }) {
        ForEach(this.reversed ? ['B', 'A'] : ['A', 'B'], (key: string) => {
          Button('选择').id('row.' + key).onClick(() => { this.last = key })
        }, (key: string) => (this.reversed ? 'new-' : 'old-') + key)
      }
      Text('已选 ' + this.last).id('rows.last')
      Button('切换可用性').onClick(() => { this.ready = !this.ready })
      Button('提交').id('testButton').enabled(this.ready)
        .onClick(() => { this.count++ })
      Button('禁用示例').id('counter.disabled').enabled(false)
      Button('＋').accessibilityText('语义计数').onClick(() => { this.count++ })
    }.width('100%').height('100%').padding({ top: 32 })
  }
}
