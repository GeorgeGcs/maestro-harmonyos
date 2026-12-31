package sample

import com.tencent.kuikly.core.annotations.Page
import com.tencent.kuikly.core.base.ComposeAttr
import com.tencent.kuikly.core.base.ComposeEvent
import com.tencent.kuikly.core.base.DeclarativeBaseView
import com.tencent.kuikly.core.base.ViewBuilder
import com.tencent.kuikly.core.pager.Pager
import com.tencent.kuikly.core.reactive.handler.observable

private class LabelAttr : ComposeAttr() {
    fun label(id: String, caption: String) {
        "labelId" with id
        "caption" with caption
        width(216f)
        height(48f)
    }
}

private class NativeLabel : DeclarativeBaseView<LabelAttr, ComposeEvent>() {
    override fun createAttr() = LabelAttr()
    override fun createEvent() = ComposeEvent()
    override fun viewName() = "CounterLabel"
}

@Page("TaggedCounter")
internal class TaggedCounterPage : Pager() {
    private var count by observable(0)
    private var english by observable(false)

    override fun body(): ViewBuilder {
        val page = this
        return {
            attr { allCenter() }
            addChild(NativeLabel()) {
                attr { label("counter.value", "计数 ${page.count}") }
            }
            addChild(NativeLabel()) {
                attr {
                    label("counter.add", if (page.english) "Add once" else "增加一次")
                    marginTop(24f)
                }
                event { click { page.count += 1 } }
            }
            addChild(NativeLabel()) {
                attr {
                    label("counter.language", "切换文案")
                    marginTop(24f)
                }
                event { click { page.english = !page.english } }
            }
        }
    }
}
