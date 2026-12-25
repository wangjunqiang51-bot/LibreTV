import UIKit
import AVKit
import GoogleCast

struct Caption {
    let start: Double
    let end: Double
    let text: String
    init?(_ value: [String:Any]) {
        guard let a = value["start"] as? Double, let b = value["end"] as? Double, let t = value["text"] as? String else { return nil }
        start = a; end = b; text = t
    }
}

final class Cinema: UIViewController, GCKSessionManagerListener, GCKRequestDelegate {
    let url: URL
    let start: Double
    let local: AVPlayer
    var cues: [Caption] = []
    private let caption = UILabel()
    var finished: ((Double, Double) -> Void)?
    private let surface = UIView()
    private let progress = UISlider()
    private let status = UILabel()
    private let toggle = UIButton(type: .system)
    private let layer = AVPlayerLayer()
    private var observer: Any?
    private var itemState: NSKeyValueObservation?
    private var castRequest: GCKRequest?
    private let manager = GCKCastContext.sharedInstance().sessionManager
    private var base: CGFloat = 0
    private var horizontal = false
    private var left = false
    private let originalBrightness = UIScreen.main.brightness
    init(url: URL, title: String, start: Double) {
        self.url = url
        self.start = max(0,start)
        local = AVPlayer(url: url)
        super.init(nibName: nil, bundle: nil)
        self.title = title
    }
    required init?(coder: NSCoder) { fatalError() }
    private var position: Double { local.currentTime().seconds.isFinite ? local.currentTime().seconds : 0 }
    private var duration: Double {
        guard let seconds = local.currentItem?.duration.seconds, seconds.isFinite else { return 0 }
        return seconds
    }
    private func button(_ text: String, _ action: Selector) -> UIButton {
        let b = UIButton(type: .system)
        b.setTitle(text, for: .normal)
        b.addTarget(self, action: action, for: .touchUpInside)
        return b
    }
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        layer.player = local
        surface.layer.addSublayer(layer)
        surface.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(pan(_:))))
        toggle.setTitle("暂停", for: .normal)
        toggle.addTarget(self, action: #selector(playPause), for: .touchUpInside)
        let air = AVRoutePickerView()
        air.tintColor = .white
        air.prioritizesVideoDevices = true
        let cast = GCKUICastButton(frame: .zero)
        cast.tintColor = .white
        let bar = UIStackView(arrangedSubviews: [button("返回", #selector(close)),toggle,air,cast,button("DLNA", #selector(dlna))])
        bar.distribution = .fillEqually
        status.textColor = .white
        status.textAlignment = .center
        status.text = title
        progress.addTarget(self, action: #selector(scrub), for: [.touchUpInside,.touchUpOutside])
        caption.textColor = .white
        caption.textAlignment = .center
        caption.numberOfLines = 3
        let stack = UIStackView(arrangedSubviews: [status,surface,caption,progress,bar])
        stack.axis = .vertical
        view.addSubview(stack)
        stack.translatesAutoresizingMaskIntoConstraints = false
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([stack.topAnchor.constraint(equalTo: safe.topAnchor),stack.bottomAnchor.constraint(equalTo: safe.bottomAnchor),stack.leadingAnchor.constraint(equalTo: safe.leadingAnchor),stack.trailingAnchor.constraint(equalTo: safe.trailingAnchor),bar.heightAnchor.constraint(equalToConstant: 46)])
        manager.add(self)
        itemState = local.currentItem?.observe(\.status, options: [.initial,.new]) { [weak self] item, _ in
            DispatchQueue.main.async {
                guard let self else { return }
                if item.status == .failed { self.status.text = item.error?.localizedDescription ?? "片源无法播放" }
                if item.status == .readyToPlay {
                    if self.start > 0 { self.seek(self.start) }
                    self.local.play()
                }
            }
        }
        observer = local.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] _ in
            guard let self, !self.progress.isTracking, self.duration > 0 else { return }
            let time = self.position
            self.caption.text = self.cues.first { $0.start <= time && time < $0.end }?.text
            self.progress.value = Float(time/self.duration)
        }
        if let session = manager.currentCastSession { send(session) }
    }
    override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); layer.frame = surface.bounds }
    private func seek(_ time: Double) { local.seek(to: CMTime(seconds: max(0,time), preferredTimescale: 600)) }
    @objc private func scrub() { if duration > 0 { seek(Double(progress.value)*duration) } }
    @objc private func playPause() {
        if let client = manager.currentCastSession?.remoteMediaClient, let state = client.mediaStatus?.playerState {
            if state == .playing { client.pause() } else { client.play() }
        } else if local.rate > 0 { local.pause(); toggle.setTitle("播放", for: .normal) }
        else { local.play(); toggle.setTitle("暂停", for: .normal) }
    }
    @objc private func pan(_ gesture: UIPanGestureRecognizer) {
        let delta = gesture.translation(in: surface)
        if gesture.state == .began {
            let v = gesture.velocity(in: surface)
            horizontal = abs(v.x) > abs(v.y)
            left = gesture.location(in: surface).x < surface.bounds.midX
            base = horizontal ? CGFloat(position) : (left ? CGFloat(local.volume) : UIScreen.main.brightness)
        }
        if horizontal {
            guard duration > 0 else { return }
            let target = min(duration,max(0,Double(base + delta.x/max(1,surface.bounds.width)*CGFloat(duration))))
            progress.value = Float(target/duration)
            status.text = String(format: "%d:%02d",Int(target)/60,Int(target)%60)
            if gesture.state == .ended { seek(target) }
        } else {
            let value = max(0,min(1,base-delta.y/max(1,surface.bounds.height)))
            if left { local.volume = Float(value) } else { UIScreen.main.brightness = value }
            status.text = (left ? "音量 " : "亮度 ") + "\(Int(value*100))%"
        }
    }
    func sessionManager(_ sessionManager: GCKSessionManager, didStart session: GCKSession) { if let s = session as? GCKCastSession { send(s) } }
    private func send(_ session: GCKCastSession) {
        let info = GCKMediaInformationBuilder(contentURL: url)
        info.contentType = url.pathExtension.lowercased() == "mp4" ? "video/mp4" : "application/x-mpegURL"
        let metadata = GCKMediaMetadata(metadataType: .movie)
        metadata.setString(title ?? "", forKey: kGCKMetadataKeyTitle)
        info.metadata = metadata
        let load = GCKMediaLoadRequestDataBuilder()
        load.mediaInformation = info.build()
        load.startTime = position > 0 ? position : start
        castRequest = session.remoteMediaClient?.loadMedia(with: load.build())
        castRequest?.delegate = self
    }
    func requestDidComplete(_ request: GCKRequest) { local.pause(); status.text = "电视正在播放" }
    func request(_ request: GCKRequest, didFailWithError error: GCKError) { status.text = error.localizedDescription }
    @objc private func dlna() {
        let box = UIAlertController(title: "DLNA 电视", message: "输入电视的 UPnP 设备描述网址。连接成功后会记住。", preferredStyle: .alert)
        box.addTextField { $0.text = UserDefaults.standard.string(forKey:"renderer"); $0.keyboardType = .URL }
        box.addAction(UIAlertAction(title:"取消",style:.cancel))
        box.addAction(UIAlertAction(title:"投送",style:.default) { [weak self] _ in
            guard let self, let text = box.textFields?.first?.text, let endpoint = URL(string:text) else { return }
            Task { @MainActor in
                do {
                    try await Renderer.play(self.url, description: endpoint)
                    self.local.pause()
                    self.status.text = "已发送到电视"
                    UserDefaults.standard.set(text, forKey:"renderer")
                } catch { self.status.text = error.localizedDescription }
            }
        })
        present(box,animated:true)
    }
    @objc private func close() {
        let remote = manager.currentCastSession?.remoteMediaClient
        let t = remote?.approximateStreamPosition() ?? position
        finished?(t.isFinite ? t : position, duration)
        local.pause()
        dismiss(animated:true)
    }
    deinit {
        if let observer { local.removeTimeObserver(observer) }
        manager.remove(self)
        UIScreen.main.brightness = originalBrightness
    }
}
