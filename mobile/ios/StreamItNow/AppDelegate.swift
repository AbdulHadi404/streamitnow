import AVFoundation
import Engine
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // Sound plays with the silent switch on, like any video app.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default", sessionRole: session.role)
        config.delegateClass = SceneDelegate.self
        return config
    }

    // Deletes what unpinned tabs downloaded. When iOS ends the app without calling this, the engine
    // does it on the next start instead.
    func applicationWillTerminate(_ application: UIApplication) {
        EngineStop()
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let main = WebViewController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.backgroundColor = .appBackground
        window.rootViewController = main
        window.makeKeyAndVisible()
        self.window = window
        connectionOptions.urlContexts.forEach { main.open($0.url) }
    }

    /// Magnet links and .torrent files opened from other apps.
    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        contexts.forEach { main.open($0.url) }
    }
}

extension UIColor {
    static let appBackground = UIColor(red: 11 / 255, green: 12 / 255, blue: 18 / 255, alpha: 1)
    static let appAccent = UIColor(red: 139 / 255, green: 123 / 255, blue: 255 / 255, alpha: 1)
}
