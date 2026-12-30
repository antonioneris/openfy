import UIKit
import Capacitor
import OpenFyCore

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        if #available(iOS 17.0, *) { PlayerIntent.run = OpenFyWidgets.perform }
        return true
    }
}

/// iOS 27 stops an app without scenes. The window comes from Main.storyboard, named in Info.plist.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
}

/// The page, with the plugin of ios/OpenFyCore.
class OpenFyViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(OpenFyOnlinePlugin())
        // The blur iOS puts under the status bar would cover the page's own headers.
        if #available(iOS 26.0, *) { webView?.scrollView.topEdgeEffect.isHidden = true }
    }
}
