# LibreTV for iPhone
在 Mac 上安装 Xcode、XcodeGen 和 CocoaPods。在此目录运行 `xcodegen generate` 和 `pod install`，打开 LibreTV.xcworkspace。在 Signing & Capabilities 中选择自己的 Team，必要时更换唯一 Bundle Identifier，选择 iPhone 后 Run。TestFlight 分发需要 Apple Developer 团队签名及 App Store Connect 权限。

首次输入自己的 LibreTV HTTPS 站点。站点需要包含同一版本的原生播放入口。选片后点「全屏播放」。左侧上下调节影片音量，右侧调屏幕亮度，横滑定位。用 AirPlay 或 Cast 图标选择同一网络的接收设备。DLNA 可输入电视公开的 UPnP 设备描述 URL。投送公网上可访问的原始片源，接收器需支持其编码；依赖网页 Cookie 的片源无法直接交给电视。网页已加载的文本轨可用于手机字幕，远端外挂字幕尚未接入。
