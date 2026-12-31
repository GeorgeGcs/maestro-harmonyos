import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'

export default class EntryAbility extends UIAbility {
  private accept(want: Want): void {
    const expected = 'mhyamlchecks://demo/status?from=flow&step=2'
    AppStorage.setOrCreate('linkResult', want.uri === expected ? '链接参数正确' : '普通启动')
  }

  onCreate(want: Want, _params: AbilityConstant.LaunchParam): void {
    this.accept(want)
  }

  onNewWant(want: Want, _params: AbilityConstant.LaunchParam): void {
    this.accept(want)
  }

  onWindowStageCreate(stage: window.WindowStage): void {
    stage.getMainWindowSync().setWindowKeepScreenOn(true)
    stage.loadContent('pages/Index')
  }
}
