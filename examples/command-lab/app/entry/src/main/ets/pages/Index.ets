@Entry
@Component
struct Index {
  @StorageProp('linkResult') link: string = '普通启动'
  @State singles: number = 0
  @State doubles: number = 0
  @State value: string = ''
  @State wasScrolled: boolean = false
  @State flipped: boolean = false
  @State english: boolean = false
  @State duplicated: boolean = false
  @State chosen: string = '无'
  @State opened: string = '无'

  build() {
    Column({ space: 6 }) {
      Text('Maestro · 操作核对').fontSize(20).fontWeight(FontWeight.Bold)
      Text(this.link).id('launch.result')
      Text('单击 ' + this.singles + ' 双击 ' + this.doubles).id('gesture.result')
      Text(this.wasScrolled ? '已向下滚动' : '列表顶部').id('scroll.result')
      Scroll() {
        Column({ space: 12 }) {
          Text('手势区域').id('gesture.pad').fontSize(18).fontColor(Color.White)
            .width('90%').height(60).backgroundColor('#1858A6').textAlign(TextAlign.Center)
            .gesture(GestureGroup(GestureMode.Exclusive,
              TapGesture({ count: 2 }).onAction(() => { this.doubles++ }),
              TapGesture({ count: 1 }).onAction(() => { this.singles++ })
            ))
          Text('Review27').id('copy.source')
          TextInput({ text: this.value, placeholder: '在这里粘贴' }).id('paste.destination')
            .onChange((text: string) => { this.value = text }).width('92%')
          Text('收到 ' + this.value).id('paste.result')
          Row({ space: 6 }) {
            Button('文案').id('demo.label').onClick(() => { this.english = !this.english })
            Button('换序').id('demo.order').onClick(() => { this.flipped = !this.flipped })
            Button('重名').id('demo.duplicate').onClick(() => { this.duplicated = !this.duplicated })
          }
          Row({ space: 12 }) {
            ForEach(this.flipped ? ['B', 'A'] : ['A', 'B'], (key: string) => {
              Button(this.english ? 'Pick ' + key : '选择 ' + key)
                .id(this.duplicated ? 'row.A' : 'row.' + key)
                .onClick(() => { this.chosen = key })
            }, (key: string) => (this.flipped ? 'changed-' : 'initial-') + key)
          }
          Text('选择结果 ' + this.chosen).id('demo.result')
          Row({ space: 18 }) {
            ForEach(this.flipped ? ['B', 'A'] : ['A', 'B'], (key: string) => {
              Column({ space: 4 }) {
                Text('订单 ' + key)
                Button('查看').id('order.open').onClick(() => { this.opened = key })
              }.id('orderCard' + key)
            }, (key: string) => (this.flipped ? 'reversed-' : 'ordered-') + key)
          }
          Text('当前订单 ' + this.opened).id('order.result')
          ForEach(Array.from({ length: 28 }, (_: number, i: number) => i + 1), (item: number) => {
            Text('滚动示例 ' + item).height(48)
          })
        }.width('100%').padding(10)
      }.width('100%').layoutWeight(1)
      .onScroll((_: number, dy: number) => {
        if (dy > 0 && !this.wasScrolled) this.wasScrolled = true
      })
    }.width('100%').height('100%').padding({ top: 48, bottom: 32 })
  }
}
