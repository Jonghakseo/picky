// Prints what the Mac app's plugin rules answer, one JSON file per rule set (see run.sh).
import Foundation

struct Random: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
    mutating func chance(_ percent: Int) -> Bool { Int.random(in: 0..<100, using: &self) < percent }
    mutating func pick<T>(_ values: [T]) -> T { values[Int.random(in: 0..<values.count, using: &self)] }
    mutating func some<T>(_ values: [T], _ percent: Int) -> [T] { values.filter { _ in chance(percent) } }
}

typealias JSON = [String: Any]
let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let scratch = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
let fm = FileManager.default

/// One case per line, so a changed answer reads as one changed line.
func write(_ name: String, _ cases: [Any]) throws {
    let lines = try cases.map { String(decoding: try JSONSerialization.data(withJSONObject: $0, options: [.sortedKeys, .withoutEscapingSlashes, .fragmentsAllowed]), as: UTF8.self) }
    try Data(("[\n" + lines.joined(separator: ",\n") + "\n]\n").utf8).write(to: output.appendingPathComponent(name))
}
func object(_ pairs: [(String, Any?)]) -> JSON { Dictionary(uniqueKeysWithValues: pairs.compactMap { key, value in value.map { (key, $0) } }) }

// MARK: The catalog

func plugin(_ item: PickyHubPluginItem) -> JSON {
    let source = item.plugin.source
    let bundled = source.hasPrefix("bundled:") ? String(source.split(separator: ":")[1]) : nil
    return object([
        ("id", item.id), ("source", source), ("command", item.plugin.commandName), ("category", item.metadata.category.rawValue), ("provider", item.metadata.provider), ("icon", item.metadata.systemImage),
        ("title", item.plugin.titleKey), ("description", item.plugin.descriptionKey), ("useCases", item.metadata.useCaseKeys), ("setup", item.plugin.setupKey),
        ("kind", item.plugin.resourceKind == .skill ? "skill" : "extension"), ("isRequired", item.plugin.kind == .cron ? true : nil), ("checksDuplicates", item.plugin.checksDuplicates ? true : nil),
        ("replaces", item.plugin.replacesSources.isEmpty ? nil : item.plugin.replacesSources),
        ("edition", item.plugin.languageEdition.map { ["family": $0.family, "language": $0.languageCode] }),
        ("bundled", bundled), ("namesAgent", item.summaryMainAgentName == nil ? nil : true),
    ])
}

let bundledNames: [(String, PickyBundledPluginKind)] = PickyExtensionInstaller.bundledExtensions.map { ($0, .extension) } + PickySkillInstaller.bundledSkills.map { ($0, .skill) } + [("picky-auto-delivery", .feature)]

func recordCatalog() throws {
    let rows = PickyCuratedPlugin.curatedDefaults.map { Catalog.CuratedRow(plugin: $0, status: .notInstalled, installedVersion: nil, hasUpdate: false, isBusy: false, conflicts: [], latestVersion: nil) }
    let bundled = bundledNames.map { Catalog.BundledRow(name: $0.0, kind: $0.1, status: .notInstalled, isBusy: false, modifiedSkill: nil) }
    let items = Catalog(curated: .init(rows: rows), bundled: .init(rows: bundled), preferredLanguageCode: { "en" }).items
    try write("catalog.json", [[
        "plugins": items.map(plugin), "categories": PickyHubPluginCategory.allCases.map { ["id": $0.rawValue, "title": $0.title] },
        "recommendations": PickyPluginRecommendation.current.map { object([("id", $0.id), ("plugin", $0.pluginID), ("replacement", $0.replacementID), ("reason", $0.reasonKey)]) },
        "dashboard": ["pool": Catalog.recommendedIDs, "limit": Catalog.recommendedLimit], "subagentSkills": PickySkillInstaller.subagentSkills,
    ] as JSON])
}

// MARK: What may be done with each plugin

func recordDecisions(_ random: inout Random) throws {
    let curated = PickyCuratedPlugin.curatedDefaults
    let ids = curated.map(\.id) + bundledNames.map(\.0)
    var cases: [Any] = []
    for number in 0..<80 {
        let language = random.pick(["ko", "en", "ja"])
        let density = random.pick([5, 25, 60])
        var packages: [JSON] = [], conflicts: [JSON] = [], updates: [String] = [], rows: [Catalog.CuratedRow] = []
        let busy = random.some(ids, 8), failed = random.some(ids, 8), succeeded = random.some(ids, 8)
        for plugin in curated {
            let installed = number > 0 && random.chance(density), pinned = random.chance(20), hasRelease = random.chance(30)
            if installed { packages.append(["id": plugin.id, "isPinned": pinned]) }
            if hasRelease { updates.append(plugin.source) }
            var own: [PickyPackageConflict] = []
            if plugin.checksDuplicates, random.chance(25) {
                for copy in 0..<random.pick([1, 1, 2, 3]) {
                    let removal: PickyPackageConflict.Removal? = random.pick([
                        nil, .manual, .trash(path: "/agent/skills/copy-\(copy)"), .package(source: "npm:@other/pack@\(copy).0.0"),
                        .package(source: "npm:@ryan_nookpi/pi-extension-bash-async"), .package(source: "npm:@ryan_nookpi/pi-extension-bash-async@1.0.0"),
                    ])
                    let conflict = PickyPackageConflict(source: plugin.source, kind: .tool, name: "tool-\(copy)", ownerPath: "/owner/\(random.pick(["a", "b", "c"]))", removal: removal)
                    own.append(conflict)
                    let written: JSON? = switch removal {
                    case nil: nil
                    case .manual: ["kind": "manual"]
                    case .trash(let path): ["kind": "trash", "path": path]
                    case .package(let source): ["kind": "package", "source": source]
                    }
                    conflicts.append(object([("source", conflict.source), ("kind", "tool"), ("name", conflict.name), ("ownerPath", conflict.ownerPath), ("removal", written)]))
                }
            }
            rows.append(.init(plugin: plugin, status: installed ? .installed(isPinned: pinned) : .notInstalled, installedVersion: nil, hasUpdate: installed && !pinned && hasRelease, isBusy: busy.contains(plugin.id), conflicts: own, latestVersion: nil))
        }
        var bundledRows: [Catalog.BundledRow] = [], bundled: [JSON] = []
        for (name, kind) in bundledNames {
            let states: [(String, PickyBundledPluginStatus)] = kind == .feature ? [("installed", .installed), ("notInstalled", .notInstalled)] : [
                ("bundleMissing", .bundleMissing), ("notInstalled", .notInstalled), ("notInstalled", .notInstalled), ("installed", .installed), ("installed", .installed), ("outdated", .outdated), ("legacySymlink", .legacySymlink),
                ("developerOverride", .developerOverride(target: "/dev/x")), ("conflict", .conflict(reason: "Custom directory at /x.")),
            ]
            let (state, status) = random.pick(states)
            let edited = state == "outdated" && kind == .skill && random.chance(50), readable = random.chance(70)
            bundledRows.append(.init(name: name, kind: kind, status: status, isBusy: busy.contains(name),
                                     modifiedSkill: edited ? .init(installed: scratch, bundled: scratch, fingerprint: readable ? "f00d" : nil) : nil))
            bundled.append(object([("name", name), ("kind", kind.rawValue), ("state", state), ("target", state == "developerOverride" ? "/dev/x" : nil), ("reason", state == "conflict" ? "Custom directory at /x." : nil),
                                   ("modifiedSkill", edited ? ["fingerprint": readable ? "f00d" as Any : NSNull()] : nil)]))
        }
        var kept = random.some(PickyPluginRecommendation.current.map(\.id), 20)
        if random.chance(30) { kept.append("bash-async-to-enhanced-bash-v1") }
        let catalog = Catalog(curated: .init(rows: rows), bundled: .init(rows: bundledRows), errorsByPluginID: Dictionary(uniqueKeysWithValues: failed.map { ($0, "no") }),
                              successesByPluginID: Dictionary(uniqueKeysWithValues: succeeded.map { ($0, "yes") }), keptRecommendationIDs: Set(kept), preferredLanguageCode: { language })
        let items = catalog.items
        func named(_ test: (PickyHubPluginItem) -> Bool) -> [String] { items.filter(test).map(\.id) }
        func listed(_ values: (PickyHubPluginItem) -> [String]) -> [String: [String]] { Dictionary(uniqueKeysWithValues: items.compactMap { values($0).isEmpty ? nil : ($0.id, values($0)) }) }
        let shown = Set(catalog.recommendationChanges.map(\.id))
        cases.append([
            "input": ["language": language, "packages": packages, "bundled": bundled, "updates": updates, "conflicts": conflicts, "kept": kept, "activity": ["busy": busy, "failed": failed, "succeeded": succeeded]] as JSON,
            "answer": [
                "listed": items.map(\.id), "installed": named(\.isInstalled), "visible": named(\.isVisibleInCatalog), "canInstall": named(\.canInstall), "canRemove": named(\.canRemove), "hasUpdate": named(\.hasUpdate),
                "bulk": named(\.allowsBulkUpdate), "canRemoveDuplicates": named(\.canRemoveDuplicates), "unoffered": named(\.isUnofferedLanguageEdition),
                "replaced": listed(\.replacedPackageSources), "blocking": listed { Array(Set($0.blockingConflicts.map(\.ownerPath))).sorted() }, "dashboard": catalog.recommended.map(\.id),
                "advice": PickyPluginRecommendation.current.compactMap { catalog.recommendationChange(for: $0.pluginID) }.map { change in
                    ["id": change.id, "isKept": !shown.contains(change.id), "canInstallReplacement": change.canInstallReplacement, "canRemoveCurrent": change.canRemoveCurrent] as JSON
                },
            ] as JSON,
        ] as JSON)
    }
    try write("decisions.json", cases)
}

// MARK: Pi's own files

func recordPackages() throws {
    let wanted = "npm:@scope/pack"
    let entries: [Any] = [
        wanted, "npm:@scope/pack@1.2.3", "npm:@scope/pack@^1.2.3", "npm:@scope/pack@latest", "npm:@scope/pack@1.2.3-beta.1", "npm:@scope/pack@", "npm:pack", "npm:pack@1.0.0", "npm:", "npm:@", "npm:@scope", "@scope/pack", "git:github.com/x/y@v1", "/local/pack",
        ["source": "npm:@scope/pack@2.0.0", "extensions": []] as JSON, ["extensions": []] as JSON, 4, "npm:@scope/pack-two@1.0.0", "npm:@scope/pack@1.2.3\n", "npm:@scope/pack@\u{0661}.2.3",
    ]
    let manifests: [JSON?] = [nil, ["name": "@scope/pack", "version": "1.2.3"], ["name": "@scope/other", "version": "1.2.3"], ["name": "@scope/pack", "version": "  "], ["name": "@scope/pack", "version": " 1.2.3 "], ["name": "@scope/pack"], ["name": "@scope/pack", "version": 3]]
    var cases: [Any] = []
    var number = 0
    func add(_ source: String, _ packages: Any?, _ manifest: JSON?, raw: String? = nil) throws {
        number += 1
        let home = scratch.appendingPathComponent("packages-\(number)", isDirectory: true), agent = home.appendingPathComponent(".pi/agent", isDirectory: true)
        try fm.createDirectory(at: agent, withIntermediateDirectories: true)
        if let raw { try Data(raw.utf8).write(to: agent.appendingPathComponent("settings.json")) }
        else if let packages { try JSONSerialization.data(withJSONObject: ["packages": packages]).write(to: agent.appendingPathComponent("settings.json")) }
        if let manifest {
            let folder = agent.appendingPathComponent("npm/node_modules/@scope/pack", isDirectory: true)
            try fm.createDirectory(at: folder, withIntermediateDirectories: true)
            try JSONSerialization.data(withJSONObject: manifest).write(to: folder.appendingPathComponent("package.json"))
        }
        let status = PickyCuratedPluginInstaller.status(source: source, homeURL: home)
        cases.append(object([
            ("source", source), ("packages", packages), ("settings", raw), ("manifest", manifest), ("identity", PickyCuratedPluginInstaller.npmPackageIdentity(source)),
            ("answer", object([("isInstalled", status.isInstalled), ("isPinned", status.isPinned), ("version", PickyCuratedPluginInstaller.installedVersion(source: source, homeURL: home))])),
        ]))
    }
    for entry in entries {
        try add(wanted, [entry], manifests[1])
        if let source = entry as? String { try add(source, [wanted], nil) }
    }
    for manifest in manifests { try add(wanted, [wanted], manifest) }
    try add(wanted, ["npm:@scope/pack@1.0.0", wanted], nil)
    try add(wanted, [wanted, "npm:@scope/pack@1.0.0"], nil)
    try add(wanted, nil, manifests[1])
    try add(wanted, "npm:@scope/pack", nil)
    try add(wanted, nil, nil, raw: "{ not json")
    try add(wanted, nil, nil, raw: "[]")
    try write("packages.json", cases)
}

// MARK: Skill folders

/// `text`, `base64`, or `repeat` and `count`; `link` makes a symbolic link.
func data(_ file: JSON) -> Data {
    if let text = file["text"] as? String { return Data(text.utf8) }
    if let base64 = file["base64"] as? String { return Data(base64Encoded: base64)! }
    return Data(String(repeating: file["repeat"] as! String, count: file["count"] as! Int).utf8) + Data((file["end"] as? String ?? "").utf8)
}
func makeTree(_ tree: [String: JSON], at root: URL) throws {
    try? fm.removeItem(at: root)
    try fm.createDirectory(at: root, withIntermediateDirectories: true)
    for (path, file) in tree {
        let url = root.appendingPathComponent(path)
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let link = file["link"] as? String { try fm.createSymbolicLink(atPath: url.path, withDestinationPath: link) } else { try data(file).write(to: url) }
    }
}
func text(_ value: String) -> JSON { ["text": value] }
func bytes(_ value: [UInt8]) -> JSON { ["base64": Data(value).base64EncodedString()] }

func recordFingerprints() throws {
    let trees: [[String: JSON]] = [
        [:], ["SKILL.md": text("# Skill\n")], ["SKILL.md": text("# Skill\r\n")], ["SKILL.md": text("")], ["SKILL.md": text("a"), "references/b.md": text("b"), "references/deep/c.md": text("c")],
        ["B.md": text("1"), "a.md": text("2"), "Z.md": text("3"), "_.md": text("4"), "a/b.md": text("5"), "a-b.md": text("6")], ["\u{D55C}\u{AE00}.md": text("ko"), "zz.md": text("z"), "\u{E9}.md": text("e"), "\u{1F600}.md": text("emoji"), "\u{FF21}.md": text("wide")],
        ["SKILL.md": text("a"), ".DS_Store": text("finder")], ["SKILL.md": text("a"), "deep/.DS_Store": text("finder")], ["SKILL.md": text("a"), "._SKILL.md": bytes([0, 5, 22, 7, 1])], ["SKILL.md": text("a"), "._mine": text("mine")],
        ["SKILL.md": text("a"), ".picky-skill-install.json": text("{}"), ".picky-extension-install.json": text("{}")], ["SKILL.md": text("a"), "deep/.picky-skill-install.json": text("{}"), "deep/.picky-extension-install.json": text("{}")],
        ["SKILL.md": text("a"), "link.md": ["link": "SKILL.md"]], ["SKILL.md": text("a"), "gone": ["link": "nowhere"]], ["SKILL.md": text("a"), "blob": bytes((0...255).map { UInt8($0) })],
        ["SKILL.md": ["repeat": "x", "count": 16 * 1024 * 1024]], ["SKILL.md": ["repeat": "x", "count": 16 * 1024 * 1024], "b": text("b")],
    ]
    var cases: [Any] = []
    for (number, tree) in trees.enumerated() {
        let resources = scratch.appendingPathComponent("trees-\(number)", isDirectory: true), home = scratch.appendingPathComponent("trees-home-\(number)", isDirectory: true)
        let folder = resources.appendingPathComponent("pi-extensions/tree", isDirectory: true)
        try makeTree(tree, at: folder)
        // The extension's fingerprint is private: read it from what an install writes.
        try PickyExtensionInstaller.install(named: "tree", bundleResourceURL: resources, homeURL: home, log: { _ in }).get()
        let metadata = try JSONSerialization.jsonObject(with: Data(contentsOf: home.appendingPathComponent(".pi/agent/extensions/tree/.picky-extension-install.json"))) as! JSON
        cases.append(["files": tree, "skill": PickySkillInstaller.fingerprint(of: folder, fileManager: fm) as Any? ?? NSNull(), "extension": metadata["fingerprint"]!] as JSON)
    }
    try write("fingerprints.json", cases)
}

/// Whether only one longest common run of lines exists, counted by its places. With several, which one `difference(from:)` names depends on the
/// macOS version, so such a pair says nothing about the rules.
func hasOneShortestEdit(_ a: [String], _ b: [String]) -> Bool {
    var best = Array(repeating: Array(repeating: (length: 0, ways: 1), count: b.count + 1), count: a.count + 1)
    for i in a.indices {
        for j in b.indices {
            let (up, left, corner) = (best[i][j + 1], best[i + 1][j], best[i][j])
            let length = max(up.length, left.length, a[i] == b[j] ? corner.length + 1 : 0)
            var ways = (up.length == length ? up.ways : 0) + (left.length == length ? left.ways : 0) - (corner.length == length ? corner.ways : 0)
            if a[i] == b[j], corner.length + 1 == length { ways += corner.ways }
            best[i + 1][j + 1] = (length, ways)
        }
    }
    return best[a.count][b.count].ways == 1
}

func recordComparisons(_ random: inout Random) throws {
    var pairs: [([String: JSON], [String: JSON])] = [
        ([:], [:]), (["SKILL.md": text("a")], ["SKILL.md": text("a")]), ([:], ["SKILL.md": text("a\nb")]), (["SKILL.md": text("a\nb")], [:]), ([:], ["empty.txt": text("")]), (["empty.txt": text("")], [:]),
        (["SKILL.md": text("a\r\nb\r\nc")], ["SKILL.md": text("a\nb\nc")]), (["SKILL.md": text("a\r\nb")], ["SKILL.md": text("a\r\nc")]), (["SKILL.md": text("a\rb")], ["SKILL.md": text("a\rc")]),
        (["SKILL.md": text("caf\u{E9}\nx")], ["SKILL.md": text("cafe\u{301}\nx")]), (["SKILL.md": text("caf\u{E9}\nx")], ["SKILL.md": text("cafe\u{301}\ny")]), (["SKILL.md": bytes([0xEF, 0xBB, 0xBF, 0x61])], ["SKILL.md": text("a")]),
        (["SKILL.md": text("a\n\u{301}b")], ["SKILL.md": text("a\n\u{301}c")]), (["SKILL.md": text("a\u{2028}b\u{85}c")], ["SKILL.md": text("a\u{2028}b\u{85}d")]),
        (["a.bin": bytes([1, 0, 2])], ["a.bin": bytes([1, 0, 3])]), (["a.bin": bytes([0xFF, 0xFE])], ["a.bin": text("a")]), (["a.bin": bytes([1, 0])], [:]), (["B.md": text("1"), "a.md": text("1"), "d/e.md": text("1")], ["B.md": text("2"), "a.md": text("2"), "d/e.md": text("2")]),
        (["SKILL.md": ["repeat": "a", "count": 256 * 1024]], ["SKILL.md": text("b")]), (["SKILL.md": ["repeat": "a", "count": 256 * 1024 + 1]], ["SKILL.md": text("b")]),
        (["SKILL.md": ["repeat": "l\n", "count": 1999, "end": "old"]], ["SKILL.md": ["repeat": "l\n", "count": 1999, "end": "new"]]), (["SKILL.md": ["repeat": "l\n", "count": 2000, "end": "old"]], ["SKILL.md": ["repeat": "l\n", "count": 1999, "end": "new"]]),
        (["SKILL.md": text("a"), "link": ["link": "SKILL.md"]], ["SKILL.md": text("b")]),
    ]
    let letters = ["a", "b", "c", "d", "", "  a"] + (0..<60).map { "line \($0)" }
    for _ in 0..<400 {
        let alphabet = Array(letters.prefix(random.pick([3, 6, 66, 66])))
        let before = (0..<Int.random(in: 0...24, using: &random)).map { _ in random.pick(alphabet) }
        var after = before
        for _ in 0..<Int.random(in: 1...6, using: &random) {
            let at = Int.random(in: 0...after.count, using: &random)
            if random.chance(50) || at == after.count { after.insert(random.pick(alphabet), at: at) } else if random.chance(50) { after.remove(at: at) } else { after[at] = random.pick(alphabet) }
        }
        if random.chance(20) { after = (0..<Int.random(in: 0...24, using: &random)).map { _ in random.pick(alphabet) } }
        // No line at all reads as one empty line.
        guard hasOneShortestEdit(before.isEmpty ? [""] : before, after.isEmpty ? [""] : after) else { continue }
        pairs.append((["SKILL.md": text(before.joined(separator: "\n"))], ["SKILL.md": text(after.joined(separator: "\n"))]))
    }
    let marks = ["−": "removed", "+": "added", " ": "same", "…": "gap"]
    var cases: [Any] = []
    for (installed, bundled) in pairs {
        let one = scratch.appendingPathComponent("compare-installed"), other = scratch.appendingPathComponent("compare-bundled")
        try makeTree(installed, at: one)
        try makeTree(bundled, at: other)
        let answer: Any = PickySkillComparison(.init(installed: one, bundled: other, fingerprint: nil)).map { comparison in
            ["canOpen": comparison.canOpen, "changes": comparison.changes.map { change in object([("path", change.path), ("lines", change.lines.map { $0.map { [marks[$0.mark]!, $0.text] } })]) }] as JSON
        } ?? NSNull()
        cases.append(["installed": installed, "bundled": bundled, "answer": answer] as JSON)
    }
    try write("comparisons.json", cases)
}

// MARK: Project folders and the Trash

func recordFolders() throws {
    let root = scratch.appendingPathComponent("folders", isDirectory: true)
    let folders = [
        "ext/.pi/extensions/", "skills/.pi/skills/", "settings/.pi/settings.json", "agents/.agents/skills/", "agents/child/deep/", "repo/.agents/skills/", "repo/inner/.git/", "repo/inner/src/", "repo/file/.git", "repo/file/src/",
        "plain/", "pi-empty/.pi/", "own/.git/", "own/.agents/skills/", "deep/.agents/skills/", "deep/1/2/3/4/5/6/7/8/9/10/11/12/", "home/.agents/skills/", "home/work/", "home/pi/.pi/skills/", "a-file",
    ]
    for path in folders {
        let url = root.appendingPathComponent(path)
        if path.hasSuffix("/") { try fm.createDirectory(at: url, withIntermediateDirectories: true) } else {
            try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data().write(to: url)
        }
    }
    let probes = ["ext", "skills", "settings", "agents", "agents/child/deep", "repo", "repo/inner", "repo/inner/src", "repo/file/src", "plain", "pi-empty", "own", "deep/1/2/3/4/5/6/7/8/9/10/11", "deep/1/2/3/4/5/6/7/8/9/10/11/12", "home", "home/work", "home/pi", "missing", "ext/", "plain/../ext", "a-file"]
    var cases: [Any] = [["tree": folders]]
    for probe in probes {
        cases.append(["probe": probe, "answer": PickyProjectResourceProbe.hasProjectResources(root.path + "/" + probe, homePath: root.appendingPathComponent("home").path)] as JSON)
    }
    let choices: [(String, [String], [String])] = [
        ("", [], []), ("ext", ["skills"], ["settings"]), ("plain", ["skills", "ext"], ["ext", "agents"]), ("ext/", ["ext", "plain/../ext"], ["missing", "a-file", "skills/."]),
        ("ext", ["skills", "settings", "agents", "agents/child", "agents/child/deep", "repo"], ["own", "deep", "deep/1"]),
    ]
    for (first, pinned, recent) in choices {
        let full: (String) -> String = { $0.isEmpty ? "" : root.path + "/" + $0 }
        let answer = PickyHubPluginsPage.folderChoices(defaultCwd: full(first), pinned: pinned.map(full), recent: recent.map(full)).map { String($0.dropFirst(root.path.count + 1)) }
        cases.append(["default": first, "pinned": pinned, "recent": recent, "answer": answer] as JSON)
    }
    try write("folders.json", cases)
}

func recordTrash() throws {
    let root = scratch.appendingPathComponent("trash", isDirectory: true)
    let entries = ["skills/a4/", "extensions/one.ts", "extensions/skills/", "notes/a4/", "skills/a4/inner/", "Skills/a5/"]
    for path in entries {
        let url = root.appendingPathComponent(path)
        try fm.createDirectory(at: path.hasSuffix("/") ? url : url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if !path.hasSuffix("/") { try Data().write(to: url) }
    }
    var cases: [Any] = [["tree": entries]]
    for path in ["skills/a4", "skills/a4/", "extensions/one.ts", "extensions/skills", "skills", "skills/", "notes/a4", "skills/a4/inner", "skills/gone", "skills/../skills/a4", "skills/./a4", "skills/a4/..", "skills//a4", "Skills/a5", ""] {
        let answer: String
        do {
            try PickyDuplicateResourceTrash.validate(URL(fileURLWithPath: root.path + "/" + path))
            answer = "accepted"
        } catch PickyDuplicateResourceTrash.TrashError.missing { answer = "missing" } catch { answer = "refused" }
        cases.append(["path": path, "answer": answer])
    }
    try write("trash.json", cases)
}

@main
struct Record {
    static func main() throws {
        var random = Random(state: 20_261_225)
        try recordCatalog()
        try recordDecisions(&random)
        try recordPackages()
        try recordFingerprints()
        try recordComparisons(&random)
        try recordFolders()
        try recordTrash()
        try write("gmail-setup.json", ["ko", "en", "ja"].map { ["language": $0, "instruction": PickyGmailSetup.pickleInstruction(locale: Locale(identifier: $0)), "pages": PickyGmailSetup.ConsolePage.allCases.map(\.url.absoluteString)] as JSON })
    }
}
