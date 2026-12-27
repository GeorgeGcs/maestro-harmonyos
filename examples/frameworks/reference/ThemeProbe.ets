// Standalone API 20+ Stage demo. Start with a fresh app that follows the system.
import { ConfigurationConstant } from '@kit.AbilityKit'
import { uiAppearance } from '@kit.ArkUI'
import { resourceManager } from '@kit.LocalizationKit'

@Entry
@Component
struct ThemeProbe {
  @State system: string = '未知'
  @State resources: string = '未知'
  @State status: string = '等待读取'
  private initial: string = ''
  private changed: boolean = false
  private timer: number = -1
  private restoreTimer: number = -1

  private refresh(): boolean {
    try {
      const system = uiAppearance.getDarkMode()
      const app = this.getUIContext().getHostContext()?.resourceManager.getConfigurationSync().colorMode
      this.system = system === uiAppearance.DarkMode.ALWAYS_DARK ? '深色' :
        (system === uiAppearance.DarkMode.ALWAYS_LIGHT ? '浅色' : '未知')
      this.resources = app === resourceManager.ColorMode.DARK ? '深色' :
        (app === resourceManager.ColorMode.LIGHT ? '浅色' : '未知')
      return this.system !== '未知' && this.resources !== '未知'
    } catch (_) {
      this.system = '未知'
      this.resources = '未知'
      return false
    }
  }

  aboutToAppear(): void {
    if (this.refresh() && this.system === this.resources) {
      this.initial = this.system
      this.status = '初始读数一致'
    } else {
      this.status = '请检查系统能力和应用初始配置'
    }
  }

  private waitForUpdate(restore: boolean, remaining: number): void {
    clearTimeout(this.timer)
    if (this.refresh() && this.system === this.initial && (this.resources === this.initial) === restore) {
      this.status = restore ? '已恢复初始读数' : '系统未变，应用已切换'
      if (restore) {
        clearTimeout(this.restoreTimer)
        this.changed = false
      }
    } else if (remaining > 0) {
      this.timer = setTimeout(() => { this.waitForUpdate(restore, remaining - 1) }, 100)
    } else {
      this.status = '配置变化未确认'
    }
  }

  private change(restore: boolean): void {
    const app = this.getUIContext().getHostContext()?.getApplicationContext()
    if (!app || !this.initial || (restore && !this.changed)) return
    this.status = '等待读取'
    try {
      if (!restore) {
        this.changed = true
        this.restoreTimer = setTimeout(() => { this.change(true) }, 60000)
      }
      app.setColorMode(restore ? ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET :
        (this.initial === '深色' ? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT :
          ConfigurationConstant.ColorMode.COLOR_MODE_DARK))
      this.waitForUpdate(restore, 30)
    } catch (_) {
      this.status = '配置变化未确认'
    }
  }

  aboutToDisappear(): void {
    clearTimeout(this.timer)
    clearTimeout(this.restoreTimer)
    if (this.changed) {
      this.getUIContext().getHostContext()?.getApplicationContext()
        .setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET)
    }
  }

  build() {
    Column({ space: 16 }) {
      Text('系统设置 ' + this.system).id('theme.system')
      Text('应用资源 ' + this.resources).id('theme.app')
      Text(this.status).id('theme.status')
      Button('仅切换本应用').id('theme.change').enabled(this.status === '初始读数一致')
        .onClick(() => { this.change(false) })
      Button('恢复跟随系统').id('theme.restore').onClick(() => { this.change(true) })
    }.width('100%').height('100%').padding({ top: 64 })
  }
}
