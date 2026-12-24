#!/usr/bin/env python3
"""Writes the declarations the recorder needs out of Swift files that also hold SwiftUI views and view models.

The text is copied unchanged (`cut` of ../interaction-fixture/extract.py), so the recorder compiles the app's own rules. The members of
the catalog's view model go into one struct whose stored properties have the names the view model uses.
"""
import importlib.util
import pathlib
import sys

here = pathlib.Path(__file__).resolve().parent
sys.argv = sys.argv[:1]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("extract", here.parent / "interaction-fixture" / "extract.py")
extract = importlib.util.module_from_spec(spec)
stdout, sys.stdout = sys.stdout, open("/dev/null", "w")
spec.loader.exec_module(extract)
sys.stdout = stdout

PLUGINS = "Picky/Hub/Plugins/"
CATALOG = PLUGINS + "PickyHubPluginCatalog.swift"
INSTALLER = "Picky/App/PickyCuratedPluginInstaller.swift"


def cuts(path, *starts):
    source = open(path, encoding="utf8").read()
    return "\n".join(extract.cut(source, start) for start in starts)


def line(path, start):
    source = open(path, encoding="utf8").read()
    begin = source.index("\n" + start) + 1
    return source[begin:source.index("\n    ]\n", begin) + 7] if source[begin:source.index("\n", begin)].endswith("[") else source[begin:source.index("\n", begin)]


print("import Foundation\nimport SwiftUI\n")
print(cuts(PLUGINS + "CompanionPanelExtensionsView.swift", "struct PickyCuratedPlugin: Identifiable"))
print(cuts(CATALOG, "enum PickyHubPluginCategory", "private extension PickyFileSkill", "struct PickyHubPluginMetadata", "struct PickyHubPluginItem"))
print(cuts("Picky/Protocol/PickyAgentPackageProtocol.swift", "struct PickyPackageConflict: Decodable"))
print(cuts("Picky/Hub/Components/PickyHubComponents.swift", "enum PickyHubInlineStatusTone"))
print(cuts("Picky/Hub/Settings/CompanionPanelExtensionsSection.swift", "enum PickyBundledPluginStatus"))
print(cuts(PLUGINS + "PickySkillComparison.swift", "nonisolated struct PickySkillComparison"))
print(cuts(PLUGINS + "PickyHubInstalledResources.swift", "enum PickyProjectResourceProbe"))
print(cuts(PLUGINS + "PickyGmailSetup.swift", "enum PickyGmailSetup {"))
print("enum PickyHubPluginsPage {")
print(cuts("Picky/Hub/Pages/PickyHubPluginsPage.swift", "    static func folderChoices"))
print("}\nenum PickyCuratedPluginInstaller {")
print(cuts(INSTALLER, "    enum Status", "    static func installedVersion", "    private static func installedPackageSource", "    static func status", "    static func npmPackageIdentity",
           "    private static func npmPackageName", "    private static func isPinnedPackageSource", "    private static func npmVersionIndex", "    private static func resolvedPreferences"))
print("""}
struct Catalog {
    struct CuratedRow {
        let plugin: PickyCuratedPlugin
        let status: PickyCuratedPluginInstaller.Status
        let installedVersion: String?
        let hasUpdate: Bool
        let isBusy: Bool
        let conflicts: [PickyPackageConflict]
        let latestVersion: String?
        var id: String { plugin.id }
    }
    struct Curated { var rows: [CuratedRow] }
    struct BundledRow {
        let name: String
        let kind: PickyBundledPluginKind
        let status: PickyBundledPluginStatus
        let isBusy: Bool
        let modifiedSkill: PickySkillInstaller.Revision?
        var id: String { "\\(kind.rawValue):\\(name)" }
    }
    struct Bundled { var rows: [BundledRow] }
    struct PendingFeedback { let progressMessage: String? }
    var curated: Curated
    var bundled: Bundled?
    var errorsByPluginID: [String: String] = [:]
    var successesByPluginID: [String: String] = [:]
    var pendingFeedbackByPluginID: [String: PendingFeedback] = [:]
    var keptRecommendationIDs: Set<String> = []
    var preferredLanguageCode: () -> String?
    let recommendations = PickyPluginRecommendation.current
    let mainAgentIdentity: PickyMainAgentIdentityStore? = nil
    let externalUpdateItems: [PickyHubPluginItem] = []
""")
print(line(CATALOG, "    static let recommendedIDs"))
print(line(CATALOG, "    static let recommendedLimit"))
print(cuts(CATALOG, "    var items: [PickyHubPluginItem]", "    private var bundledItems", "    private static func bundledCopy", "    var recommended: [PickyHubPluginItem]", "    func item(id: String)",
           "    var recommendationChanges", "    func recommendationChange(for"))
print("}")
