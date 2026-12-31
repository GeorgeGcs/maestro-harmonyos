// An app-only test source. No Location Kit calls or permissions.
interface Fix {
  latitude: number
  longitude: number
}

interface RouteSource {
  next(): Fix | undefined
  reset(): void
}

class TestRoute implements RouteSource {
  private readonly points: Fix[] = [
    { latitude: 0.002, longitude: 0.000 },
    { latitude: 0.001, longitude: 0.000 },
    { latitude: 0.000, longitude: 0.000 }
  ]
  private index: number = 0

  next(): Fix | undefined {
    return this.points[this.index++]
  }

  reset(): void {
    this.index = 0
  }
}

@Entry
@Component
struct LocationProbe {
  private source: RouteSource = new TestRoute()
  @State private distance: string = '等待模拟点'
  @State private arrived: boolean = false
  @State private finished: boolean = false

  private advance(): void {
    const point = this.source.next()
    if (!point) {
      this.finished = true
      return
    }
    // The fixture moves due south to (0, 0) along a meridian.
    const meters = Math.round(6371000 * Math.abs(point.latitude) * Math.PI / 180)
    this.distance = '距终点 ' + meters + ' 米'
    this.arrived = meters <= 50
  }

  private reset(): void {
    this.source.reset()
    this.distance = '等待模拟点'
    this.arrived = false
    this.finished = false
  }

  aboutToDisappear(): void {
    this.source.reset()
  }

  build() {
    Column({ space: 14 }) {
      Text('本页使用模拟数据').fontSize(18)
      Text(this.distance).id('route.distance').fontSize(24)
      Text(this.arrived ? '已进入到达范围' : '尚未到达').id('route.status')
      Button('读取下一点').id('route.next').enabled(!this.finished)
        .onClick(() => { this.advance() })
      Button('重置路线').id('route.reset').onClick(() => { this.reset() })
      if (this.finished) {
        Text('路线结束').id('route.end')
      }
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
