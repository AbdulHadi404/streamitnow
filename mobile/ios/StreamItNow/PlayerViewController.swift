import MobileVLCKit
import UIKit

/// Plays one file from the engine with libVLC, which handles MKV, HEVC, AC3/DTS and embedded subtitles.
final class PlayerViewController: UIViewController, VLCMediaPlayerDelegate, UIGestureRecognizerDelegate {
    struct Subtitle {
        let name: String
        let url: URL
    }

    var onClose: ((_ position: Double, _ duration: Double) -> Void)?

    private let url: URL
    private let titleText: String
    private let start: Double
    private let subtitles: [Subtitle]
    private let subNames: [String]

    private let player = VLCMediaPlayer()
    private let videoHost = UIView()
    private let video = UIView()
    private let controls = UIView()
    private let spinner = UIActivityIndicatorView(style: .large)
    private let playButton = UIButton(type: .system)
    private let slider = UISlider()
    private let timeLabel = UILabel()
    private let durationLabel = UILabel()
    private let errorLabel = UILabel()
    private let topShade = CAGradientLayer()
    private let bottomShade = CAGradientLayer()

    private var wantPlay = true
    private var seeking = false
    private var fill = false
    private var crop: UnsafeMutablePointer<CChar>?
    private var lastTick = Date()
    private var lastTime: Int32 = -1
    private var waitTimer: Timer?
    private var hideWork: DispatchWorkItem?
    private var closed = false
    // Subtitle files are loaded when picked, so the menu names stay in order.
    private var subIds: [Int: Int32] = [:]
    private var pendingSub: (index: Int, before: Set<Int32>)?

    init(url: URL, title: String, start: Double, subtitles: [Subtitle]) {
        self.url = url
        self.titleText = title
        self.start = start
        self.subtitles = subtitles
        self.subNames = subtitles.map { PlayerViewController.subtitleLabel($0.name, video: title) }
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError() }

    deinit { free(crop) }

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        UIDevice.current.userInterfaceIdiom == .pad ? .all : .landscape
    }
    override var preferredInterfaceOrientationForPresentation: UIInterfaceOrientation { .landscapeRight }

    // MARK: layout

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black

        // libVLC adds its own tap recognizer to the drawable's parent; this host keeps it away from ours.
        videoHost.isUserInteractionEnabled = false
        add(videoHost, fill: true)
        video.backgroundColor = .black
        video.frame = videoHost.bounds
        video.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        videoHost.addSubview(video)
        let tap = UITapGestureRecognizer(target: self, action: #selector(toggleControls))
        tap.delegate = self
        view.addGestureRecognizer(tap)

        add(controls, fill: true)
        topShade.colors = [UIColor.black.withAlphaComponent(0.7).cgColor, UIColor.clear.cgColor]
        bottomShade.colors = [UIColor.clear.cgColor, UIColor.black.withAlphaComponent(0.7).cgColor]
        controls.layer.addSublayer(topShade)
        controls.layer.addSublayer(bottomShade)

        let back = iconButton("chevron.backward", #selector(close))
        let title = UILabel()
        title.text = titleText
        title.textColor = .white
        title.font = .systemFont(ofSize: 17, weight: .medium)
        title.lineBreakMode = .byTruncatingMiddle
        let top = UIStackView(arrangedSubviews: [back, title])
        top.spacing = 8
        top.alignment = .center

        let rewind = iconButton("gobackward.10", #selector(rewindTapped), size: 30)
        let forward = iconButton("goforward.10", #selector(forwardTapped), size: 30)
        playButton.setImage(UIImage(systemName: "pause.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 44)), for: .normal)
        playButton.tintColor = .white
        playButton.addTarget(self, action: #selector(playTapped), for: .touchUpInside)
        let middle = UIStackView(arrangedSubviews: [rewind, playButton, forward])
        middle.spacing = 56
        middle.alignment = .center

        for label in [timeLabel, durationLabel] {
            label.textColor = .white
            label.font = .monospacedDigitSystemFont(ofSize: 14, weight: .regular)
            label.text = "0:00"
            label.setContentHuggingPriority(.required, for: .horizontal)
        }
        slider.minimumTrackTintColor = .appAccent
        slider.maximumTrackTintColor = UIColor.white.withAlphaComponent(0.3)
        slider.addTarget(self, action: #selector(seekStarted), for: .touchDown)
        slider.addTarget(self, action: #selector(seekMoved), for: .valueChanged)
        slider.addTarget(self, action: #selector(seekEnded), for: [.touchUpInside, .touchUpOutside, .touchCancel])
        let audio = iconButton("waveform", #selector(audioTapped))
        let subs = iconButton("captions.bubble", #selector(subtitlesTapped))
        let aspect = iconButton("arrow.up.left.and.arrow.down.right", #selector(aspectTapped))
        let bottom = UIStackView(arrangedSubviews: [timeLabel, slider, durationLabel, audio, subs, aspect])
        bottom.spacing = 12
        bottom.alignment = .center

        for v in [top, middle, bottom] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            controls.addSubview(v)
        }
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            top.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 12),
            top.trailingAnchor.constraint(lessThanOrEqualTo: guide.trailingAnchor, constant: -12),
            top.topAnchor.constraint(equalTo: guide.topAnchor, constant: 8),
            middle.centerXAnchor.constraint(equalTo: controls.centerXAnchor),
            middle.centerYAnchor.constraint(equalTo: controls.centerYAnchor),
            bottom.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            bottom.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -12),
            bottom.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -8),
        ])

        spinner.color = .white
        spinner.hidesWhenStopped = true
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(spinner)
        errorLabel.textColor = .white
        errorLabel.text = "This file could not be played."
        errorLabel.isHidden = true
        errorLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(errorLabel)
        NSLayoutConstraint.activate([
            spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            errorLabel.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            errorLabel.topAnchor.constraint(equalTo: spinner.bottomAnchor, constant: 48),
        ])

        startPlayback()
        bump()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let b = controls.bounds
        topShade.frame = CGRect(x: 0, y: 0, width: b.width, height: 110)
        bottomShade.frame = CGRect(x: 0, y: b.height - 120, width: b.width, height: 120)
        if fill { applyFill() }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        UIApplication.shared.isIdleTimerDisabled = true
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        UIApplication.shared.isIdleTimerDisabled = false
    }

    private func add(_ v: UIView, fill: Bool) {
        v.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(v)
        NSLayoutConstraint.activate([
            v.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            v.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            v.topAnchor.constraint(equalTo: view.topAnchor),
            v.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }

    private func iconButton(_ symbol: String, _ action: Selector, size: CGFloat = 20) -> UIButton {
        let b = UIButton(type: .system)
        b.setImage(UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: size)), for: .normal)
        b.tintColor = .white
        b.addTarget(self, action: action, for: .touchUpInside)
        b.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        b.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        return b
    }

    // MARK: playback

    private func startPlayback() {
        let media = VLCMedia(url: url)
        media.addOption(":network-caching=3000")
        if start > 1 { media.addOption(":start-time=\(start)") }
        player.media = media
        player.drawable = video
        player.delegate = self
        player.play()
        spinner.startAnimating()
        waitTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.updateWaiting() }
    }

    private func updateWaiting() {
        let opening = player.state == .opening || player.state == .buffering && lastTime < 0
        let stalled = wantPlay && player.state != .paused && player.state != .error && Date().timeIntervalSince(lastTick) > 1.5
        let waiting = (opening || stalled) && errorLabel.isHidden
        if waiting { spinner.startAnimating() } else { spinner.stopAnimating() }
        playButton.alpha = waiting ? 0 : 1
    }

    func mediaPlayerTimeChanged(_ aNotification: Notification) {
        let t = player.time.intValue
        if t != lastTime {
            lastTime = t
            lastTick = Date()
        }
        let length = player.media?.length.intValue ?? 0
        durationLabel.text = Self.format(length)
        if !seeking {
            timeLabel.text = Self.format(t)
            if length > 0 { slider.value = Float(t) / Float(length) }
        }
    }

    func mediaPlayerStateChanged(_ aNotification: Notification) {
        switch player.state {
        case .playing:
            setPlayIcon(playing: true)
        case .paused:
            setPlayIcon(playing: false)
            showControls(true)
        case .ended:
            close()
        case .error:
            errorLabel.isHidden = false
            spinner.stopAnimating()
            showControls(true)
        case .esAdded:
            resolvePendingSubtitle()
        default:
            break
        }
    }

    private func setPlayIcon(playing: Bool) {
        playButton.setImage(UIImage(systemName: playing ? "pause.fill" : "play.fill",
                                    withConfiguration: UIImage.SymbolConfiguration(pointSize: 44)), for: .normal)
    }

    @objc private func playTapped() {
        if player.isPlaying {
            wantPlay = false
            player.pause()
        } else {
            wantPlay = true
            lastTick = Date()
            player.play()
        }
        bump()
    }

    @objc private func rewindTapped() { skip(-10) }
    @objc private func forwardTapped() { skip(10) }

    private func skip(_ seconds: Int32) {
        lastTick = Date()
        if seconds < 0 { player.jumpBackward(-seconds) } else { player.jumpForward(seconds) }
        bump()
    }

    @objc private func seekStarted() {
        seeking = true
        hideWork?.cancel()
    }

    @objc private func seekMoved() {
        let length = player.media?.length.intValue ?? 0
        if length > 0 { timeLabel.text = Self.format(Int32(Float(length) * slider.value)) }
    }

    @objc private func seekEnded() {
        seeking = false
        lastTick = Date()
        player.position = slider.value
        bump()
    }

    @objc private func aspectTapped() {
        fill.toggle()
        applyFill()
        bump()
    }

    /// Fill crops the video to the screen's shape; fit shows all of it.
    private func applyFill() {
        free(crop)
        crop = nil
        if fill {
            let size = view.bounds.size
            crop = strdup("\(Int(size.width)):\(Int(size.height))")
        }
        player.videoCropGeometry = crop
    }

    @objc private func close() {
        guard !closed else { return }
        closed = true
        waitTimer?.invalidate()
        let position = Double(player.time.intValue) / 1000
        let duration = Double(player.media?.length.intValue ?? 0) / 1000
        player.delegate = nil
        player.stop()
        onClose?(max(0, position), max(0, duration))
        dismiss(animated: true)
    }

    // MARK: controls

    @objc private func toggleControls() {
        showControls(controls.isHidden)
    }

    private func showControls(_ show: Bool) {
        controls.isHidden = !show
        hideWork?.cancel()
        if show { bump() }
    }

    /// Keeps the controls up for a few more seconds while playing.
    private func bump() {
        controls.isHidden = false
        hideWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.player.isPlaying, !self.seeking, self.presentedViewController == nil else { return }
            self.controls.isHidden = true
        }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5, execute: work)
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    // Taps on the buttons and the slider belong to them.
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        !(touch.view is UIControl)
    }

    // MARK: tracks

    @objc private func audioTapped() {
        let names = player.audioTrackNames.compactMap { $0 as? String }
        let ids = player.audioTrackIndexes.compactMap { ($0 as? NSNumber)?.int32Value }
        let sheet = UIAlertController(title: "Audio", message: names.isEmpty ? "No audio tracks" : nil, preferredStyle: .actionSheet)
        for (name, id) in zip(names, ids) where id != -1 {
            let action = UIAlertAction(title: name, style: .default) { [weak self] _ in self?.player.currentAudioTrackIndex = id }
            action.setValue(id == player.currentAudioTrackIndex, forKey: "checked")
            sheet.addAction(action)
        }
        showSheet(sheet)
    }

    /// Off, the file's own subtitle tracks, then the subtitle files in the torrent.
    @objc private func subtitlesTapped() {
        resolvePendingSubtitle()
        let current = player.currentVideoSubTitleIndex
        let names = player.videoSubTitlesNames.compactMap { $0 as? String }
        let ids = player.videoSubTitlesIndexes.compactMap { ($0 as? NSNumber)?.int32Value }
        let loaded = Set(subIds.values)
        let sheet = UIAlertController(title: "Subtitles", message: nil, preferredStyle: .actionSheet)
        let off = UIAlertAction(title: "Off", style: .default) { [weak self] _ in self?.player.currentVideoSubTitleIndex = -1 }
        off.setValue(current == -1, forKey: "checked")
        sheet.addAction(off)
        for (name, id) in zip(names, ids) where id != -1 && !loaded.contains(id) {
            let action = UIAlertAction(title: name, style: .default) { [weak self] _ in self?.player.currentVideoSubTitleIndex = id }
            action.setValue(id == current, forKey: "checked")
            sheet.addAction(action)
        }
        for (i, sub) in subtitles.enumerated() {
            let action = UIAlertAction(title: subNames[i], style: .default) { [weak self] _ in self?.pickSubtitleFile(i, sub) }
            action.setValue(subIds[i] == current, forKey: "checked")
            sheet.addAction(action)
        }
        if sheet.actions.count == 1 { sheet.message = "No subtitles" }
        showSheet(sheet)
    }

    private func pickSubtitleFile(_ index: Int, _ sub: Subtitle) {
        if let id = subIds[index] {
            player.currentVideoSubTitleIndex = id
            return
        }
        let before = Set(player.videoSubTitlesIndexes.compactMap { ($0 as? NSNumber)?.int32Value })
        pendingSub = (index, before)
        player.addPlaybackSlave(sub.url, type: .subtitle, enforce: true)
    }

    /// Finds the track libVLC made for the subtitle file being loaded.
    private func resolvePendingSubtitle() {
        guard let pending = pendingSub else { return }
        let now = Set(player.videoSubTitlesIndexes.compactMap { ($0 as? NSNumber)?.int32Value })
        if let id = now.subtracting(pending.before).subtracting([-1]).first {
            subIds[pending.index] = id
            pendingSub = nil
        }
    }

    private func showSheet(_ sheet: UIAlertController) {
        sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.maxX - 120, y: view.bounds.maxY - 60, width: 1, height: 1)
        hideWork?.cancel()
        present(sheet, animated: true) { [weak self] in self?.bump() }
    }

    // MARK: helpers

    static func format(_ ms: Int32) -> String {
        let s = max(0, Int(ms) / 1000)
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }

    /// "Movie.en.srt" next to "Movie.mp4" becomes "English"; anything else keeps its file name.
    static func subtitleLabel(_ file: String, video: String) -> String {
        let name = (file as NSString).deletingPathExtension
        let base = (video as NSString).deletingPathExtension
        if !base.isEmpty, name.lowercased().hasPrefix(base.lowercased()), name.count > base.count {
            let rest = String(name.dropFirst(base.count)).trimmingCharacters(in: CharacterSet(charactersIn: " ._-"))
            if rest.count >= 2, rest.count <= 3, rest.allSatisfy({ $0.isLetter }),
               let lang = Locale.current.localizedString(forLanguageCode: rest.lowercased()) {
                return lang
            }
            if !rest.isEmpty { return rest }
        }
        return file
    }
}
