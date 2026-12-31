import { ComponentContent } from '@kit.ArkUI'
import {
  IKuiklyViewDelegate, KRAny, KRRenderModuleExportCreator, KRRenderViewExportCreator,
  KuiklyRenderBaseView, KuiklyRenderCallback
} from '@kuikly-open/render'

@Observed
class CounterLabel extends KuiklyRenderBaseView {
  labelId: string = ''
  caption: string = ''

  setProp(key: string, value: KRAny | KuiklyRenderCallback): boolean {
    if (key === 'labelId') {
      this.labelId = value as string
    } else if (key === 'caption') {
      this.caption = value as string
    } else {
      return super.setProp(key, value)
    }
    return true
  }

  createArkUIView(): ComponentContent<KuiklyRenderBaseView> {
    return new ComponentContent<KuiklyRenderBaseView>(
      this.getUIContext() as UIContext, wrapBuilder<[KuiklyRenderBaseView]>(counterContent), this)
  }
}

@Component
struct LabelText {
  @ObjectLink model: CounterLabel

  build() {
    Text(this.model.caption)
      .id(this.model.labelId)
      .fontSize(21)
      .textAlign(TextAlign.Center)
      .width('100%')
      .height('100%')
  }
}

@Builder
function counterContent(model: KuiklyRenderBaseView) {
  LabelText({ model: model as CounterLabel })
}

export class CounterDelegate extends IKuiklyViewDelegate {
  getCustomRenderViewCreatorRegisterMap(): Map<string, KRRenderViewExportCreator> {
    const views = new Map<string, KRRenderViewExportCreator>()
    views.set('CounterLabel', () => new CounterLabel())
    return views
  }

  getCustomRenderModuleCreatorRegisterMap(): Map<string, KRRenderModuleExportCreator> {
    return new Map<string, KRRenderModuleExportCreator>()
  }
}
