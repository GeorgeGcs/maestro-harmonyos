import { abilityDelegatorRegistry, TestRunner } from '@kit.TestKit'
import { uiAppearance } from '@kit.ArkUI'

export default class ThemeRunner implements TestRunner {
  onPrepare(): void {}

  async onRun(): Promise<void> {
    const delegate = abilityDelegatorRegistry.getAbilityDelegator()
    const params = abilityDelegatorRegistry.getArguments().parameters
    const token = params['-s nonce'] ?? params['nonce'] ?? ''
    // Echo only the host's request id. No ability, location or screen access.
    const request = /^[0-9a-f]{32}$/.test(token) ? token : 'invalid'
    let result = 'unknown'
    try {
      const mode = uiAppearance.getDarkMode()
      if (mode === uiAppearance.DarkMode.ALWAYS_DARK) result = 'dark'
      if (mode === uiAppearance.DarkMode.ALWAYS_LIGHT) result = 'light'
    } catch (_) {}
    try {
      await delegate.finishTest('MAESTRO_THEME_V1:' + request + ':' + result, result === 'unknown' ? 1 : 0)
    } catch (_) {
      console.error('Theme probe could not complete the test.')
    }
  }
}
