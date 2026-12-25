import UIKit
import WebKit
import AVFoundation
import GoogleCast

@main
final class App: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let criteria = GCKDiscoveryCriteria(applicationID: kGCKDefaultMediaReceiverApplicationID)
        GCKCastContext.setSharedInstanceWith(GCKCastOptions(discoveryCriteria: criteria))
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        window = UIWindow(frame: UIScreen.main.bounds)
        window?.rootViewController = Browser()
        window?.makeKeyAndVisible()
        return true
    }
}

final class Browser: UIViewController, WKScriptMessageHandler, WKNavigationDelegate {
    private var web: WKWebView!
    private var site: URL? { UserDefaults.standard.url(forKey: "librarySite") }
    override func viewDidLoad() {
        super.viewDidLoad()
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.userContentController.add(self, name: "librePlayer")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = true
        let change = UIButton(type: .system)
        change.setTitle("LibreTV · 站点设置", for: .normal)
        change.addTarget(self, action: #selector(configure), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [change, web])
        stack.axis = .vertical
        view.backgroundColor = .systemBackground
        view.addSubview(stack)
        stack.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor), stack.leadingAnchor.constraint(equalTo: view.leadingAnchor), stack.trailingAnchor.constraint(equalTo: view.trailingAnchor)])
        if let site { web.load(URLRequest(url: site)) }
    }
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if site == nil && presentedViewController == nil { configure() }
    }
    @objc private func configure() {
        let alert = UIAlertController(title: "LibreTV 网址", message: "输入你平时选片的 HTTPS 网址", preferredStyle: .alert)
        alert.addTextField { field in
            field.keyboardType = .URL
            field.autocapitalizationType = .none
            field.text = self.site?.absoluteString
        }
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "打开", style: .default) { _ in
            let input = alert.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard let url = URL(string: input.contains("://") ? input : "https://" + input), url.scheme == "https", url.host != nil, url.user == nil, url.password == nil else { return }
            UserDefaults.standard.set(url, forKey: "librarySite")
            self.web.load(URLRequest(url: url))
        })
        present(alert, animated: true)
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, let site, origin.protocol == "https", origin.host == site.host, (origin.port == 0 ? 443 : origin.port) == (site.port ?? 443),
              presentedViewController == nil, let body = message.body as? [String: Any],
              let raw = body["url"] as? String, let url = URL(string: raw), ["https","http"].contains(url.scheme ?? ""), let id = body["id"] as? String else { return }
        let player = Cinema(url: url, title: body["title"] as? String ?? "", start: body["position"] as? Double ?? 0)
        player.cues = (body["cues"] as? [[String: Any]] ?? []).compactMap(Caption.init)
        player.finished = { [weak self] position, duration in
            self?.web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent('libre-native-return',{detail:{id,position,duration}}))", arguments: ["id":id,"position":position,"duration":duration], in: nil, in: .page, completionHandler: nil)
        }
        player.modalPresentationStyle = .fullScreen
        present(player, animated: true)
    }
}
