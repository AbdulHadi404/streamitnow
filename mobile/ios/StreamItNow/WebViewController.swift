import Engine
import UIKit
import WebKit

/// Hosts the shared web UI (public/mobile.html), served by the engine on 127.0.0.1. The page sends
/// messages through window.webkit.messageHandlers.app; the app answers through window.appEvent().
final class WebViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate {
    private var web: WKWebView!
    private var origin: String?
    private var ready = false
    private var pending: [(String, [String: Any])] = []

    override func loadView() {
        let config = WKWebViewConfiguration()
        // Cookies, storage and cache stay in memory; the engine keeps what pinned tabs need.
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.userContentController.add(WeakHandler(self), name: "app")

        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = .appBackground
        web.scrollView.backgroundColor = .appBackground
        web.scrollView.contentInsetAdjustmentBehavior = .never // the page handles the safe areas
        web.scrollView.bounces = false
        #if DEBUG
        if #available(iOS 16.4, *) { web.isInspectable = true }
        #endif
        view = web
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        startEngine()
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    private func startEngine() {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        var dir = support.appendingPathComponent("engine", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)

        let path = dir.path
        DispatchQueue.global(qos: .userInitiated).async {
            #if DEBUG
            EngineSetTest(true) // sample videos on the home screen
            #endif
            var port = 0
            var error: NSError?
            let ok = EngineStart(path, &port, &error)
            DispatchQueue.main.async {
                guard ok, port > 0 else {
                    self.showError(error?.localizedDescription ?? "The engine did not start.")
                    return
                }
                let origin = "http://127.0.0.1:\(port)"
                self.origin = origin
                self.web.load(URLRequest(url: URL(string: origin + "/mobile.html")!))
            }
        }
    }

    private func showError(_ text: String) {
        let alert = UIAlertController(title: "StreamItNow", message: text, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        present(alert, animated: true)
    }

    // MARK: page -> app

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let origin, isEngine(message.frameInfo.securityOrigin, origin),
              let msg = message.body as? [String: Any], let type = msg["type"] as? String else { return }
        switch type {
        case "ready":
            ready = true
            let queued = pending
            pending.removeAll()
            queued.forEach { send($0.0, $0.1) }
        case "play":
            play(msg, origin: origin)
        default:
            break
        }
    }

    private func isEngine(_ o: WKSecurityOrigin, _ origin: String) -> Bool {
        "\(o.protocol)://\(o.host):\(o.port)" == origin
    }

    private func play(_ msg: [String: Any], origin: String) {
        guard presentedViewController == nil,
              let urlString = msg["url"] as? String, urlString.hasPrefix(origin + "/stream/"),
              let url = URL(string: urlString) else { return }
        let subtitles: [PlayerViewController.Subtitle] = (msg["subtitles"] as? [[String: Any]] ?? []).compactMap {
            guard let s = $0["url"] as? String, s.hasPrefix(origin + "/stream/"), let u = URL(string: s) else { return nil }
            return .init(name: $0["name"] as? String ?? "", url: u)
        }
        let key = msg["key"] as? String ?? ""
        let tab = msg["tab"] as? String ?? ""
        let player = PlayerViewController(url: url, title: msg["title"] as? String ?? "",
                                          start: msg["start"] as? Double ?? 0, subtitles: subtitles)
        player.onClose = { [weak self] position, duration in
            self?.send("playerClosed", ["key": key, "tab": tab, "position": position, "duration": duration])
        }
        present(player, animated: true)
    }

    // MARK: app -> page

    /// Calls window.appEvent(type, data) in the page, once it's ready.
    private func send(_ type: String, _ data: [String: Any]) {
        guard ready else {
            pending.append((type, data))
            return
        }
        guard let json = try? JSONSerialization.data(withJSONObject: data),
              let typeJSON = try? JSONSerialization.data(withJSONObject: [type]) else { return }
        let args = String(decoding: typeJSON, as: UTF8.self).dropFirst().dropLast()
        web.evaluateJavaScript("window.appEvent && appEvent(\(args), \(String(decoding: json, as: UTF8.self)))")
    }

    /// A magnet link or a .torrent file from another app.
    func open(_ url: URL) {
        if url.scheme?.lowercased() == "magnet" {
            send("open", ["input": url.absoluteString])
            return
        }
        guard url.isFileURL else { return }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url), data.count < 20 * 1024 * 1024 else { return }
        send("open", ["base64": data.base64EncodedString()])
        // Files handed over through the Inbox folder are copies; don't keep them.
        if url.path.contains("/Inbox/") { try? FileManager.default.removeItem(at: url) }
    }

    // MARK: navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url?.absoluteString ?? ""
        if url == "about:blank" || url == "about:srcdoc" || (origin.map { url.hasPrefix($0 + "/") } ?? false) {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    // iOS can end the page's process while the app is in the background; reload it (tabs come back from the engine).
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        ready = false
        if let origin { webView.load(URLRequest(url: URL(string: origin + "/mobile.html")!)) }
    }
}

/// WKUserContentController keeps its handlers alive; this avoids a retain cycle with the controller.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(c, didReceive: message)
    }
}
