import AppIntents
import WidgetKit

/// ウィジェットの「地点」の設定（#1491）。長押し→「ウィジェットを編集」で、ウィジェットごとに選ぶ。
/// 選択肢は現在地（既定）・自宅・天気画面で登録した地点（`GET /api/widget/places`）。
/// idの形（`here`・`home`・`place:<id>`）はサーバーの `src/lib/widget/place-select.ts` と揃える。
struct WeatherPlaceIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "地点"
    static let description = IntentDescription("天気を表示する地点を選びます。登録した地点は、Morrowの天気画面で追加・削除できます。")

    @Parameter(title: "地点")
    var place: WidgetPlaceEntity?

    /// 未設定（#1491より前に置いたウィジェットを含む）は現在地
    var selectedID: String { place?.id ?? WidgetPlaceEntity.hereID }
}

struct WidgetPlaceEntity: AppEntity {
    static let hereID = "here"
    static let homeID = "home"

    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "地点")
    static let defaultQuery = WidgetPlaceQuery()

    static let here = WidgetPlaceEntity(id: hereID, name: "現在地", detail: "位置が取れないときは自宅")
    static let home = WidgetPlaceEntity(id: homeID, name: "自宅", detail: nil)

    let id: String
    let name: String
    let detail: String?

    var displayRepresentation: DisplayRepresentation {
        let image: DisplayRepresentation.Image
        switch id {
        case Self.hereID: image = .init(systemName: "location.fill")
        case Self.homeID: image = .init(systemName: "house.fill")
        default: image = .init(systemName: "mappin.circle.fill")
        }
        if let detail {
            return DisplayRepresentation(title: "\(name)", subtitle: "\(detail)", image: image)
        }
        return DisplayRepresentation(title: "\(name)", image: image)
    }
}

struct WidgetPlaceQuery: EntityQuery {
    /// 保存された選択を名前つきへ戻す。一覧が取れない・消えた地点でも選択は残す（天気の取得で「見つかりません」になる）
    func entities(for identifiers: [String]) async throws -> [WidgetPlaceEntity] {
        let registered = await PlacesClient.fetch() ?? []
        return identifiers.map { id in
            if id == WidgetPlaceEntity.hereID { return .here }
            if id == WidgetPlaceEntity.homeID { return .home }
            return registered.first { $0.id == id } ?? WidgetPlaceEntity(id: id, name: "登録した地点", detail: nil)
        }
    }

    func suggestedEntities() async throws -> [WidgetPlaceEntity] {
        // ログインしていない・取れないときは、現在地と自宅だけ出す
        [.here, .home] + (await PlacesClient.fetch() ?? [])
    }

    func defaultResult() async -> WidgetPlaceEntity? { .here }
}

/// 登録地点の一覧（`src/app/api/widget/places/route.ts`）。名前とidだけで、座標は受け取らない。
enum PlacesClient {
    static let endpoint = URL(string: "https://aide-bot.gucchii.com/api/widget/places")!

    private struct Response: Decodable {
        struct Place: Decodable {
            let id: String
            let name: String
        }
        let places: [Place]
    }

    static func fetch() async -> [WidgetPlaceEntity]? {
        guard let stored = TokenStore.read() else { return nil }
        var request = URLRequest(url: endpoint, timeoutInterval: 10)
        request.setValue("Bearer \(stored.token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let decoded = try? JSONDecoder().decode(Response.self, from: data)
        else { return nil }
        return decoded.places.map { WidgetPlaceEntity(id: $0.id, name: $0.name, detail: nil) }
    }
}
