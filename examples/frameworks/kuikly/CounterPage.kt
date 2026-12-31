package sample

import com.tencent.kuikly.core.annotations.Page
import com.tencent.kuikly.core.base.ViewBuilder
import com.tencent.kuikly.core.pager.Pager
import com.tencent.kuikly.core.reactive.handler.observable
import com.tencent.kuikly.core.views.Text

@Page("MaestroCounter")
internal class CounterPage : Pager() {
    private var count by observable(0)
    private var english by observable(false)

    override fun body(): ViewBuilder {
        val page = this
        return {
            attr { allCenter() }
            Text {
                attr {
                    text("计数 ${page.count}")
                    accessibility("计数 ${page.count}")
                    fontSize(23f)
                    testTag("counter.value")
                }
            }
            Text {
                attr {
                    text(if (page.english) "Add once" else "增加一次")
                    accessibility(if (page.english) "Add once" else "增加一次")
                    fontSize(21f)
                    marginTop(32f)
                    testTag("counter.add")
                }
                event { click { page.count += 1 } }
            }
            Text {
                attr {
                    text("切换文案")
                    accessibility("切换文案")
                    fontSize(21f)
                    marginTop(32f)
                    testTag("counter.language")
                }
                event { click { page.english = !page.english } }
            }
        }
    }
}
