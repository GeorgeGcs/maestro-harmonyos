// Two drawing surfaces. The lower one exposes a stable target and a native result label.
@Entry
@Component
struct CanvasProbe {
  private plain: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true))
  private tagged: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true))
  @State private taps: number = 0

  private paint(ctx: CanvasRenderingContext2D, label: string): void {
    ctx.fillStyle = '#1959AB'
    ctx.fillRect(0, 0, 260, 64)
    ctx.fillStyle = '#FFFFFF'
    ctx.font = '20px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, 130, 32)
  }

  build() {
    Column({ space: 18 }) {
      Text('自绘控件对照').fontSize(24)
      Canvas(this.plain)
        .width(260).height(64)
        .onReady(() => this.paint(this.plain, '仅绘制的按钮'))
        .onClick(() => { this.taps += 100 })
      Canvas(this.tagged)
        .id('canvas.add')
        .accessibilityText('自绘增加一次')
        .width(260).height(64)
        .onReady(() => this.paint(this.tagged, '增加一次'))
        .onClick(() => { this.taps += 1 })
      Text('计数 ' + this.taps).id('canvas.count').fontSize(22)
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
