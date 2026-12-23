import SwiftUI
import WidgetKit

@main
struct ClothoWidgetBundle: WidgetBundle {
    var body: some Widget {
        ClothoTodayWidget()
        ClothoLifeStateWidget()
    }
}
