// A fixed-size badge isolates a drawing error from the accessible label.
@Entry
@Component
struct Index {
  @State clipped: boolean = false

  @Builder
  successMark() {
    Stack({ alignContent: Alignment.TopStart }) {
      Stack({ alignContent: Alignment.TopStart }) {
        Stack({ alignContent: Alignment.TopStart }) {
          Row().width(11).height(4).borderRadius(2).backgroundColor('#FFFFFF')
            .rotate({ angle: 45 }).position({ x: 9, y: 21 })
          Row().width(20).height(4).borderRadius(2).backgroundColor('#FFFFFF')
            .rotate({ angle: -45 }).position({ x: 14, y: 18 })
        }.width(42).height(42).borderRadius(21).backgroundColor('#007E61')
      }.width(this.clipped ? 18 : 42).height(42).clip(true)
    }.width(42).height(42)
  }

  build() {
    Column({ space: 18 }) {
      Text('订单详情').fontSize(18).fontWeight(FontWeight.Medium).fontColor('#112B34')
      Column({ space: 12 }) {
        Row({ space: 16 }) {
          this.successMark()
          Text('支付成功').fontSize(21).fontWeight(FontWeight.Medium).fontColor('#12342D')
        }.width(220).height(70).justifyContent(FlexAlign.Center)
          .backgroundColor('#FFFFFF').id('receipt.status')
        Text('¥ 18.00').fontSize(38).fontWeight(FontWeight.Bold).fontColor('#102D36')
        Text('示例订单  ·  仅用于界面测试').fontSize(14).fontColor('#51686D')
      }.width('100%').padding(24).backgroundColor('#FFFFFF').borderRadius(20)
      Button(this.clipped ? '恢复完整图标' : '模拟图标裁切')
        .id('receipt.toggle').backgroundColor('#064E50').width('100%').height(48)
        .onClick(() => { this.clipped = !this.clipped })
    }.width('100%').height('100%').padding({ top: 64, left: 22, right: 22 })
      .backgroundColor('#F2F6F6')
  }
}
