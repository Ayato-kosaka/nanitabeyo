# 決着済みの事項

<!-- paths を付けない。全担当に毎回読み込ませる。上限 60 行 -->

オーナーが決定した事項である。**質問・提案・実装・依頼の前に照合する。** 却下は承認と同じ重みを持つ。

- 追加する時点は、決定を受けたターンのうちとする。1 件 1 行。金額・取引先・戦略は書かず、非公開の決裁番号で示す。
- 再び提案できるのは、「見直す条件」が発生した場合だけとし、変わった前提を先に示して 1 回だけ提案する。「なし」の行は提案しない。条件は、決定の理由から統括が設定したものである。
- 「適用範囲」の外には適用しない。

| 決定日 | 事項 | 決定 | 適用範囲 | 見直す条件 | 記録 |
| --- | --- | --- | --- | --- | --- |
| 2026-08-28 | 地図の施設から店舗を登録する際の確認 | 店名・座標・住所・国の 4 項目を、ダイアログではなくページで確認する | 一般向けアプリの店舗登録 | 確認する項目の追加 | [#1671](https://github.com/Ayato-kosaka/nanitabeyo/issues/1671) |
| 2026-08-31 | オープンデータに無い店舗の住所・電話・サイトの補完 | 保留。催促しない | 店舗データ全体 | オーナーからの指示 | [#1744](https://github.com/Ayato-kosaka/nanitabeyo/issues/1744) |
| 2026-09-02 | 店舗の画像 | `dish_media` のサムネイルから表示する。無い店舗は無いままとする | 一般向けの全画面 | なし | [#1780](https://github.com/Ayato-kosaka/nanitabeyo/issues/1780) |
| 2026-09-02 | `restaurants.google_place_id` の NULL 許可 | しない。外部 ID として扱う | DB | 依存の撤去の完了 | [#1318](https://github.com/Ayato-kosaka/nanitabeyo/issues/1318) |
| 2026-09-02 | 外部依存の撤去の順序 | 代替の実装 → 切り替え → 撤去。代替が動作する前に、取得・表示を停止しない | 全ての外部サービス | なし | [#1264](https://github.com/Ayato-kosaka/nanitabeyo/issues/1264) |
| 2026-09-03 | Google のレビューの保存 | 現状を維持する | 保存済みと新規の取得 | 規約の変更 | [#1264](https://github.com/Ayato-kosaka/nanitabeyo/issues/1264) |
| 2026-09-03 | 一括取り込みでの写真の保存 | 現状を維持する。停止したのは POI の経路と新規店舗の 2 経路だけである | `bulk-import` | 規約の変更 | [#1780](https://github.com/Ayato-kosaka/nanitabeyo/issues/1780) |
| 2026-09-03 | Google への依存を 0 にする期限 | 定めない | [#843](https://github.com/Ayato-kosaka/nanitabeyo/issues/843) のクローズの条件を含む | オーナーからの指示 | [#843](https://github.com/Ayato-kosaka/nanitabeyo/issues/843) |
| 2026-09-04 | 課金される外部 API の CI での実行 | しない | 全 workflow と試験 | なし | [#1780](https://github.com/Ayato-kosaka/nanitabeyo/issues/1780) |
| 2026-09-04 | 月額上限の設定を完了条件に含めるか | 含めない。コンソールの操作であり、担当側で設定も確認もできない | [#1781](https://github.com/Ayato-kosaka/nanitabeyo/issues/1781) | なし | [#1781](https://github.com/Ayato-kosaka/nanitabeyo/issues/1781) |
| 2026-09-06 | Google Places の日次の取得枠の引き上げ | **しない。** 429 の件数・人数にかかわらず提案しない。対策は依存の解消（[#843](https://github.com/Ayato-kosaka/nanitabeyo/issues/843)）だけとする | Text Search を含む全 API | なし | [#1781](https://github.com/Ayato-kosaka/nanitabeyo/issues/1781) |
| 2026-09-09 | 定期の通知 | 行動が必要な場合だけ通知する | 自動の報告と通知 | なし | [#1946](https://github.com/Ayato-kosaka/nanitabeyo/issues/1946) |
| 2026-09-23 | 店舗情報の報告・投稿の通報の通知 | 1 件ごとにチケットを作成し、GitHub Actions の bot からメンションする。日単位にまとめない | 利用者からの報告と通報 | なし | [#1933](https://github.com/Ayato-kosaka/nanitabeyo/issues/1933) |
| 2026-10-03 | 09-21 に発生した障害の契機の調査 | 継続しない。再発時に検知する仕組みへ変更済み | [#2006](https://github.com/Ayato-kosaka/nanitabeyo/issues/2006) | 同じ障害の再発の検知 | [#2006](https://github.com/Ayato-kosaka/nanitabeyo/issues/2006) |
| 2026-12-24 | main へのマージ・リリース・migration・secrets の登録の承認 | 委譲済み。1 件ずつの承認を求めない | `CLAUDE.md` §6 の「実行」の区分 | オーナーからの指示 | `CLAUDE.md` §6 |
| 2026-12-24 | 開発用 DB の配置 | 無料の組織に分ける。有料の組織に 2 つ目を置かない | 開発環境 | 無料の範囲の超過 | `docs/runbooks/split-development-database.md` |
| 2026-12-24 | クーポンの影響範囲 | 検索・並び順に影響させない | 一般向けアプリ | なし | [#2194](https://github.com/Ayato-kosaka/nanitabeyo/issues/2194) |
| 2026-12-24 | 予約・特典の追加に伴う一般向けアプリの改修 | 小幅にとどめ、既存の画面を再構築しない | [#2194](https://github.com/Ayato-kosaka/nanitabeyo/issues/2194) の案件だけ。同チケットのクローズまで | オーナーからの指示 | [#2232](https://github.com/Ayato-kosaka/nanitabeyo/issues/2232) |
| 2026-12-24 | 店舗向けの主ボタンの色 | 一般向けアプリと同じブランド色とする | 店舗管理画面 | なし | `app-business/app/tokens.css` |
| 2026-12-25 | 特典の表示 | 有無ではなく、内容（例: ビール1杯無料）を表示する | 全画面 | なし | [#2234](https://github.com/Ayato-kosaka/nanitabeyo/issues/2234) |
| 2026-12-25 | 店舗の外観・内観の写真 | 登録は任意。画面の主役にせず、料理の後に置く | 一般向けアプリ、店舗管理画面 | なし | [#2249](https://github.com/Ayato-kosaka/nanitabeyo/issues/2249) |
| 2026-12-25 | メニューの写真 | 投稿と同じ仕組みで `dish_media` に保存する。縦長、複数枚、料理カテゴリー必須 | メニューの登録と表示 | なし | [#2246](https://github.com/Ayato-kosaka/nanitabeyo/issues/2246) |
| 2026-12-25 | 受け入れ資料 | 業務の流れの順。録画は 1.5 倍速。判断事項を含めない | オーナーへの提出資料 | なし | [#2230](https://github.com/Ayato-kosaka/nanitabeyo/issues/2230) |
| 2026-12-25 | 店舗向けの料金体系・特典の条件・資金の累計の上限 | 決定済み。無条件の無償提供を提案しない | 店舗向けの料金・特典・計画 | 上限の超過の見込み、オーナーからの指示 | 非公開の決裁記録（`company` §3.3・§3.5） |
| 2026-12-25 | 決裁資料・リポジトリの文書に書く内容 | 決定事項だけを書く。検討中の事項と変更点の一覧を書かない | 決裁資料、Google ドライブの資料、リポジトリの文書 | なし | `company` §3.4 |
| 2026-12-25 | 途中の判断と、成果物の合否 | オーナーに求めずに進める。作成していない担当の合格と、統括が原文と照合した記録で次の工程へ進む | 全作業。`CLAUDE.md` §6 の「判断」「承認」の対象と、本番の利用者に見える画面が変わる配信を除く | オーナーからの指示 | `CLAUDE.md` §3・§6 |
| 2026-12-25 | 進め方と優先順位 | 期日より品質を優先し、対象を 1 つずつ完了させる。複数の画面群を同時に進めない | 画面の作成と変更 | オーナーからの指示 | [#2250](https://github.com/Ayato-kosaka/nanitabeyo/issues/2250) |
| 2026-12-25 | 同じ内容の確認 | 同じ相手へ、同じ確認を繰り返さない。確認の前に、送信済みの内容と回答の記録を調べる。未回答の間は、影響を受けない作業を進める | すべての相手への確認 | なし | `CLAUDE.md` §6 |
| 2026-12-30 | お客様への通知の手段 | アプリ内の通知とメールで行う。電話で受けた予約は、店舗が電話で連絡する。SMS は使わない | 予約、受付、本人確認を含む全画面 | オーナーからの指示 | [#2267](https://github.com/Ayato-kosaka/nanitabeyo/issues/2267) |
| 2026-12-30 | 店舗のアカウント作成の確認 | メールだけで行う | 店舗管理画面 | なし | [#2267](https://github.com/Ayato-kosaka/nanitabeyo/issues/2267) |
| 2026-12-30 | 紹介サイトの配色と書体 | アプリストアの掲載画像に合わせる。選択肢にせず、確認も求めない | 一般向け・店舗向けの紹介サイト | なし | [#2238](https://github.com/Ayato-kosaka/nanitabeyo/issues/2238) |
| 2026-12-30 | 一般向けの紹介サイトの見た目と文言 | アプリストアの掲載画像を流用する。新しい文言を作らない | 一般向けの紹介サイト | なし | [#2239](https://github.com/Ayato-kosaka/nanitabeyo/issues/2239) |
| 2026-12-30 | 店舗向けの紹介サイトの料金表 | 「店舗ページの掲載」「予約台帳・サイトコントローラーなし」「予約台帳・サイトコントローラーあり」の 3 列とし、POS と連携しない場合の料金を示す | 店舗向けの紹介サイト | 料金体系の変更 | [#2238](https://github.com/Ayato-kosaka/nanitabeyo/issues/2238) |
| 2026-12-30 | 店舗向けの紹介サイトの問い合わせの入口 | ページの最後にまとめて置く。配置の案を作らない | 店舗向けの紹介サイト | なし | [#2238](https://github.com/Ayato-kosaka/nanitabeyo/issues/2238) |
| 2026-12-30 | POS との連携 | 予約台帳の必須の機能とする | 予約台帳 | なし | [#2270](https://github.com/Ayato-kosaka/nanitabeyo/issues/2270) |
| 2026-12-30 | 意味が分からない指示 | 推測で進めず、作成の前にオーナーへ質問する | 全作業 | なし | `CLAUDE.md` §6 の「判断」 |
| 2026-12-30 | 応援の支払い | アプリの利用者が支払い、投稿した利用者へ分配する。店舗が広告費を支払う仕組み、募集、受け取りの選択、依頼の申告、「PR」の表示を設けない。金額は自由に入力でき、web のページで支払う。対象の投稿が無い場合は全額を返金し、期間を延長しない | 応援と報酬 | オーナーからの指示 | [#2280](https://github.com/Ayato-kosaka/nanitabeyo/issues/2280) |
| 2026-12-30 | 報酬の対象の店舗の表示 | 食べたい/食べたの地図に表示し、絞り込みで消せるようにする。専用の画面と、一覧の入口を設けない。記録は既存の「食べたを記録」の画面で行い、見た目を変えない | 一般向けアプリ | なし | [#2280](https://github.com/Ayato-kosaka/nanitabeyo/issues/2280) |
| 2026-12-30 | 影の付いたカードと写真の比率 | カードを使わず、余白と罫線で区切る。影は、地図・写真の上に重なる操作だけに使う。料理の写真は縦長とし、横長は画面の上部の 1 枚だけとする | 一般向けアプリ。設計案と資料の画像を含む | なし | [#2352](https://github.com/Ayato-kosaka/nanitabeyo/issues/2352) |
| 2026-12-30 | マイページの「いいねした投稿」「保存した料理カテゴリー」 | 写真を表示しない | 一般向けアプリ | なし | [#2334](https://github.com/Ayato-kosaka/nanitabeyo/issues/2334) |
| 2026-12-30 | 仕組みと考え方の変更 | だれが支払うか、だれが受け取るか、画面の役割を変える場合は、設計案を作る前にオーナーへ確認する | 全作業 | なし | `CLAUDE.md` §6 の「判断」 |
